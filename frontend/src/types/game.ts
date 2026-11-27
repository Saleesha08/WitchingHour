export type RoundPhase = 'WAITING' | 'COUNTDOWN' | 'RUNNING' | 'CRASHED' | 'SETTLED';
export type BetStatus = 'ACCEPTED' | 'CASHED_OUT' | 'LOST';
/** local: rounds run in the browser. server: the Witching Hour backend. engine: the Game Engine API. */
export type GameMode = 'local' | 'server' | 'engine';
export type ConnectionState = 'connecting' | 'online' | 'reconnecting' | 'offline';

/** Whole hundredths of a credit. All client-side money uses this, never fractional floats. */
export type Cents = number;

export interface Bet {
  betId: string;
  roundId: number;
  /** Which of the player's bet panels it came from: 0 or 1. A player has at most one bet per slot each round. */
  slot: number;
  playerTag: string;
  isSample: boolean;
  stake: Cents;
  autoCashOut: number | null;
  cashOutMultiplier: number | null;
  payout: Cents | null;
  status: BetStatus;
  settled: boolean;
  placedAt: number;
}

export interface RoundResult {
  roundId: number;
  crashPoint: number;
  crashedAt: number;
}

/** What a round's crash point is drawn from. The hash is published before betting opens. */
export interface RoundProof {
  roundId: number;
  serverSeedHash: string;
  clientSeed: string | null;
  nonce: number;
}

/** A finished round with its server seed revealed, so anyone can check it. */
export interface RevealedRound extends RoundProof {
  serverSeed: string;
  crashPoint: number;
}

/** Provable fairness, from the Game Engine API only. */
export interface Fairness {
  current: RoundProof | null;
  lastRevealed: RevealedRound | null;
}

export interface GameLimits {
  minBet: Cents;
  maxBet: Cents;
  minAutoCashOut: number;
  maxAutoCashOut: number;
}

export interface PlayerInfo {
  playerTag: string;
  balance: Cents;
  /** The wallet's currency, e.g. ZAR. Absent when the balance is virtual demo credits. */
  currency?: string;
  /** A Game Engine API demo player: the balance is in a currency but has no real value. */
  demo?: boolean;
}

export interface GameSnapshot {
  roundId: number;
  phase: RoundPhase;
  phaseRemainingMs: number;
  bettingOpen: boolean;
  elapsedMs: number;
  multiplier: number;
  growthRate: number;
  crashPoint: number | null;
  bets: Bet[];
  history: RoundResult[];
  myBets: Bet[];
  topPayouts: Bet[];
  limits: GameLimits;
  player: PlayerInfo | null;
  /** How many bets a player may have in one round, one per bet panel. */
  betSlots: number;
}

/** Names match the SignalR hub contract. RoundSettled and BalanceUpdated extend the proposed list. */
export type GameEvent =
  | { type: 'RoundStarting'; roundId: number; remainingMs: number }
  | { type: 'BettingOpened'; roundId: number; remainingMs: number }
  | { type: 'BettingClosed'; roundId: number }
  | { type: 'RoundStarted'; roundId: number; growthRate: number; elapsedMs: number }
  | { type: 'MultiplierUpdated'; roundId: number; elapsedMs: number; multiplier: number }
  | { type: 'RoundCrashed'; roundId: number; crashPoint: number; elapsedMs: number; crashedAt: number }
  | { type: 'BetAccepted'; bet: Bet }
  | { type: 'CashOutAccepted'; bet: Bet }
  | { type: 'BetSettled'; bet: Bet }
  | { type: 'RoundSettled'; roundId: number; remainingMs: number }
  | { type: 'BalanceUpdated'; balance: Cents };

export type GameErrorCode =
  | 'BETTING_CLOSED'
  | 'INVALID_AMOUNT'
  | 'INVALID_AUTO_CASH_OUT'
  | 'INSUFFICIENT_BALANCE'
  | 'DUPLICATE_BET'
  | 'ROUND_MISMATCH'
  | 'BET_NOT_FOUND'
  | 'ROUND_CRASHED'
  | 'ROUND_NOT_RUNNING'
  | 'NETWORK'
  | 'UNAUTHORIZED'
  | 'UNKNOWN';

export class GameError extends Error {
  readonly code: GameErrorCode;

  constructor(code: GameErrorCode, message: string) {
    super(message);
    this.name = 'GameError';
    this.code = code;
  }
}

export interface PlaceBetRequest {
  roundId: number;
  slot: number;
  amount: Cents;
  autoCashOut: number | null;
  clientRequestId: string;
}
