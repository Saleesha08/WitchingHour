// Fits the whole game on screens too small for the desktop layout, with no scrolling and no rearranging: a lobby's
// iframe, a short laptop window, a phone on its side, a portrait tablet. The app is laid out at a bigger size (at
// least MIN_WIDTH × MIN_HEIGHT, where the three-column desktop layout fits) and scaled down to the screen, the way
// most casino games do. Phones held upright (up to 760px wide) keep the mobile layout, which scrolls.
// The CSS side is in index.css (.app and html[data-fit='scaled']).

const MIN_WIDTH = 1200;
const MIN_HEIGHT = 660;
const PHONE_WIDTH = 760;

let scale = 1;
let layoutWidth = typeof window === 'undefined' ? MIN_WIDTH : window.innerWidth;
const listeners = new Set<() => void>();

/** How much to scale the app down for a screen of this size: 1 means it fits as it is. */
export function fitScale(width: number, height: number): number {
  const phoneUpright = width <= PHONE_WIDTH && height > width;
  if (phoneUpright) return 1;
  return Math.min(1, width / MIN_WIDTH, height / MIN_HEIGHT);
}

/** The app's current scale (1 when it isn't scaled), for drawing at the screen's real resolution. */
export const appScale = (): number => scale;

/** The width the app is laid out at: the window's, or bigger when it is scaled down. */
export const appLayoutWidth = (): number => layoutWidth;

/** Calls back whenever the scale or layout width changes (for useSyncExternalStore). */
export function subscribeToFit(onChange: () => void): () => void {
  listeners.add(onChange);
  return () => listeners.delete(onChange);
}

export function fitToScreen(root: HTMLElement = document.documentElement): () => void {
  const apply = () => {
    const width = window.innerWidth;
    const height = window.innerHeight;
    scale = fitScale(width, height);
    layoutWidth = width / scale;
    if (scale < 1) {
      root.dataset.fit = 'scaled';
      root.style.setProperty('--app-scale', String(scale));
      root.style.setProperty('--app-w', `${width / scale}px`);
      root.style.setProperty('--app-h', `${height / scale}px`);
    } else {
      delete root.dataset.fit;
      for (const name of ['--app-scale', '--app-w', '--app-h']) root.style.removeProperty(name);
    }
    listeners.forEach((listener) => listener());
  };
  apply();
  window.addEventListener('resize', apply);
  return () => window.removeEventListener('resize', apply);
}
