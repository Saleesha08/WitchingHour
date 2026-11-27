import type { LocalEngineOptions } from '../config/gameConfig';
import { GameError } from '../types/game';
import type { Bet, Cents, GameEvent, GameSnapshot, PlaceBetRequest, RoundPhase, RoundResult } from '../types/game';
import { payoutFor } from '../utils/money';
import { floorMultiplier, multiplierAt, timeToReachMs } from '../utils/multiplier';
import type { CrashSource } from './crashSource';
import { assertTransition } from './roundMachine';

export const LOCAL_PLAYER_TAG = 'You';

interface EngineDeps {
  options: LocalEngineOptions;
  crashSource: CrashSource;
  now: () => number;
  onEvent: (event: GameEvent) => void;
  /** Seeded generator for the labelled sample bets. Omit it to run without samples. */
  sampleRandom?: () => number;
  initial?: { balance: Cents; history: RoundResult[]; myBets: Bet[]; nextRoundId: number };
}

interface ScheduledSample {
  at: number;
  bet: Bet;
}

const HISTORY_CAP = 200;
const SAMPLE_STAKES: Cents[] = [500, 1000, 2500, 5000, 10000];

/**
 * In-browser stand-in for the server's GameEngine, with the same rules: it alone owns the crash
 * point, timing and balance. The UI only ever sees the crash point once the round has crashed.
 */
export class LocalDemoEngine {
  private phase: RoundPhase = 'WAITING';
  private phaseEndsAt = 0;
  private roundId: number;
  private crashPoint = 1;
  private startedAt = 0;
  private crashAt = 0;
  private bettingOpen = false;
  private lastBroadcast = 0;
  private balance: Cents;
  private bets: Bet[] = [];
  private samples: ScheduledSample[] = [];
  private requestIndex = new Map<string, string>();
  private history: RoundResult[];
  private myBets: Bet[];
  private counter = 0;
  private readonly deps: EngineDeps;

  constructor(deps: EngineDeps) {
    this.deps = deps;
    this.balance = deps.initial?.balance ?? deps.options.startingBalance;
    this.history = deps.initial?.history ?? [];
    this.myBets = deps.initial?.myBets ?? [];
    this.roundId = deps.initial?.nextRoundId ?? 1;
    this.beginRound(deps.now());
  }

  /**
   * Advances to the current time. Safe to call at any rate: outcomes depend only on timestamps.
   * Each phase starts from `now`, so a tab waking from sleep moves forward instead of replaying
   * every round it missed.
   */
  tick(): void {
    const now = this.deps.now();
    for (;;) {
      switch (this.phase) {
        case 'WAITING':
          if (now < this.phaseEndsAt) return;
          this.openBetting(now);
          break;
        case 'COUNTDOWN':
          this.releaseSamples(now);
          if (now < this.phaseEndsAt) return;
          this.startRunning(now);
          break;
        case 'RUNNING':
          this.processAutoCashOuts(Math.min(now, this.crashAt));
          if (now < this.crashAt) {
            this.broadcastMultiplier(now);
            return;
          }
          this.crash(now);
          break;
        case 'CRASHED':
          if (now < this.phaseEndsAt) return;
          this.settle(now);
          break;
        case 'SETTLED':
          if (now < this.phaseEndsAt) return;
          this.roundId += 1;
          this.setPhase('WAITING');
          this.beginRound(now);
          break;
      }
    }
  }

  placeBet(request: PlaceBetRequest): { bet: Bet; balance: Cents } {
    this.tick();
    const existingId = this.requestIndex.get(request.clientRequestId);
    const replay = existingId && this.bets.find((bet) => bet.betId === existingId);
    if (replay) return { bet: { ...replay }, balance: this.balance };

    if (request.roundId !== this.roundId) {
      throw new GameError('ROUND_MISMATCH', 'That round has already finished.');
    }
    if (this.phase !== 'COUNTDOWN' || !this.bettingOpen) {
      throw new GameError('BETTING_CLOSED', 'Betting is closed for this round.');
    }
    const { limits, betSlots } = this.deps.options;
    if (!Number.isInteger(request.slot) || request.slot < 0 || request.slot >= betSlots) {
      throw new GameError('UNKNOWN', 'That bet panel does not exist.');
    }
    if (this.bets.some((bet) => bet.playerTag === LOCAL_PLAYER_TAG && bet.slot === request.slot)) {
      throw new GameError('DUPLICATE_BET', 'You already have a bet in this panel this round.');
    }
    if (!Number.isInteger(request.amount) || request.amount < limits.minBet || request.amount > limits.maxBet) {
      throw new GameError('INVALID_AMOUNT', 'Bet amount is outside the table limits.');
    }
    if (request.amount > this.balance) {
      throw new GameError('INSUFFICIENT_BALANCE', 'Not enough credits for that bet.');
    }
    const auto = request.autoCashOut;
    if (auto !== null && (auto < limits.minAutoCashOut || auto > limits.maxAutoCashOut)) {
      throw new GameError('INVALID_AUTO_CASH_OUT', 'Auto cash-out is outside the allowed range.');
    }

    this.balance -= request.amount;
    const bet = this.createBet(LOCAL_PLAYER_TAG, request.slot, request.amount, auto, false);
    this.bets.push(bet);
    this.requestIndex.set(request.clientRequestId, bet.betId);
    this.emit({ type: 'BetAccepted', bet: { ...bet } });
    this.emit({ type: 'BalanceUpdated', balance: this.balance });
    return { bet: { ...bet }, balance: this.balance };
  }

  cashOut(betId: string): { bet: Bet; balance: Cents } {
    this.tick();
    const bet = this.bets.find((candidate) => candidate.betId === betId && !candidate.isSample);
    if (!bet) throw new GameError('BET_NOT_FOUND', 'No accepted bet to cash out.');
    if (bet.status === 'CASHED_OUT') return { bet: { ...bet }, balance: this.balance };
    if (bet.status === 'LOST' || this.phase === 'CRASHED' || this.phase === 'SETTLED') {
      throw new GameError('ROUND_CRASHED', 'The witch crashed before your cash-out arrived.');
    }
    if (this.phase !== 'RUNNING') {
      throw new GameError('ROUND_NOT_RUNNING', 'The round has not started yet.');
    }
    const multiplier = this.clampBelowCrash(
      floorMultiplier(multiplierAt(this.deps.now() - this.startedAt, this.deps.options.growthRate)),
    );
    this.applyCashOut(bet, multiplier);
    return { bet: { ...bet }, balance: this.balance };
  }

  getSnapshot(): GameSnapshot {
    const running = this.phase === 'RUNNING';
    const elapsedMs = running ? this.deps.now() - this.startedAt : 0;
    const revealed = this.phase === 'CRASHED' || this.phase === 'SETTLED';
    return {
      roundId: this.roundId,
      phase: this.phase,
      phaseRemainingMs: Math.max(0, this.phaseEndsAt - this.deps.now()),
      bettingOpen: this.bettingOpen,
      elapsedMs,
      multiplier: floorMultiplier(multiplierAt(elapsedMs, this.deps.options.growthRate)),
      growthRate: this.deps.options.growthRate,
      crashPoint: revealed ? this.crashPoint : null,
      bets: this.bets.map((bet) => ({ ...bet })),
      history: [...this.history],
      myBets: [...this.myBets],
      topPayouts: [...this.myBets]
        .filter((bet) => bet.status === 'CASHED_OUT')
        .sort((a, b) => (b.payout ?? 0) - (a.payout ?? 0))
        .slice(0, 20),
      limits: this.deps.options.limits,
      player: { playerTag: LOCAL_PLAYER_TAG, balance: this.balance },
      betSlots: this.deps.options.betSlots,
    };
  }

  /** Demo top-up. Refused while a bet is live so credits cannot be conjured mid-round. */
  resetBalance(): Cents {
    const live = this.bets.some((bet) => !bet.isSample && !bet.settled);
    if (live) throw new GameError('DUPLICATE_BET', 'Wait for your current bet to finish first.');
    this.balance = this.deps.options.startingBalance;
    this.emit({ type: 'BalanceUpdated', balance: this.balance });
    return this.balance;
  }

  getPersistable() {
    return {
      balance: this.balance,
      history: this.history,
      myBets: this.myBets,
      nextRoundId: this.roundId + 1,
    };
  }

  private beginRound(now: number): void {
    this.phaseEndsAt = now + this.deps.options.waitingMs;
    this.crashPoint = this.deps.crashSource.next();
    this.bets = [];
    this.samples = [];
    this.requestIndex.clear();
    this.bettingOpen = false;
    this.emit({ type: 'RoundStarting', roundId: this.roundId, remainingMs: this.deps.options.waitingMs });
  }

  private openBetting(now: number): void {
    this.setPhase('COUNTDOWN');
    this.phaseEndsAt = now + this.deps.options.countdownMs;
    this.bettingOpen = true;
    this.scheduleSamples(now);
    this.emit({ type: 'BettingOpened', roundId: this.roundId, remainingMs: this.deps.options.countdownMs });
  }

  private startRunning(now: number): void {
    this.bettingOpen = false;
    this.emit({ type: 'BettingClosed', roundId: this.roundId });
    this.setPhase('RUNNING');
    this.startedAt = now;
    this.crashAt = now + timeToReachMs(this.crashPoint, this.deps.options.growthRate);
    this.lastBroadcast = now;
    this.emit({
      type: 'RoundStarted',
      roundId: this.roundId,
      growthRate: this.deps.options.growthRate,
      elapsedMs: 0,
    });
  }

  private processAutoCashOuts(effectiveNow: number): void {
    const current = multiplierAt(effectiveNow - this.startedAt, this.deps.options.growthRate);
    for (const bet of this.bets) {
      if (bet.status !== 'ACCEPTED' || bet.autoCashOut === null) continue;
      // A tie with the crash point loses: the cash-out has to land strictly before the crash.
      if (bet.autoCashOut < this.crashPoint && bet.autoCashOut <= current + 1e-9) {
        this.applyCashOut(bet, bet.autoCashOut);
      }
    }
  }

  private applyCashOut(bet: Bet, multiplier: number): void {
    bet.status = 'CASHED_OUT';
    bet.cashOutMultiplier = multiplier;
    bet.payout = payoutFor(bet.stake, multiplier);
    if (!bet.isSample) this.balance += bet.payout;
    this.emit({ type: 'CashOutAccepted', bet: { ...bet } });
    if (!bet.isSample) this.emit({ type: 'BalanceUpdated', balance: this.balance });
  }

  private broadcastMultiplier(now: number): void {
    if (now - this.lastBroadcast < this.deps.options.multiplierBroadcastMs) return;
    this.lastBroadcast = now;
    const elapsedMs = now - this.startedAt;
    this.emit({
      type: 'MultiplierUpdated',
      roundId: this.roundId,
      elapsedMs,
      multiplier: floorMultiplier(multiplierAt(elapsedMs, this.deps.options.growthRate)),
    });
  }

  private crash(now: number): void {
    this.setPhase('CRASHED');
    this.phaseEndsAt = now + this.deps.options.crashHoldMs;
    const crashedAt = Date.now();
    this.history = [{ roundId: this.roundId, crashPoint: this.crashPoint, crashedAt }, ...this.history].slice(0, HISTORY_CAP);
    this.emit({
      type: 'RoundCrashed',
      roundId: this.roundId,
      crashPoint: this.crashPoint,
      elapsedMs: this.crashAt - this.startedAt,
      crashedAt,
    });
  }

  private settle(now: number): void {
    for (const bet of this.bets) {
      if (bet.settled) continue;
      if (bet.status === 'ACCEPTED') bet.status = 'LOST';
      bet.settled = true;
      if (!bet.isSample) this.myBets = [{ ...bet }, ...this.myBets].slice(0, HISTORY_CAP);
      this.emit({ type: 'BetSettled', bet: { ...bet } });
    }
    this.setPhase('SETTLED');
    this.phaseEndsAt = now + this.deps.options.settledMs;
    this.emit({ type: 'RoundSettled', roundId: this.roundId, remainingMs: this.deps.options.settledMs });
  }

  private setPhase(next: RoundPhase): void {
    assertTransition(this.phase, next);
    this.phase = next;
  }

  private clampBelowCrash(multiplier: number): number {
    return Math.max(1, Math.min(multiplier, Math.round(this.crashPoint * 100 - 1) / 100));
  }

  private createBet(playerTag: string, slot: number, stake: Cents, auto: number | null, isSample: boolean): Bet {
    this.counter += 1;
    return {
      betId: `local-${this.roundId}-${this.counter}`,
      roundId: this.roundId,
      slot,
      playerTag,
      isSample,
      stake,
      autoCashOut: auto,
      cashOutMultiplier: null,
      payout: null,
      status: 'ACCEPTED',
      settled: false,
      placedAt: Date.now(),
    };
  }

  /** Sample rows are labelled as such in the UI and never touch the balance or Top Payouts. */
  private scheduleSamples(now: number): void {
    const random = this.deps.sampleRandom;
    if (!random) return;
    const count = 3 + Math.floor(random() * 4);
    for (let i = 0; i < count; i += 1) {
      const stake = SAMPLE_STAKES[Math.floor(random() * SAMPLE_STAKES.length)];
      const target = Math.floor((1.2 + random() * random() * 8) * 100) / 100;
      const bet = this.createBet(`Sample ${String(i + 1).padStart(2, '0')}`, 0, stake, target, true);
      this.samples.push({ at: now + random() * this.deps.options.countdownMs * 0.85, bet });
    }
  }

  private releaseSamples(now: number): void {
    const due = this.samples.filter((sample) => sample.at <= now);
    if (due.length === 0) return;
    this.samples = this.samples.filter((sample) => sample.at > now);
    for (const { bet } of due) {
      this.bets.push(bet);
      this.emit({ type: 'BetAccepted', bet: { ...bet } });
    }
  }

  private emit(event: GameEvent): void {
    this.deps.onEvent(event);
  }
}
