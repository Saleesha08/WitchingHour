import { LOCAL_ENGINE_DEFAULTS } from '../config/gameConfig';
import { createCrashSource, mulberry32, readDemoParams } from '../engine/crashSource';
import type { CrashSource } from '../engine/crashSource';
import { LocalDemoEngine } from '../engine/localDemoEngine';
import type { Bet, GameMode, PlaceBetRequest, RoundResult } from '../types/game';
import type { GameTransport, TransportListeners } from './transport';

const STORAGE_KEY = 'wh.localDemo.v1';
const TICK_MS = 50;
/** Keeps "pending" UI states honest: a confirmation is never instantaneous, even locally. */
const SIMULATED_LATENCY_MS = 40;

interface PersistedDemo {
  balance: number;
  history: RoundResult[];
  myBets: Bet[];
  nextRoundId: number;
}

function loadPersisted(): PersistedDemo | undefined {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    return raw ? (JSON.parse(raw) as PersistedDemo) : undefined;
  } catch {
    return undefined;
  }
}

const delay = () => new Promise((resolve) => setTimeout(resolve, SIMULATED_LATENCY_MS));

export class LocalTransport implements GameTransport {
  readonly mode: GameMode = 'local';
  private engine?: LocalDemoEngine;
  private crashSource?: CrashSource;
  private timer?: ReturnType<typeof setInterval>;
  private listeners?: TransportListeners;

  async connect(listeners: TransportListeners): Promise<void> {
    this.listeners = listeners;
    const { seed, script } = readDemoParams(window.location.search);
    this.crashSource = createCrashSource({
      seed,
      script,
      houseEdge: LOCAL_ENGINE_DEFAULTS.houseEdge,
      maxCrashPoint: LOCAL_ENGINE_DEFAULTS.maxCrashPoint,
    });
    this.engine = new LocalDemoEngine({
      options: LOCAL_ENGINE_DEFAULTS,
      crashSource: this.crashSource,
      now: () => performance.now(),
      sampleRandom: mulberry32(seed ^ 0x5bd1e995),
      initial: loadPersisted(),
      onEvent: (event) => {
        listeners.onEvent(event);
        if (event.type === 'BalanceUpdated' || event.type === 'RoundSettled') this.persist();
      },
    });
    listeners.onSnapshot(this.engine.getSnapshot());
    listeners.onConnection('online');
    this.timer = setInterval(() => this.engine?.tick(), TICK_MS);
  }

  disconnect(): void {
    clearInterval(this.timer);
    this.engine = undefined;
  }

  async placeBet(request: PlaceBetRequest) {
    await delay();
    return this.requireEngine().placeBet(request);
  }

  async cashOut(betId: string) {
    await delay();
    return this.requireEngine().cashOut(betId);
  }

  async resync(): Promise<void> {
    this.listeners?.onSnapshot(this.requireEngine().getSnapshot());
  }

  async resetDemoBalance(): Promise<void> {
    this.requireEngine().resetBalance();
  }

  queueCrashPoints(points: number[]): void {
    this.crashSource?.enqueue(points);
  }

  queuedCrashPoints(): number[] {
    return this.crashSource?.queued() ?? [];
  }

  private requireEngine(): LocalDemoEngine {
    if (!this.engine) throw new Error('Local engine is not running');
    return this.engine;
  }

  private persist(): void {
    if (!this.engine) return;
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(this.engine.getPersistable()));
    } catch {
      // Storage full or blocked: the demo keeps working, it just will not survive a reload.
    }
  }
}
