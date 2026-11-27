import type { GameLimits, GameMode } from '../types/game';

const MODES: readonly GameMode[] = ['local', 'server', 'engine'];
export const GAME_MODE: GameMode = MODES.find((mode) => mode === import.meta.env.VITE_GAME_MODE) ?? 'local';
export const API_BASE_URL: string = import.meta.env.VITE_API_BASE_URL ?? '';

/** This game's GameId in the Game Engine API catalogue. It must match the token's `game` claim. */
export const ENGINE_GAME_ID = 'witching-hour';

export const QUICK_BETS = [5, 10, 25, 50, 100] as const;
export const BET_STEP_CENTS = 100;
/** Bet panels the game can show. The server may allow fewer (the Game Engine API sends its limit as `slots`). */
export const MAX_BET_SLOTS = 2;

/** The server's bet limit as a number of bet panels: at least 1, at most MAX_BET_SLOTS. */
export function clampBetSlots(slots: number | null | undefined): number {
  return Math.min(MAX_BET_SLOTS, Math.max(1, Math.floor(slots ?? 1)));
}

export interface LocalEngineOptions {
  waitingMs: number;
  countdownMs: number;
  crashHoldMs: number;
  settledMs: number;
  growthRate: number;
  multiplierBroadcastMs: number;
  houseEdge: number;
  maxCrashPoint: number;
  startingBalance: number;
  limits: GameLimits;
  betSlots: number;
}

export const LOCAL_ENGINE_DEFAULTS: LocalEngineOptions = {
  waitingMs: 2000,
  countdownMs: 8000,
  crashHoldMs: 1500,
  settledMs: 3000,
  growthRate: 0.12,
  multiplierBroadcastMs: 200,
  houseEdge: 0.03,
  maxCrashPoint: 1000,
  startingBalance: 100_000,
  limits: { minBet: 100, maxBet: 100_000, minAutoCashOut: 1.01, maxAutoCashOut: 1000 },
  betSlots: MAX_BET_SLOTS,
};
