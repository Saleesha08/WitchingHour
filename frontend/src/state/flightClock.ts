import { multiplierAt } from '../utils/multiplier';

const SNAP_THRESHOLD_MS = 500;
const SLEW_FACTOR = 0.2;

/**
 * Interpolates the multiplier between server updates. It lives outside React on purpose: the scene
 * reads it every animation frame, and putting that in component state would re-render at 60Hz.
 */
class FlightClock {
  private startLocal = 0;
  private growthRate = 0.12;
  private running = false;
  private frozen: { multiplier: number; elapsedMs: number } | null = null;
  private lastShown = 1;

  start(elapsedMs: number, growthRate: number, now = performance.now()): void {
    this.startLocal = now - elapsedMs;
    this.growthRate = growthRate;
    this.running = true;
    this.frozen = null;
    this.lastShown = 1;
  }

  /** Eases towards the authoritative time, so a late packet never makes the number jump. */
  sync(elapsedMs: number, now = performance.now()): void {
    if (!this.running) return;
    const target = now - elapsedMs;
    const drift = target - this.startLocal;
    this.startLocal = Math.abs(drift) > SNAP_THRESHOLD_MS ? target : this.startLocal + drift * SLEW_FACTOR;
  }

  freeze(multiplier: number, elapsedMs: number): void {
    this.running = false;
    this.frozen = { multiplier, elapsedMs };
  }

  reset(): void {
    this.running = false;
    this.frozen = null;
    this.lastShown = 1;
  }

  isRunning(): boolean {
    return this.running;
  }

  elapsedMs(now = performance.now()): number {
    if (this.frozen) return this.frozen.elapsedMs;
    return this.running ? Math.max(0, now - this.startLocal) : 0;
  }

  multiplier(now = performance.now()): number {
    if (this.frozen) return this.frozen.multiplier;
    if (!this.running) return 1;
    // Slewing backwards must not make the display tick down.
    this.lastShown = Math.max(this.lastShown, multiplierAt(now - this.startLocal, this.growthRate));
    return this.lastShown;
  }
}

export const flightClock = new FlightClock();
