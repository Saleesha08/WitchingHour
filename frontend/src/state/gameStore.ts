import { create } from 'zustand';
import { GAME_MODE } from '../config/gameConfig';
import { EngineTransport } from '../services/engineTransport';
import { LocalTransport } from '../services/localTransport';
import { ServerTransport } from '../services/serverTransport';
import type { GameTransport } from '../services/transport';
import { GameError } from '../types/game';
import type { Cents, ConnectionState, Fairness, GameEvent, GameMode, GameSnapshot } from '../types/game';
import { newRequestId } from '../utils/id';
import { flightClock } from './flightClock';
import { fxBus } from './fxBus';
import { fromSnapshot, initialRoundState, reduceEvent, selectMyBet, selectMyBets } from './gameReducer';
import type { RoundState } from './gameReducer';

/** A refused action. slot is the bet panel it came from, or null for one from elsewhere (shown in the first panel). */
export interface ActionError {
  slot: number | null;
  message: string;
}

export interface GameStore extends RoundState {
  mode: GameMode;
  connection: ConnectionState;
  /** Bet panels with a bet or cash-out request on its way. */
  placingSlots: number[];
  cashingSlots: number[];
  actionError: ActionError | null;
  /** Null until the server has sent a round's seeds, and always in the browser-only modes. */
  fairness: Fairness | null;
  placeBet: (slot: number, amount: Cents, autoCashOut: number | null) => Promise<void>;
  cashOut: (slot: number) => Promise<void>;
  resetDemoBalance: () => Promise<void>;
  queueCrashPoints: (points: number[]) => void;
  queuedCrashPoints: () => number[];
  clearError: () => void;
}

function createTransport(): GameTransport {
  if (GAME_MODE === 'engine') return new EngineTransport();
  if (GAME_MODE === 'server') return new ServerTransport();
  return new LocalTransport();
}

const transport = createTransport();

/** The clock and one-shot effects only react to real changes, so replayed events stay silent. */
function runSideEffects(event: GameEvent, prev: RoundState, next: RoundState): void {
  switch (event.type) {
    case 'RoundStarting':
      if (next.roundId !== prev.roundId) flightClock.reset();
      break;
    case 'BettingOpened':
      if (next.phase !== prev.phase) fxBus.emit({ type: 'bettingOpened' });
      break;
    case 'RoundStarted':
      if (next.phase !== prev.phase) {
        flightClock.start(event.elapsedMs, event.growthRate);
        fxBus.emit({ type: 'roundStarted' });
      }
      break;
    case 'MultiplierUpdated':
      if (next.phase === 'RUNNING' && event.roundId === next.roundId) flightClock.sync(event.elapsedMs);
      break;
    case 'RoundCrashed':
      if (next.phase !== prev.phase) {
        flightClock.freeze(event.crashPoint, event.elapsedMs);
        fxBus.emit({ type: 'crash', multiplier: event.crashPoint });
      }
      break;
    case 'BetAccepted':
      if (selectMyBets(next).length > selectMyBets(prev).length) fxBus.emit({ type: 'betAccepted' });
      break;
    case 'CashOutAccepted': {
      const mine = (state: RoundState) => selectMyBets(state).find((bet) => bet.betId === event.bet.betId);
      const before = mine(prev);
      const after = mine(next);
      if (after?.status === 'CASHED_OUT' && before?.status !== 'CASHED_OUT') {
        fxBus.emit({ type: 'cashOut', multiplier: after.cashOutMultiplier ?? 1, payout: after.payout ?? 0 });
      }
      break;
    }
    default:
      break;
  }
}

function syncClockToSnapshot(snapshot: GameSnapshot): void {
  if (snapshot.phase === 'RUNNING') {
    flightClock.start(snapshot.elapsedMs, snapshot.growthRate);
  } else if ((snapshot.phase === 'CRASHED' || snapshot.phase === 'SETTLED') && snapshot.crashPoint !== null) {
    flightClock.freeze(snapshot.crashPoint, snapshot.elapsedMs);
  } else {
    flightClock.reset();
  }
}

export const useGameStore = create<GameStore>((set, get) => {
  const dispatch = (event: GameEvent) => {
    const prev = get();
    const { state: next, needsResync } = reduceEvent(prev, event, performance.now());
    if (next !== prev) {
      // A rejection belongs to the round it happened in, so it clears when the next one begins.
      set(next.roundId !== prev.roundId ? { ...next, actionError: null } : next);
      runSideEffects(event, prev, next);
    }
    if (needsResync) void transport.resync().catch(() => undefined);
  };

  const runAction = async <T,>(slot: number | null, action: () => Promise<T>): Promise<T | undefined> => {
    try {
      return await action();
    } catch (error) {
      if (error instanceof GameError && error.code === 'UNAUTHORIZED') {
        void transport.resync().catch(() => undefined);
      }
      set({ actionError: { slot, message: error instanceof Error ? error.message : 'Something went wrong.' } });
      return undefined;
    }
  };

  /** A new try from a panel clears that panel's last error, and leaves the other panel's alone. */
  const clearErrorFor = (slot: number | null) => {
    const error = get().actionError;
    return error && error.slot !== slot ? error : null;
  };

  // Connected once at store creation rather than in an effect, which React StrictMode would double-run.
  queueMicrotask(() => {
    void transport.connect({
      onEvent: dispatch,
      onConnection: (connection) => set({ connection }),
      onSnapshot: (snapshot) => {
        set(fromSnapshot(snapshot, performance.now()));
        syncClockToSnapshot(snapshot);
      },
      onFairness: (fairness) => set({ fairness }),
    });
  });

  return {
    ...initialRoundState,
    mode: transport.mode,
    connection: 'connecting',
    placingSlots: [],
    cashingSlots: [],
    actionError: null,
    fairness: null,

    placeBet: async (slot, amount, autoCashOut) => {
      const state = get();
      if (slot >= state.betSlots || state.placingSlots.includes(slot) || selectMyBet(state, slot)) return;
      set({ placingSlots: [...state.placingSlots, slot], actionError: clearErrorFor(slot) });
      // One id per click: if a retry reaches the server twice, the stake is only taken once.
      const clientRequestId = newRequestId();
      const result = await runAction(slot, () =>
        transport.placeBet({ roundId: state.roundId, slot, amount, autoCashOut, clientRequestId }),
      );
      if (result) {
        dispatch({ type: 'BetAccepted', bet: result.bet });
        dispatch({ type: 'BalanceUpdated', balance: result.balance });
      }
      set({ placingSlots: get().placingSlots.filter((pending) => pending !== slot) });
    },

    cashOut: async (slot) => {
      const state = get();
      const bet = selectMyBet(state, slot);
      if (state.cashingSlots.includes(slot) || !bet || bet.status !== 'ACCEPTED') return;
      set({ cashingSlots: [...state.cashingSlots, slot], actionError: clearErrorFor(slot) });
      const result = await runAction(slot, () => transport.cashOut(bet.betId));
      if (result) {
        dispatch({ type: 'CashOutAccepted', bet: result.bet });
        dispatch({ type: 'BalanceUpdated', balance: result.balance });
      }
      set({ cashingSlots: get().cashingSlots.filter((pending) => pending !== slot) });
    },

    resetDemoBalance: async () => {
      set({ actionError: clearErrorFor(null) });
      await runAction(null, () => transport.resetDemoBalance());
    },

    queueCrashPoints: (points) => transport.queueCrashPoints?.(points),
    queuedCrashPoints: () => transport.queuedCrashPoints?.() ?? [],
    clearError: () => set({ actionError: null }),
  };
});
