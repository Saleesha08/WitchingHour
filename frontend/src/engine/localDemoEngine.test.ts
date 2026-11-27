import { beforeEach, describe, expect, it } from 'vitest';
import { LOCAL_ENGINE_DEFAULTS } from '../config/gameConfig';
import { GameError } from '../types/game';
import type { GameErrorCode, GameEvent, PlaceBetRequest } from '../types/game';
import { timeToReachMs } from '../utils/multiplier';
import { createCrashSource, crashPointFromUniform, parseCrashList } from './crashSource';
import { LocalDemoEngine } from './localDemoEngine';
import { assertTransition, canTransition } from './roundMachine';

const options = LOCAL_ENGINE_DEFAULTS;

function setup(script: number[], balance = options.startingBalance) {
  let time = 0;
  const events: GameEvent[] = [];
  const engine = new LocalDemoEngine({
    options,
    crashSource: createCrashSource({ seed: 1, script, houseEdge: options.houseEdge, maxCrashPoint: options.maxCrashPoint }),
    now: () => time,
    onEvent: (event) => events.push(event),
    initial: { balance, history: [], myBets: [], nextRoundId: 1 },
  });
  const advance = (ms: number) => {
    time += ms;
    engine.tick();
  };
  const toBetting = () => advance(options.waitingMs);
  const toRunning = () => advance(options.countdownMs);
  const flyTo = (multiplier: number) => advance(timeToReachMs(multiplier, options.growthRate));
  const request = (overrides: Partial<PlaceBetRequest> = {}): PlaceBetRequest => ({
    roundId: engine.getSnapshot().roundId,
    slot: 0,
    amount: 1000,
    autoCashOut: null,
    clientRequestId: 'req-1',
    ...overrides,
  });
  const balanceOf = () => engine.getSnapshot().player!.balance;
  return { engine, events, advance, toBetting, toRunning, flyTo, request, balanceOf };
}

function expectGameError(action: () => unknown, code: GameErrorCode) {
  try {
    action();
  } catch (error) {
    expect(error).toBeInstanceOf(GameError);
    expect((error as GameError).code).toBe(code);
    return;
  }
  throw new Error(`Expected ${code} to be thrown`);
}

describe('round state machine', () => {
  it('allows only the forward cycle', () => {
    expect(canTransition('WAITING', 'COUNTDOWN')).toBe(true);
    expect(canTransition('SETTLED', 'WAITING')).toBe(true);
    expect(canTransition('WAITING', 'RUNNING')).toBe(false);
    expect(canTransition('RUNNING', 'COUNTDOWN')).toBe(false);
    expect(() => assertTransition('CRASHED', 'RUNNING')).toThrow();
  });
});

describe('round lifecycle', () => {
  it('runs several complete rounds in order without intervention', () => {
    const { engine, events, advance } = setup([2, 1.5]);
    const phases: string[] = [];
    let last = '';
    for (let i = 0; i < 1000; i += 1) {
      advance(50);
      const { phase } = engine.getSnapshot();
      if (phase !== last) phases.push(phase);
      last = phase;
    }
    expect(phases.slice(0, 9)).toEqual([
      'WAITING', 'COUNTDOWN', 'RUNNING', 'CRASHED', 'SETTLED', 'WAITING', 'COUNTDOWN', 'RUNNING', 'CRASHED',
    ]);
    const crashes = events.filter((event) => event.type === 'RoundCrashed');
    expect(crashes.map((event) => event.type === 'RoundCrashed' && event.crashPoint).slice(0, 2)).toEqual([2, 1.5]);
    expect(engine.getSnapshot().history.slice(-2).map((round) => round.crashPoint)).toEqual([1.5, 2]);
  });

  it('does not reveal the crash point until the round has crashed', () => {
    const { engine, toBetting, toRunning, flyTo } = setup([3]);
    expect(engine.getSnapshot().crashPoint).toBeNull();
    toBetting();
    expect(engine.getSnapshot().crashPoint).toBeNull();
    toRunning();
    expect(engine.getSnapshot().crashPoint).toBeNull();
    flyTo(3);
    expect(engine.getSnapshot().crashPoint).toBe(3);
  });

  it('crashes a 1.00x round immediately on start', () => {
    const { engine, toBetting, toRunning } = setup([1]);
    toBetting();
    toRunning();
    expect(engine.getSnapshot().phase).toBe('CRASHED');
  });
});

describe('betting', () => {
  it('deducts the stake exactly once and confirms the bet', () => {
    const { engine, events, toBetting, request, balanceOf } = setup([2]);
    toBetting();
    const { bet } = engine.placeBet(request());
    expect(bet.status).toBe('ACCEPTED');
    expect(balanceOf()).toBe(options.startingBalance - 1000);
    expect(events.some((event) => event.type === 'BetAccepted')).toBe(true);
  });

  it('rejects bets outside the betting window', () => {
    const { engine, toBetting, toRunning, request } = setup([50]);
    expectGameError(() => engine.placeBet(request()), 'BETTING_CLOSED');
    toBetting();
    toRunning();
    expectGameError(() => engine.placeBet(request()), 'BETTING_CLOSED');
  });

  it('rejects invalid amounts and insufficient balance', () => {
    const { engine, toBetting, request, balanceOf } = setup([2], 500);
    toBetting();
    expectGameError(() => engine.placeBet(request({ amount: 0 })), 'INVALID_AMOUNT');
    expectGameError(() => engine.placeBet(request({ amount: -100 })), 'INVALID_AMOUNT');
    expectGameError(() => engine.placeBet(request({ amount: 1000 })), 'INSUFFICIENT_BALANCE');
    expect(balanceOf()).toBe(500);
  });

  it('treats a repeated request id as the same bet and refuses a second bet', () => {
    const { engine, toBetting, request, balanceOf } = setup([2]);
    toBetting();
    const first = engine.placeBet(request());
    const replay = engine.placeBet(request());
    expect(replay.bet.betId).toBe(first.bet.betId);
    expect(balanceOf()).toBe(options.startingBalance - 1000);
    expectGameError(() => engine.placeBet(request({ clientRequestId: 'req-2' })), 'DUPLICATE_BET');
    expect(balanceOf()).toBe(options.startingBalance - 1000);
  });

  it('takes a second bet in the other slot, and no third', () => {
    const { engine, toBetting, request, balanceOf } = setup([2]);
    toBetting();
    const first = engine.placeBet(request());
    const second = engine.placeBet(request({ slot: 1, amount: 500, clientRequestId: 'req-2' }));
    expect(second.bet.slot).toBe(1);
    expect(second.bet.betId).not.toBe(first.bet.betId);
    expect(balanceOf()).toBe(options.startingBalance - 1500);
    expectGameError(() => engine.placeBet(request({ slot: 1, clientRequestId: 'req-3' })), 'DUPLICATE_BET');
    expectGameError(() => engine.placeBet(request({ slot: 2, clientRequestId: 'req-4' })), 'UNKNOWN');
    expect(balanceOf()).toBe(options.startingBalance - 1500);
  });
});

describe('two bets in one round', () => {
  it('cashes each out on its own, and settles the one left in as lost', () => {
    const { engine, toBetting, toRunning, flyTo, advance, request, balanceOf } = setup([3]);
    toBetting();
    const early = engine.placeBet(request({ amount: 1000, autoCashOut: 1.5 })).bet;
    const late = engine.placeBet(request({ slot: 1, amount: 2000, clientRequestId: 'req-2' })).bet;
    toRunning();
    flyTo(2);
    const bets = () => engine.getSnapshot().bets;
    expect(bets().find((bet) => bet.betId === early.betId)?.status).toBe('CASHED_OUT');
    expect(bets().find((bet) => bet.betId === late.betId)?.status).toBe('ACCEPTED');
    advance(timeToReachMs(3, options.growthRate));
    advance(options.crashHoldMs);
    expect(bets().find((bet) => bet.betId === late.betId)?.status).toBe('LOST');
    // Stakes 1000 + 2000 out, 1000 x 1.5 back.
    expect(balanceOf()).toBe(options.startingBalance - 3000 + 1500);
  });
});

describe('cash-out', () => {
  it('pays stake x multiplier once, even if requested twice', () => {
    const { engine, toBetting, toRunning, flyTo, request, balanceOf } = setup([5]);
    toBetting();
    const { bet } = engine.placeBet(request());
    toRunning();
    flyTo(2);
    const first = engine.cashOut(bet.betId);
    expect(first.bet.status).toBe('CASHED_OUT');
    expect(first.bet.cashOutMultiplier).toBeCloseTo(2, 2);
    const afterFirst = balanceOf();
    expect(afterFirst).toBe(options.startingBalance - 1000 + first.bet.payout!);

    const second = engine.cashOut(bet.betId);
    expect(second.bet.payout).toBe(first.bet.payout);
    expect(balanceOf()).toBe(afterFirst);
  });

  it('rejects a cash-out that arrives after the crash', () => {
    const { engine, toBetting, toRunning, flyTo, request, balanceOf } = setup([2]);
    toBetting();
    const { bet } = engine.placeBet(request());
    toRunning();
    flyTo(2);
    expectGameError(() => engine.cashOut(bet.betId), 'ROUND_CRASHED');
    expect(balanceOf()).toBe(options.startingBalance - 1000);
  });

  it('rejects cash-outs for unknown bets and before the round starts', () => {
    const { engine, toBetting, request } = setup([2]);
    toBetting();
    const { bet } = engine.placeBet(request());
    expectGameError(() => engine.cashOut(bet.betId), 'ROUND_NOT_RUNNING');
    expectGameError(() => engine.cashOut('nope'), 'BET_NOT_FOUND');
  });

  it('auto cash-out pays exactly the target even if ticks are far apart', () => {
    const { engine, toBetting, toRunning, flyTo, request, balanceOf } = setup([5]);
    toBetting();
    engine.placeBet(request({ autoCashOut: 1.5 }));
    toRunning();
    flyTo(3);
    const bet = engine.getSnapshot().bets[0];
    expect(bet.status).toBe('CASHED_OUT');
    expect(bet.cashOutMultiplier).toBe(1.5);
    expect(bet.payout).toBe(1500);
    expect(balanceOf()).toBe(options.startingBalance + 500);
  });

  it('auto cash-out at exactly the crash point loses', () => {
    const { engine, toBetting, toRunning, flyTo, request, balanceOf } = setup([2]);
    toBetting();
    engine.placeBet(request({ autoCashOut: 2 }));
    toRunning();
    flyTo(2);
    expect(engine.getSnapshot().bets[0].status).toBe('ACCEPTED');
    expect(engine.getSnapshot().phase).toBe('CRASHED');
    expect(balanceOf()).toBe(options.startingBalance - 1000);
  });
});

describe('settlement', () => {
  let ctx: ReturnType<typeof setup>;

  beforeEach(() => {
    ctx = setup([2]);
    ctx.toBetting();
    ctx.engine.placeBet(ctx.request());
    ctx.toRunning();
    ctx.flyTo(2);
    ctx.advance(options.crashHoldMs);
  });

  it('marks unresolved bets as lost and records them', () => {
    const snapshot = ctx.engine.getSnapshot();
    expect(snapshot.phase).toBe('SETTLED');
    expect(snapshot.bets[0].status).toBe('LOST');
    expect(snapshot.bets[0].settled).toBe(true);
    expect(snapshot.myBets).toHaveLength(1);
  });

  it('never settles the same bet twice', () => {
    ctx.advance(10);
    ctx.advance(10);
    expect(ctx.events.filter((event) => event.type === 'BetSettled')).toHaveLength(1);
  });
});

describe('sample bets', () => {
  it('never affect the balance or the player records', () => {
    let time = 0;
    const events: GameEvent[] = [];
    const engine = new LocalDemoEngine({
      options,
      crashSource: createCrashSource({ seed: 1, script: [50], houseEdge: 0, maxCrashPoint: 1000 }),
      now: () => time,
      onEvent: (event) => events.push(event),
      sampleRandom: () => 0.5,
    });
    for (let i = 0; i < 500; i += 1) {
      time += 50;
      engine.tick();
    }
    const snapshot = engine.getSnapshot();
    expect(events.some((event) => event.type === 'CashOutAccepted' && event.bet.isSample)).toBe(true);
    expect(snapshot.player!.balance).toBe(options.startingBalance);
    expect(snapshot.myBets).toHaveLength(0);
    expect(snapshot.topPayouts).toHaveLength(0);
  });
});

describe('crash distribution', () => {
  it('maps the uniform range onto the expected curve', () => {
    expect(crashPointFromUniform(0, 0.03, 1000)).toBe(1);
    expect(crashPointFromUniform(0.5, 0.03, 1000)).toBe(1.94);
    expect(crashPointFromUniform(0.999999, 0.03, 1000)).toBe(1000);
  });

  it('is reproducible for a given seed, and uses scripted values first', () => {
    const make = () => createCrashSource({ seed: 7, script: [3], houseEdge: 0.03, maxCrashPoint: 1000 });
    const a = make();
    const b = make();
    expect(a.next()).toBe(3);
    b.next();
    expect([a.next(), a.next()]).toEqual([b.next(), b.next()]);
  });

  it('parses a crash list, ignoring anything invalid', () => {
    expect(parseCrashList('1.5, 2,abc,0.5, 10.129')).toEqual([1.5, 2, 10.12]);
    expect(parseCrashList('')).toEqual([]);
  });
});
