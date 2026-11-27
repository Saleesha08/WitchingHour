// Browser storage that never throws. In a lobby's iframe on another site, a browser that blocks third-party
// cookies (Safari and Firefox by default, Chrome when the player chooses it) also refuses localStorage and
// sessionStorage: even reading them throws, which would stop the game connecting. Then the game keeps the
// session token in memory, for this visit only.

export type KeyValueStore = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

function openStore(kind: 'localStorage' | 'sessionStorage'): KeyValueStore {
  try {
    const storage = window[kind];
    const probe = '__witching-hour-probe__';
    storage.setItem(probe, probe);
    storage.removeItem(probe);
    return storage;
  } catch {
    const memory = new Map<string, string>();
    return {
      getItem: (key) => memory.get(key) ?? null,
      setItem: (key, value) => void memory.set(key, String(value)),
      removeItem: (key) => void memory.delete(key),
    };
  }
}

/** localStorage, or memory when the browser refuses it. */
export const localStore = openStore('localStorage');
/** sessionStorage, or memory when the browser refuses it. */
export const sessionStore = openStore('sessionStorage');
