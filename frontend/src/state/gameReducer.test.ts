import { describe, expect, it } from 'vitest';
import { deriveBetButton, liveCashOutLabel, validateBetForm } from '../components/betting/betLogic';
import type { Bet, GameEvent } from '../types/game';
import { fromSnapshot, initialRoundState, reduceEvent, selectMyBet, selectMyBets } from './gameReducer';
import type { RoundState } from './gameReducer';

const player = { playerTag: 'You', balance: 10000 };
const base: RoundState = { ...initialRoundState, roundId: 5, player };

const bet = (overrides: Partial<Bet> = {}): Bet => ({
  betId: 'b1',
  roundId: 5,
  slot: 0,
  playerTag: 'You',
  isSample: false,
  stake: 1000,
  autoCashOut: null,
  cashOutMultiplier: null,
  payout: null,
  status: 'ACCEPTED',
  settled: false,
  placedAt: 0,
  ...overrides,
});

const apply = (state: RoundState, event: GameEvent) => reduceEvent(state, event, 1000);

describe('reduceEvent', () => {
  it('walks a whole round through the phases', () => {
    let state = base;
    state = apply(state, { type: 'BettingOpened', roundId: 5, remainingMs: 8000 }).state;
    expect(state).toMatchObject({ phase: 'COUNTDOWN', bettingOpen: true, phaseDeadline: 9000 });
    state = apply(state, { type: 'BettingClosed', roundId: 5 }).state;
    expect(state.bettingOpen).toBe(false);
    state = apply(state, { type: 'RoundStarted', roundId: 5, growthRate: 0.12, elapsedMs: 0 }).state;
    expect(state.phase).toBe('RUNNING');
    state = apply(state, { type: 'RoundCrashed', roundId: 5, crashPoint: 2.5, elapsedMs: 1, crashedAt: 1 }).state;
    expect(state).toMatchObject({ phase: 'CRASHED', crashPoint: 2.5 });
    expect(state.history[0].crashPoint).toBe(2.5);
    state = apply(state, { type: 'RoundSettled', roundId: 5, remainingMs: 3000 }).state;
    expect(state.phase).toBe('SETTLED');
    state = apply(state, { type: 'RoundStarting', roundId: 6, remainingMs: 2000 }).state;
    expect(state).toMatchObject({ phase: 'WAITING', roundId: 6, crashPoint: null, bets: [] });
  });

  it('ignores stale and replayed phase events', () => {
    const running = { ...base, phase: 'RUNNING' as const };
    const replay = apply(running, { type: 'BettingOpened', roundId: 5, remainingMs: 8000 });
    expect(replay.state).toBe(running);
    expect(replay.needsResync).toBe(false);
    const old = apply(running, { type: 'RoundCrashed', roundId: 4, crashPoint: 2, elapsedMs: 1, crashedAt: 1 });
    expect(old.state).toBe(running);
  });

  it('asks for a resync when an event jumps ahead of what it knows', () => {
    const result = apply(base, { type: 'RoundStarted', roundId: 9, growthRate: 0.12, elapsedMs: 0 });
    expect(result.needsResync).toBe(true);
    expect(result.state).toBe(base);
  });

  it('never lets a late event undo a cash-out', () => {
    const cashed = bet({ status: 'CASHED_OUT', cashOutMultiplier: 2, payout: 2000 });
    let state: RoundState = { ...base, phase: 'RUNNING', bets: [cashed] };
    state = apply(state, { type: 'BetAccepted', bet: bet() }).state;
    expect(selectMyBet(state, 0)?.status).toBe('CASHED_OUT');
  });

  it('records settled bets once, and keeps samples out of Top Payouts', () => {
    const won = bet({ status: 'CASHED_OUT', cashOutMultiplier: 2, payout: 2000, settled: true });
    let state: RoundState = { ...base, bets: [bet()] };
    state = apply(state, { type: 'BetSettled', bet: won }).state;
    state = apply(state, { type: 'BetSettled', bet: won }).state;
    expect(state.myBets).toHaveLength(1);
    expect(state.topPayouts).toHaveLength(1);

    const sample = bet({ betId: 's1', playerTag: 'Sample 01', isSample: true, status: 'CASHED_OUT', payout: 99999, settled: true });
    state = apply(state, { type: 'BetSettled', bet: sample }).state;
    expect(state.topPayouts).toHaveLength(1);
    expect(state.myBets).toHaveLength(1);
  });

  it('restores from a snapshot', () => {
    const state = fromSnapshot(
      {
        roundId: 2, phase: 'COUNTDOWN', phaseRemainingMs: 3000, bettingOpen: true, elapsedMs: 0, multiplier: 1,
        growthRate: 0.12, crashPoint: null, bets: [], history: [], myBets: [], topPayouts: [],
        limits: initialRoundState.limits, player, betSlots: 2,
      },
      500,
    );
    expect(state.phaseDeadline).toBe(3500);
    expect(state.betSlots).toBe(2);
  });

  it('keeps a bet panel count between one and two, whatever the server allows', () => {
    const snapshot = (betSlots: number) =>
      fromSnapshot(
        {
          roundId: 2, phase: 'COUNTDOWN', phaseRemainingMs: 0, bettingOpen: true, elapsedMs: 0, multiplier: 1,
          growthRate: 0.12, crashPoint: null, bets: [], history: [], myBets: [], topPayouts: [],
          limits: initialRoundState.limits, player, betSlots,
        },
        0,
      ).betSlots;
    expect(snapshot(0)).toBe(1);
    expect(snapshot(1)).toBe(1);
    expect(snapshot(5)).toBe(2);
  });

  it('tells the two bets of a round apart by slot', () => {
    const first = bet({ betId: 'b1', slot: 0 });
    const second = bet({ betId: 'b2', slot: 1, stake: 500 });
    let state: RoundState = { ...base, phase: 'COUNTDOWN' };
    state = apply(state, { type: 'BetAccepted', bet: second }).state;
    state = apply(state, { type: 'BetAccepted', bet: first }).state;
    expect(selectMyBet(state, 0)?.betId).toBe('b1');
    expect(selectMyBet(state, 1)?.stake).toBe(500);
    expect(selectMyBets(state).map((b) => b.slot)).toEqual([0, 1]);

    state = apply(state, { type: 'CashOutAccepted', bet: { ...second, status: 'CASHED_OUT', cashOutMultiplier: 2, payout: 1000 } }).state;
    expect(selectMyBet(state, 1)?.status).toBe('CASHED_OUT');
    expect(selectMyBet(state, 0)?.status).toBe('ACCEPTED');
  });
});

describe('deriveBetButton', () => {
  const input = {
    phase: 'WAITING' as const,
    bettingOpen: false,
    myBet: undefined,
    submittingBet: false,
    cashingOut: false,
    canBet: true,
    online: true,
  };

  it('produces each required label', () => {
    expect(deriveBetButton(input).label).toBe('WAITING FOR NEXT ROUND');
    expect(deriveBetButton({ ...input, phase: 'COUNTDOWN', bettingOpen: true }).label).toBe('PLACE BET');
    expect(deriveBetButton({ ...input, phase: 'COUNTDOWN', bettingOpen: true, myBet: bet() }).label).toBe('BET PLACED');
    expect(deriveBetButton({ ...input, phase: 'RUNNING', myBet: bet() }).action).toBe('cashOut');
    expect(liveCashOutLabel(1000, 2.5)).toBe('CASH OUT — 25.00');
    expect(deriveBetButton({ ...input, phase: 'RUNNING', myBet: bet({ status: 'CASHED_OUT', payout: 2500 }) }).label).toBe('CASHED OUT — 25.00');
    expect(deriveBetButton({ ...input, phase: 'CRASHED', myBet: bet() }).label).toBe('BET LOST');
    expect(deriveBetButton({ ...input, phase: 'SETTLED', myBet: bet({ status: 'LOST' }) }).label).toBe('BET LOST');
    expect(deriveBetButton({ ...input, phase: 'SETTLED' }).label).toBe('ROUND FINISHED');
  });

  it('does not claim a cash-out succeeded while one is pending', () => {
    const pending = deriveBetButton({ ...input, phase: 'RUNNING', myBet: bet(), cashingOut: true });
    expect(pending.label).toBe('CASHING OUT…');
    expect(pending.disabled).toBe(true);
    expect(pending.tone).toBe('cashout');
  });

  it('disables actions when they cannot be sent', () => {
    expect(deriveBetButton({ ...input, phase: 'COUNTDOWN', bettingOpen: true, canBet: false }).disabled).toBe(true);
    expect(deriveBetButton({ ...input, phase: 'COUNTDOWN', bettingOpen: true, online: false }).disabled).toBe(true);
    expect(deriveBetButton({ ...input, phase: 'RUNNING', myBet: bet(), online: false }).disabled).toBe(true);
    expect(deriveBetButton({ ...input, phase: 'COUNTDOWN', bettingOpen: true, submittingBet: true }).disabled).toBe(true);
    expect(deriveBetButton({ ...input, phase: 'COUNTDOWN', bettingOpen: false }).disabled).toBe(true);
  });
});

describe('validateBetForm', () => {
  const limits = initialRoundState.limits;
  const form = { amountText: '10', autoEnabled: false, autoText: '2.00' };

  it('accepts a valid bet, with and without auto cash-out', () => {
    expect(validateBetForm(form, 10000, limits)).toEqual({ amount: 1000, autoCashOut: null, error: null });
    expect(validateBetForm({ ...form, autoEnabled: true }, 10000, limits)).toEqual({ amount: 1000, autoCashOut: 2, error: null });
  });

  it('explains each invalid case', () => {
    expect(validateBetForm({ ...form, amountText: '0' }, 10000, limits).error).toMatch(/greater than zero/);
    expect(validateBetForm({ ...form, amountText: 'abc' }, 10000, limits).error).toMatch(/valid amount/);
    expect(validateBetForm({ ...form, amountText: '0.50' }, 10000, limits).error).toMatch(/minimum/);
    expect(validateBetForm({ ...form, amountText: '5000' }, 1000000, limits).error).toMatch(/maximum/);
    expect(validateBetForm({ ...form, amountText: '200' }, 10000, limits).error).toMatch(/Not enough/);
    expect(validateBetForm({ ...form, autoEnabled: true, autoText: '1' }, 10000, limits).error).toMatch(/Auto cash-out/);
  });
});
