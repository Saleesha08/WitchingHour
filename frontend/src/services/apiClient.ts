import { API_BASE_URL } from '../config/gameConfig';
import { GameError } from '../types/game';
import type { BetStatus, GameErrorCode, RoundPhase } from '../types/game';

export interface WireBet {
  betId: string;
  roundId: number;
  playerTag: string;
  stake: number;
  autoCashOut: number | null;
  cashOutMultiplier: number | null;
  payout: number | null;
  status: BetStatus;
  settled: boolean;
  placedAt: string;
}

export interface WireRound {
  roundId: number;
  crashPoint: number;
  crashedAt: string;
}

export interface WireState {
  roundId: number;
  phase: RoundPhase;
  phaseRemainingMs: number;
  bettingOpen: boolean;
  elapsedMs: number;
  multiplier: number;
  growthRate: number;
  crashPoint: number | null;
  serverTime: string;
  bets: WireBet[];
  limits: { minBet: number; maxBet: number; minAutoCashOut: number; maxAutoCashOut: number };
  player: { playerTag: string; balance: number } | null;
}

export interface WireSession {
  sessionToken: string;
  playerTag: string;
  balance: number;
}

export interface WireBetResult {
  bet: WireBet;
  balance: number;
}

async function request<T>(path: string, token: string | null, init?: RequestInit): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`${API_BASE_URL}${path}`, {
      ...init,
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...init?.headers,
      },
    });
  } catch {
    throw new GameError('NETWORK', 'Could not reach the game server.');
  }
  if (!response.ok) throw await toGameError(response);
  return (await response.json()) as T;
}

async function toGameError(response: Response): Promise<GameError> {
  if (response.status === 401) return new GameError('UNAUTHORIZED', 'Your demo session has expired.');
  if (response.status === 429) return new GameError('UNKNOWN', 'Too many requests. Please slow down.');
  try {
    const problem = (await response.json()) as {
      code?: GameErrorCode;
      detail?: string;
      title?: string;
      errors?: Record<string, string[]>;
    };
    const firstFieldError = problem.errors && Object.values(problem.errors)[0]?.[0];
    return new GameError(problem.code ?? 'UNKNOWN', firstFieldError ?? problem.detail ?? problem.title ?? 'The request failed.');
  } catch {
    return new GameError('UNKNOWN', `The server returned an error (${response.status}).`);
  }
}

export const gameApi = {
  createDemoSession: () => request<WireSession>('/api/game/demo-session', null, { method: 'POST' }),
  getState: (token: string | null) => request<WireState>('/api/game/state', token),
  getHistory: (limit: number) => request<WireRound[]>(`/api/game/history?limit=${limit}`, null),
  getMyBets: (token: string) => request<WireBet[]>('/api/game/bets/mine', token),
  getTopPayouts: () => request<WireBet[]>('/api/game/bets/top', null),
  placeBet: (
    token: string,
    body: { roundId: number; amount: number; autoCashOut: number | null; clientRequestId: string },
  ) => request<WireBetResult>('/api/game/bets', token, { method: 'POST', body: JSON.stringify(body) }),
  cashOut: (token: string, betId: string) =>
    request<WireBetResult>(`/api/game/bets/${betId}/cashout`, token, { method: 'POST' }),
};
