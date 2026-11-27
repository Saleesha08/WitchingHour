import { HttpError, HubConnectionBuilder, HubConnectionState, LogLevel } from '@microsoft/signalr';
import type { HubConnection } from '@microsoft/signalr';
import { API_BASE_URL, clampBetSlots } from '../config/gameConfig';
import { GameError } from '../types/game';
import type { Bet, Cents, Fairness, GameErrorCode, GameEvent, GameMode, GameSnapshot, PlaceBetRequest, RoundResult } from '../types/game';
import { centsToCredits, creditsToCents } from '../utils/money';
import { forgetSessionToken, getSessionToken } from './engineSession';
import type { GameTransport, TransportListeners } from './transport';

const RETRY_MS = 5000;
const LIST_CAP = 200;
const TOP_CAP = 20;
/**
 * Bets are settled this long after the crash. Payouts are sent once the wallet has credited them, so
 * a cash-out made just before the crash can be reported just after it.
 */
const SETTLE_DELAY_MS = 1500;
/** Players from the API's dev-token have this id prefix and an in-memory wallet. */
const DEMO_PLAYER_PREFIX = 'demo_';

// ── Wire format of /livecrashhub (see LiveCrashEngine and LiveCrashHub in the Game Engine API) ──

type WireStatus = 'BETTING' | 'FLYING' | 'CRASHED';

interface WireRound {
  id: number;
  status: WireStatus;
  startedAt: number;
  phaseEndsAt: number;
  crashedAt: number | null;
  crashPoint: number | null;
  serverSeedHash?: string;
  clientSeed?: string | null;
  nonce?: number;
  /** Sent once the round has crashed (the game's Live.RevealSeedEachRound setting). */
  serverSeed?: string | null;
}

/** Another player's bet: the name is masked and there is no bet id. */
interface WirePublicBet {
  roundId: number;
  player: string;
  slot: number;
  amount: number;
  cashedOutAt: number | null;
  win: number | null;
}

interface WireMyBet {
  id: string;
  roundId: number;
  slot: number;
  amount: number;
  autoCashOut: number | null;
  status: 'Pending' | 'Active' | 'CashedOut' | 'Lost' | 'Cancelled';
  cashedOutAt: number | null;
  win: number | null;
}

/** A past bet from GetMyBets / GetTopPayouts, rebuilt by the API from the wallet records. */
interface WireHistoryBet {
  id: string;
  roundId: number;
  player: string;
  amount: number;
  cashedOutAt: number | null;
  win: number | null;
  placedAt: number;
}

interface WireSnapshot {
  player: { playerId: string; username: string; currency: string };
  balance: number | null;
  /** slots: bets a player may have per round (the game's Live.MaxBetsPerPlayer). */
  config: { minBet: number; maxBet: number; growthRate: number; minAutoCashOut: number; maxMultiplier: number; slots?: number };
  state: {
    serverTime: number;
    round: WireRound;
    multiplier: number | null;
    history: { roundId: number; crashPoint: number }[];
    bets: WirePublicBet[];
    myBets: WireMyBet[];
  };
}

interface WireResult {
  ok: boolean;
  error: string | null;
  balance: number | null;
}

/** Matches LiveCrashEngine.Mask, which is how our own bets appear in the public feed. */
function mask(name: string): string {
  return name.length <= 2 ? `${name}***` : `${name.slice(0, 2)}***`;
}

function errorCode(message: string): GameErrorCode {
  if (/betting is closed|round started before/i.test(message)) return 'BETTING_CLOSED';
  if (/already have a bet/i.test(message)) return 'DUPLICATE_BET';
  if (/too late|crashed/i.test(message)) return 'ROUND_CRASHED';
  if (/not in flight/i.test(message)) return 'ROUND_NOT_RUNNING';
  if (/no active bet/i.test(message)) return 'BET_NOT_FOUND';
  if (/auto cash-out/i.test(message)) return 'INVALID_AUTO_CASH_OUT';
  if (/insufficient|funds/i.test(message)) return 'INSUFFICIENT_BALANCE';
  return 'UNKNOWN';
}

/**
 * Plays Witching Hour on the Game Engine API's LiveCrash engine. The engine owns the rounds, the
 * crash point, every bet and every balance: this file only translates its messages into the events
 * the rest of the game already understands, and never computes an outcome or a payout.
 *
 * The engine has three phases (BETTING, FLYING, CRASHED) where the game has five, so a new round is
 * reported as RoundStarting + BettingOpened, and bets settle shortly after the crash.
 */
export class EngineTransport implements GameTransport {
  readonly mode: GameMode = 'engine';
  private hub?: HubConnection;
  private listeners?: TransportListeners;
  private stopped = false;
  private retryTimer?: ReturnType<typeof setTimeout>;
  private settleTimer?: ReturnType<typeof setTimeout>;
  private buffered: GameEvent[] | null = null;

  private username = '';
  private currency = '';
  private demo = false;
  private growthRate = 0.12;
  private balance: Cents = 0;
  /** Server clock minus ours, so phase times from the server line up with performance.now(). */
  private clockOffset = 0;
  private round: WireRound | null = null;
  /** The current round's bets by id: other players' from the public feed, and our own. */
  private bets = new Map<string, Bet>();
  /** Bet slots this game shows; the engine's slots above it are ignored. */
  private slots = 1;
  /** Slots with a PlaceBet in flight, whose bet can reach the public feed before the reply. */
  private placing = new Set<number>();
  /** Kept across reconnects, which the engine's snapshot doesn't cover. */
  private history: RoundResult[] = [];
  private myHistory: Bet[] = [];
  private topPayouts: Bet[] = [];
  private fairness: Fairness = { current: null, lastRevealed: null };

  async connect(listeners: TransportListeners): Promise<void> {
    this.listeners = listeners;
    this.stopped = false;
    listeners.onConnection('connecting');
    try {
      await this.startHub();
      await this.resync();
      listeners.onConnection('online');
    } catch (error) {
      listeners.onConnection('offline');
      if (error instanceof GameError && error.code === 'UNAUTHORIZED' && /lobby/i.test(error.message)) {
        console.error(error.message);
        return; // Retrying can't help: only the lobby can issue a new session.
      }
      console.error('Failed to connect to the Game Engine API', error);
      this.scheduleRetry();
    }
  }

  disconnect(): void {
    this.stopped = true;
    clearTimeout(this.retryTimer);
    clearTimeout(this.settleTimer);
    const hub = this.hub;
    this.hub = undefined;
    void hub?.stop();
  }

  async placeBet(request: PlaceBetRequest) {
    this.placing.add(request.slot);
    try {
      const result = await this.invoke<WireResult & { bet: WireMyBet | null }>(
        'PlaceBet',
        request.slot,
        centsToCredits(request.amount),
        request.autoCashOut,
      );
      if (result.balance !== null) this.balance = creditsToCents(result.balance);
      if (!result.ok || !result.bet) throw new GameError(errorCode(result.error ?? ''), result.error ?? 'The bet was not accepted.');
      const bet = this.toMyBet(result.bet);
      this.bets.set(bet.betId, bet);
      return { bet, balance: this.balance };
    } finally {
      this.placing.delete(request.slot);
    }
  }

  async cashOut(betId: string) {
    const current = this.bets.get(betId);
    if (!current) throw new GameError('BET_NOT_FOUND', 'That bet is no longer in play.');
    const result = await this.invoke<WireResult & { multiplier: number | null; win: number | null }>('CashOut', current.slot);
    if (!result.ok || result.multiplier === null || result.win === null) {
      throw new GameError(errorCode(result.error ?? ''), result.error ?? 'The cash-out was not accepted.');
    }
    if (result.balance !== null) this.balance = creditsToCents(result.balance);
    const bet: Bet = {
      ...(this.bets.get(betId) ?? current),
      status: 'CASHED_OUT',
      cashOutMultiplier: result.multiplier,
      payout: creditsToCents(result.win),
    };
    this.bets.set(betId, bet);
    return { bet, balance: this.balance };
  }

  /** Events that arrive while the snapshot is in flight are replayed on top of it, in order. */
  async resync(): Promise<void> {
    this.buffered = [];
    try {
      const [wire, mine, top] = await Promise.all([
        this.invoke<WireSnapshot>('GetSnapshot'),
        this.invokeHistory('GetMyBets'),
        this.invokeHistory('GetTopPayouts'),
      ]);
      // The snapshot leaves the balance out if the wallet didn't answer in time.
      if (wire.balance === null) wire.balance = await this.invoke<number>('GetBalance');
      const snapshot = this.toSnapshot(wire, mine, top);
      this.listeners?.onSnapshot(snapshot);
      const pending = this.buffered ?? [];
      this.buffered = null;
      for (const event of pending) this.listeners?.onEvent(event);
    } finally {
      this.buffered = null;
    }
  }

  /** Balances belong to the player's wallet, so there is nothing to reset here. */
  async resetDemoBalance(): Promise<void> {
    throw new GameError('UNKNOWN', 'Your balance comes from your casino wallet and cannot be reset here.');
  }

  // ── Connection ────────────────────────────────────────────────────────

  private async startHub(): Promise<void> {
    const token = await getSessionToken();
    const previous = this.hub;
    const hub = this.buildHub(token);
    this.hub = hub;
    await previous?.stop();
    try {
      await hub.start();
    } catch (error) {
      // A lapsed or foreign token: drop it, so the retry starts a new session.
      if (error instanceof HttpError && error.statusCode === 401) forgetSessionToken();
      throw error;
    }
  }

  private buildHub(token: string): HubConnection {
    const hub = new HubConnectionBuilder()
      .withUrl(`${API_BASE_URL}/livecrashhub`, { accessTokenFactory: () => token })
      .withAutomaticReconnect([0, 1000, 2000, 5000, 10000])
      .configureLogging(LogLevel.Warning)
      .build();

    hub.on('Round', (round: WireRound) => this.onRound(round));
    hub.on('Tick', (tick: { t: number; m: number }) => this.onTick(tick));
    hub.on('BetPlaced', (bet: WirePublicBet) => this.onPublicBet(bet));
    hub.on('CashedOut', (bet: WirePublicBet) => this.onPublicBet(bet));
    hub.on('MyBet', (message: { bet: WireMyBet; balance: number | null }) => this.onMyBet(message.bet, message.balance));

    hub.onreconnecting(() => this.listeners?.onConnection('reconnecting'));
    hub.onreconnected(() => {
      void this.resync()
        .then(() => this.listeners?.onConnection('online'))
        .catch(() => {
          this.listeners?.onConnection('offline');
          this.scheduleRetry();
        });
    });
    hub.onclose(() => {
      if (this.stopped || this.hub !== hub) return;
      this.listeners?.onConnection('offline');
      this.scheduleRetry();
    });
    return hub;
  }

  private async invoke<T>(method: string, ...args: unknown[]): Promise<T> {
    const hub = this.hub;
    if (!hub || hub.state !== HubConnectionState.Connected) {
      throw new GameError('NETWORK', 'Not connected to the game server. Please wait a moment.');
    }
    try {
      return await hub.invoke<T>(method, ...args);
    } catch (error) {
      throw new GameError('NETWORK', error instanceof Error ? error.message : 'The game server did not respond.');
    }
  }

  /** Past bets are a nice-to-have: without them the game still plays, with the lists it already has. */
  private async invokeHistory(method: 'GetMyBets' | 'GetTopPayouts'): Promise<WireHistoryBet[] | null> {
    try {
      return await this.invoke<WireHistoryBet[]>(method);
    } catch (error) {
      console.warn(`${method} failed; showing this session's bets only.`, error);
      return null;
    }
  }

  private scheduleRetry(): void {
    clearTimeout(this.retryTimer);
    this.retryTimer = setTimeout(() => {
      if (this.stopped || !this.listeners) return;
      void this.connect(this.listeners);
    }, RETRY_MS);
  }

  private emit(event: GameEvent): void {
    if (this.buffered) this.buffered.push(event);
    else this.listeners?.onEvent(event);
  }

  private serverNow(): number {
    return Date.now() + this.clockOffset;
  }

  // ── Server events ─────────────────────────────────────────────────────

  private onRound(round: WireRound): void {
    const previous = this.round;
    if (previous && round.id < previous.id) return;
    const isNew = !previous || round.id !== previous.id;
    this.round = round;
    this.trackFairness(round);
    if (isNew) {
      clearTimeout(this.settleTimer);
      this.bets.clear();
    }

    switch (round.status) {
      case 'BETTING': {
        const remainingMs = Math.max(0, round.phaseEndsAt - this.serverNow());
        this.emit({ type: 'RoundStarting', roundId: round.id, remainingMs });
        this.emit({ type: 'BettingOpened', roundId: round.id, remainingMs });
        break;
      }
      case 'FLYING':
        this.emit({ type: 'BettingClosed', roundId: round.id });
        this.emit({
          type: 'RoundStarted',
          roundId: round.id,
          growthRate: this.growthRate,
          elapsedMs: Math.max(0, this.serverNow() - round.startedAt),
        });
        break;
      case 'CRASHED': {
        const crashedAt = round.crashedAt ?? this.serverNow();
        const crashPoint = round.crashPoint ?? 1;
        this.emit({ type: 'RoundCrashed', roundId: round.id, crashPoint, elapsedMs: crashedAt - round.startedAt, crashedAt });
        this.remember({ roundId: round.id, crashPoint, crashedAt });
        clearTimeout(this.settleTimer);
        this.settleTimer = setTimeout(() => this.settle(round), SETTLE_DELAY_MS);
        break;
      }
    }
  }

  private onTick({ t, m }: { t: number; m: number }): void {
    this.clockOffset = t - Date.now();
    const round = this.round;
    if (!round || round.status !== 'FLYING') return;
    this.emit({ type: 'MultiplierUpdated', roundId: round.id, elapsedMs: t - round.startedAt, multiplier: m });
  }

  /** The seeds behind each round, and the last one revealed at a crash. Kept across reconnects. */
  private trackFairness(round: WireRound): void {
    if (!round.serverSeedHash) return;
    const proof = {
      roundId: round.id,
      serverSeedHash: round.serverSeedHash,
      clientSeed: round.clientSeed ?? null,
      nonce: round.nonce ?? 0,
    };
    const revealed =
      round.status === 'CRASHED' && round.serverSeed && round.crashPoint !== null
        ? { ...proof, serverSeed: round.serverSeed, crashPoint: round.crashPoint }
        : this.fairness.lastRevealed;
    this.fairness = { current: proof, lastRevealed: revealed };
    this.listeners?.onFairness?.(this.fairness);
  }

  /** Bets still in play when the settle delay ends were lost. */
  private settle(round: WireRound): void {
    if (this.round?.id !== round.id) return;
    for (const bet of this.bets.values()) {
      if (!bet.settled) this.settleBet(bet.status === 'ACCEPTED' ? { ...bet, status: 'LOST' } : bet);
    }
    this.emit({ type: 'RoundSettled', roundId: round.id, remainingMs: Math.max(0, round.phaseEndsAt - this.serverNow()) });
  }

  private settleBet(bet: Bet): void {
    const settled: Bet = { ...bet, settled: true };
    this.bets.set(settled.betId, settled);
    this.emit({ type: 'BetSettled', bet: settled });
    if (settled.playerTag === this.username) {
      this.myHistory = [settled, ...this.myHistory.filter((b) => b.betId !== settled.betId)].slice(0, LIST_CAP);
    }
    if (settled.status === 'CASHED_OUT') {
      this.topPayouts = [...this.topPayouts.filter((b) => b.betId !== settled.betId), settled]
        .sort((a, b) => (b.payout ?? 0) - (a.payout ?? 0))
        .slice(0, TOP_CAP);
    }
  }

  private onPublicBet(wire: WirePublicBet): void {
    if (this.isMine(wire)) return; // Our own bet is reported privately, with its id and balance.
    const bet = this.toPublicBet(wire);
    this.bets.set(bet.betId, bet);
    this.report(bet);
  }

  private onMyBet(wire: WireMyBet, balance: number | null): void {
    if (wire.slot >= this.slots || wire.status === 'Pending' || wire.status === 'Cancelled') return;
    const bet = this.toMyBet(wire);
    this.bets.set(bet.betId, bet);
    this.report(bet);
    if (balance !== null) {
      this.balance = creditsToCents(balance);
      this.emit({ type: 'BalanceUpdated', balance: this.balance });
    }
  }

  /** Once the round has crashed, a bet's news is final, including a payout that arrived late. */
  private report(bet: Bet): void {
    const round = this.round;
    const crashed = round?.id === bet.roundId && round.status === 'CRASHED';
    if (bet.status === 'LOST' || (crashed && bet.status === 'CASHED_OUT')) this.settleBet(bet);
    else this.emit({ type: bet.status === 'CASHED_OUT' ? 'CashOutAccepted' : 'BetAccepted', bet });
  }

  // ── Mapping ───────────────────────────────────────────────────────────

  /** The public feed can't tell us apart from a player with the same first two letters, so the slot and our own bet decide. */
  private isMine(wire: WirePublicBet): boolean {
    if (wire.slot >= this.slots || wire.player !== mask(this.username)) return false;
    if (this.placing.has(wire.slot)) return true;
    return [...this.bets.values()].some(
      (bet) => bet.playerTag === this.username && bet.roundId === wire.roundId && bet.slot === wire.slot,
    );
  }

  private toMyBet(wire: WireMyBet): Bet {
    const existing = this.bets.get(wire.id);
    return {
      betId: wire.id,
      roundId: wire.roundId,
      slot: wire.slot,
      playerTag: this.username,
      isSample: false,
      stake: creditsToCents(wire.amount),
      autoCashOut: wire.autoCashOut,
      cashOutMultiplier: wire.cashedOutAt,
      payout: wire.status === 'CashedOut' && wire.win !== null ? creditsToCents(wire.win) : null,
      status: wire.status === 'CashedOut' ? 'CASHED_OUT' : wire.status === 'Lost' ? 'LOST' : 'ACCEPTED',
      settled: existing?.settled ?? false,
      placedAt: existing?.placedAt ?? Date.now(),
    };
  }

  /** Without a bet id, a player's slot in the round identifies the bet. */
  private toPublicBet(wire: WirePublicBet): Bet {
    const betId = `${wire.roundId}:${wire.player}:${wire.slot}`;
    const existing = this.bets.get(betId);
    const cashedOut = wire.cashedOutAt !== null;
    return {
      betId,
      roundId: wire.roundId,
      slot: wire.slot,
      playerTag: wire.player,
      isSample: false,
      stake: creditsToCents(wire.amount),
      autoCashOut: null,
      cashOutMultiplier: wire.cashedOutAt,
      payout: cashedOut && wire.win !== null ? creditsToCents(wire.win) : null,
      status: cashedOut ? 'CASHED_OUT' : 'ACCEPTED',
      settled: existing?.settled ?? false,
      placedAt: existing?.placedAt ?? Date.now(),
    };
  }

  /** The API keeps the win, not the auto cash-out, and a bet with no win was lost. */
  private toHistoryBet(wire: WireHistoryBet): Bet {
    const won = wire.win !== null;
    return {
      betId: wire.id,
      roundId: wire.roundId,
      slot: 0, // Past bets don't record their slot; they are only listed, never acted on.
      playerTag: wire.player,
      isSample: false,
      stake: creditsToCents(wire.amount),
      autoCashOut: null,
      cashOutMultiplier: wire.cashedOutAt,
      payout: won ? creditsToCents(wire.win!) : null,
      status: won ? 'CASHED_OUT' : 'LOST',
      settled: true,
      placedAt: wire.placedAt,
    };
  }

  /**
   * Past bets come from the API's wallet records, so they survive a reload and a server restart. Where this
   * session already has a bet (with its exact cash-out and auto cash-out), that copy is kept. The current
   * round's bet stays with the live feed until the round has crashed.
   */
  private loadHistory(round: WireRound, mine: WireHistoryBet[] | null, top: WireHistoryBet[] | null): void {
    if (mine) {
      const known = new Map(
        [...this.myHistory, ...this.bets.values()]
          .filter((bet) => bet.settled && bet.playerTag === this.username)
          .map((bet) => [bet.betId, bet]),
      );
      const fromServer = mine
        .filter((wire) => wire.roundId !== round.id || round.status === 'CRASHED')
        .map((wire) => known.get(wire.id) ?? this.toHistoryBet(wire));
      const sessionOnly = [...known.values()].filter((bet) => !fromServer.some((listed) => listed.betId === bet.betId));
      this.myHistory = [...fromServer, ...sessionOnly].sort((a, b) => b.placedAt - a.placedAt).slice(0, LIST_CAP);
    }
    if (top) this.topPayouts = top.map((wire) => this.toHistoryBet(wire));
  }

  private remember(result: RoundResult): void {
    this.history = [result, ...this.history.filter((round) => round.roundId !== result.roundId)].slice(0, LIST_CAP);
  }

  private toSnapshot(wire: WireSnapshot, mine: WireHistoryBet[] | null, top: WireHistoryBet[] | null): GameSnapshot {
    const { player, config, state } = wire;
    const round = state.round;
    this.clockOffset = state.serverTime - Date.now();
    this.username = player.username;
    this.currency = player.currency;
    this.demo = player.playerId.startsWith(DEMO_PLAYER_PREFIX);
    this.growthRate = config.growthRate;
    this.slots = clampBetSlots(config.slots);
    if (wire.balance !== null) this.balance = creditsToCents(wire.balance);
    if (this.round?.id !== round.id) clearTimeout(this.settleTimer);
    this.round = round;
    this.trackFairness(round);

    const crashed = round.status === 'CRASHED';
    this.bets.clear();
    for (const wireBet of state.myBets) {
      if (wireBet.roundId !== round.id || wireBet.slot >= this.slots || wireBet.status === 'Cancelled') continue;
      const bet = this.toMyBet(wireBet);
      this.bets.set(bet.betId, { ...bet, settled: crashed });
    }
    for (const wireBet of state.bets) {
      if (this.isMine(wireBet)) continue;
      const bet = this.toPublicBet(wireBet);
      // In a crashed round, a bet with no cash-out was lost.
      this.bets.set(bet.betId, crashed ? { ...bet, status: bet.status === 'ACCEPTED' ? 'LOST' : bet.status, settled: true } : bet);
    }
    this.loadHistory(round, mine, top);

    // The engine keeps a short list; ours carries on from it for as long as the page is open.
    for (const entry of [...state.history].reverse()) {
      if (!this.history.some((known) => known.roundId === entry.roundId)) {
        this.remember({ roundId: entry.roundId, crashPoint: entry.crashPoint, crashedAt: 0 });
      }
    }
    this.history.sort((a, b) => b.roundId - a.roundId);

    const now = state.serverTime;
    return {
      roundId: round.id,
      // A crashed round only has its results left to show, which is the game's SETTLED phase.
      phase: round.status === 'BETTING' ? 'COUNTDOWN' : round.status === 'FLYING' ? 'RUNNING' : 'SETTLED',
      phaseRemainingMs: Math.max(0, round.phaseEndsAt - now),
      bettingOpen: round.status === 'BETTING',
      elapsedMs:
        round.status === 'FLYING' ? Math.max(0, now - round.startedAt) : crashed ? (round.crashedAt ?? now) - round.startedAt : 0,
      multiplier: state.multiplier ?? round.crashPoint ?? 1,
      growthRate: config.growthRate,
      crashPoint: round.crashPoint,
      bets: [...this.bets.values()],
      history: [...this.history],
      myBets: [...this.myHistory],
      topPayouts: [...this.topPayouts],
      limits: {
        minBet: creditsToCents(config.minBet),
        maxBet: creditsToCents(config.maxBet),
        minAutoCashOut: config.minAutoCashOut,
        maxAutoCashOut: config.maxMultiplier,
      },
      player: { playerTag: this.username, balance: this.balance, currency: this.currency, demo: this.demo },
      betSlots: this.slots,
    };
  }
}
