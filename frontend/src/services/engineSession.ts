import { API_BASE_URL, ENGINE_GAME_ID } from '../config/gameConfig';
import { GameError } from '../types/game';
import { sessionStore } from './safeStorage';

const STORAGE_KEY = 'wh.engineToken.v1';
const LOBBY_KEY = 'wh.engineTokenFromLobby.v1';
/** A token this close to expiry is replaced rather than used. */
const EXPIRY_MARGIN_MS = 60_000;

function expiresAt(token: string): number {
  try {
    const payload = JSON.parse(atob(token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/'))) as { exp?: number };
    return (payload.exp ?? 0) * 1000;
  } catch {
    return 0;
  }
}

function usable(token: string | null): token is string {
  return Boolean(token) && expiresAt(token!) - EXPIRY_MARGIN_MS > Date.now();
}

/**
 * The lobby launches the game as `<url>?token=<jwt>`. The token is kept for this tab only and taken
 * out of the address bar, so it isn't left in bookmarks, screenshots or shared links.
 */
function readLobbyToken(): string | null {
  const url = new URL(window.location.href);
  const token = url.searchParams.get('token');
  if (!token) return null;
  url.searchParams.delete('token');
  window.history.replaceState(window.history.state, '', url);
  sessionStore.setItem(STORAGE_KEY, token);
  // Only the lobby can renew a lobby session: it must never quietly turn into a demo player.
  sessionStore.setItem(LOBBY_KEY, '1');
  return token;
}

/** Development and Staging only: the API issues a demo player with an in-memory balance. */
async function fetchDevToken(): Promise<string> {
  let response: Response;
  try {
    response = await fetch(`${API_BASE_URL}/api/dev-token?gameId=${encodeURIComponent(ENGINE_GAME_ID)}`);
  } catch {
    throw new GameError('NETWORK', 'Could not reach the game server.');
  }
  if (!response.ok) throw new GameError('UNAUTHORIZED', 'Open Witching Hour from the casino lobby to play.');
  const { token } = (await response.json()) as { token: string };
  sessionStore.setItem(STORAGE_KEY, token);
  return token;
}

/** The player's session token. Identity, currency and game all come from it, never from the client. */
export async function getSessionToken(): Promise<string> {
  const lobby = readLobbyToken();
  if (lobby) return lobby;
  const stored = sessionStore.getItem(STORAGE_KEY);
  if (usable(stored)) return stored;
  sessionStore.removeItem(STORAGE_KEY);
  if (sessionStore.getItem(LOBBY_KEY)) throw new GameError('UNAUTHORIZED', 'Your session has expired. Reopen Witching Hour from the casino lobby.');
  return fetchDevToken();
}

/** Drops a token the server refused, so the next connect gets a new one. */
export function forgetSessionToken(): void {
  sessionStore.removeItem(STORAGE_KEY);
}
