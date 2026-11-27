import type { Bet, Cents, ConnectionState, Fairness, GameEvent, GameMode, GameSnapshot, PlaceBetRequest } from '../types/game';

export interface TransportListeners {
  onEvent: (event: GameEvent) => void;
  onConnection: (state: ConnectionState) => void;
  /** A complete state replacement, delivered on connect and after every reconnect. */
  onSnapshot: (snapshot: GameSnapshot) => void;
  /** Seeds for the Provably Fair dialog, on every round change. Only transports with a server RNG call it. */
  onFairness?: (fairness: Fairness) => void;
}

/** The UI talks to this and has no idea whether rounds run in the browser or on the server. */
export interface GameTransport {
  readonly mode: GameMode;
  connect(listeners: TransportListeners): Promise<void>;
  disconnect(): void;
  placeBet(request: PlaceBetRequest): Promise<{ bet: Bet; balance: Cents }>;
  cashOut(betId: string): Promise<{ bet: Bet; balance: Cents }>;
  /** Asks for a fresh snapshot, used when events arrive that cannot follow the current state. */
  resync(): Promise<void>;
  resetDemoBalance(): Promise<void>;
  /** Local-demo test hook. Undefined in server mode, where outcomes cannot be influenced. */
  queueCrashPoints?(points: number[]): void;
  queuedCrashPoints?(): number[];
}
