import { clampBetSlots, MAX_BET_SLOTS } from '../config/gameConfig';
import { canTransition } from '../engine/roundMachine';
import type { Bet, BetStatus, GameEvent, GameLimits, GameSnapshot, PlayerInfo, RoundPhase, RoundResult } from '../types/game';

const LIST_CAP = 200;
const TOP_CAP = 20;

export interface RoundState {
  roundId: number;
  phase: RoundPhase;
  bettingOpen: boolean;
  /** performance.now() value when the current phase ends. Null if the phase has no known end. */
  phaseDeadline: number | null;
  crashPoint: number | null;
  growthRate: number;
  bets: Bet[];
  history: RoundResult[];
  myBets: Bet[];
  topPayouts: Bet[];
  limits: GameLimits;
  player: PlayerInfo | null;
  /** Bet panels to show: the server's limit, at most MAX_BET_SLOTS. */
  betSlots: number;
}

export const initialRoundState: RoundState = {
  roundId: 0,
  phase: 'WAITING',
  bettingOpen: false,
  phaseDeadline: null,
  crashPoint: null,
  growthRate: 0.12,
  bets: [],
  history: [],
  myBets: [],
  topPayouts: [],
  limits: { minBet: 100, maxBet: 100_000, minAutoCashOut: 1.01, maxAutoCashOut: 1000 },
  player: null,
  betSlots: MAX_BET_SLOTS,
};

export interface ReduceResult {
  state: RoundState;
  /** The event cannot follow from what we know, so a fresh snapshot is required. */
  needsResync: boolean;
}

const STATUS_RANK: Record<BetStatus, number> = { ACCEPTED: 0, CASHED_OUT: 1, LOST: 1 };

/** A bet only ever moves forward, so a late or replayed event can never undo a cash-out. */
function mergeBet(existing: Bet | undefined, incoming: Bet): Bet {
  if (!existing) return incoming;
  if (STATUS_RANK[incoming.status] < STATUS_RANK[existing.status]) return existing;
  if (existing.settled && !incoming.settled) return existing;
  return incoming;
}

function upsertBet(bets: Bet[], incoming: Bet): Bet[] {
  const index = bets.findIndex((bet) => bet.betId === incoming.betId);
  if (index === -1) return [...bets, incoming];
  const next = [...bets];
  next[index] = mergeBet(next[index], incoming);
  return next;
}

function isMine(bet: Bet, tag: string | undefined): boolean {
  return tag !== undefined && bet.playerTag === tag && !bet.isSample;
}

/** The player's bet from one bet panel this round. */
export function selectMyBet(state: Pick<RoundState, 'bets' | 'player'>, slot: number): Bet | undefined {
  const tag = state.player?.playerTag;
  return state.bets.find((bet) => bet.slot === slot && isMine(bet, tag));
}

/** All of the player's bets this round, in slot order. Use with useShallow: it returns a new array. */
export function selectMyBets(state: Pick<RoundState, 'bets' | 'player'>): Bet[] {
  const tag = state.player?.playerTag;
  return state.bets.filter((bet) => isMine(bet, tag)).sort((a, b) => a.slot - b.slot);
}

export function fromSnapshot(snapshot: GameSnapshot, now: number): RoundState {
  return {
    roundId: snapshot.roundId,
    phase: snapshot.phase,
    bettingOpen: snapshot.bettingOpen,
    phaseDeadline: snapshot.phase === 'RUNNING' ? null : now + snapshot.phaseRemainingMs,
    crashPoint: snapshot.crashPoint,
    growthRate: snapshot.growthRate,
    bets: snapshot.bets,
    history: snapshot.history,
    myBets: snapshot.myBets,
    topPayouts: snapshot.topPayouts,
    limits: snapshot.limits,
    player: snapshot.player,
    betSlots: clampBetSlots(snapshot.betSlots),
  };
}

/**
 * Applies one engine event. Phase events are checked against the same state machine the engines
 * use: stale ones are dropped and any that jump ahead of us ask for a resync, which is what lets a
 * reconnecting client replay buffered events on top of a snapshot without corrupting anything.
 */
export function reduceEvent(state: RoundState, event: GameEvent, now: number): ReduceResult {
  const unchanged: ReduceResult = { state, needsResync: false };
  const resync: ReduceResult = { state, needsResync: true };
  const changed = (partial: Partial<RoundState>): ReduceResult => ({
    state: { ...state, ...partial },
    needsResync: false,
  });

  switch (event.type) {
    case 'RoundStarting':
      if (event.roundId <= state.roundId) return unchanged;
      return changed({
        roundId: event.roundId,
        phase: 'WAITING',
        bettingOpen: false,
        phaseDeadline: now + event.remainingMs,
        crashPoint: null,
        bets: [],
      });

    case 'BettingOpened':
      if (event.roundId < state.roundId) return unchanged;
      if (event.roundId > state.roundId) return resync;
      if (!canTransition(state.phase, 'COUNTDOWN')) return unchanged;
      return changed({ phase: 'COUNTDOWN', bettingOpen: true, phaseDeadline: now + event.remainingMs });

    case 'BettingClosed':
      if (event.roundId !== state.roundId) return event.roundId > state.roundId ? resync : unchanged;
      return state.bettingOpen ? changed({ bettingOpen: false }) : unchanged;

    case 'RoundStarted':
      if (event.roundId < state.roundId) return unchanged;
      if (event.roundId > state.roundId) return resync;
      if (!canTransition(state.phase, 'RUNNING')) return unchanged;
      return changed({ phase: 'RUNNING', bettingOpen: false, phaseDeadline: null, growthRate: event.growthRate });

    case 'MultiplierUpdated':
      return event.roundId > state.roundId ? resync : unchanged;

    case 'RoundCrashed': {
      if (event.roundId < state.roundId) return unchanged;
      if (event.roundId > state.roundId) return resync;
      if (!canTransition(state.phase, 'CRASHED')) return unchanged;
      const entry: RoundResult = {
        roundId: event.roundId,
        crashPoint: event.crashPoint,
        crashedAt: event.crashedAt,
      };
      return changed({
        phase: 'CRASHED',
        phaseDeadline: null,
        crashPoint: event.crashPoint,
        history: [entry, ...state.history.filter((round) => round.roundId !== event.roundId)].slice(0, LIST_CAP),
      });
    }

    case 'RoundSettled':
      if (event.roundId < state.roundId) return unchanged;
      if (event.roundId > state.roundId) return resync;
      if (!canTransition(state.phase, 'SETTLED')) return unchanged;
      return changed({ phase: 'SETTLED', phaseDeadline: now + event.remainingMs });

    case 'BetAccepted':
    case 'CashOutAccepted':
      if (event.bet.roundId !== state.roundId) return unchanged;
      return changed({ bets: upsertBet(state.bets, event.bet) });

    case 'BetSettled': {
      if (event.bet.roundId !== state.roundId) return unchanged;
      const bets = upsertBet(state.bets, event.bet);
      const settled = bets.find((bet) => bet.betId === event.bet.betId) ?? event.bet;
      const myBets = isMine(settled, state.player?.playerTag)
        ? [settled, ...state.myBets.filter((bet) => bet.betId !== settled.betId)].slice(0, LIST_CAP)
        : state.myBets;
      const topPayouts =
        settled.status === 'CASHED_OUT' && !settled.isSample
          ? [...state.topPayouts.filter((bet) => bet.betId !== settled.betId), settled]
              .sort((a, b) => (b.payout ?? 0) - (a.payout ?? 0))
              .slice(0, TOP_CAP)
          : state.topPayouts;
      return changed({ bets, myBets, topPayouts });
    }

    case 'BalanceUpdated':
      return state.player ? changed({ player: { ...state.player, balance: event.balance } }) : unchanged;
  }
}
