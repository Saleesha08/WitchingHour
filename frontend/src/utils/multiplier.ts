/** m(t) = e^(k*t), with k per second. Time based, so frame rate never affects the curve. */
export function multiplierAt(elapsedMs: number, growthRate: number): number {
  return Math.exp((growthRate * Math.max(0, elapsedMs)) / 1000);
}

export function timeToReachMs(multiplier: number, growthRate: number): number {
  return (Math.log(Math.max(1, multiplier)) / growthRate) * 1000;
}

export function floorMultiplier(value: number): number {
  return Math.floor(value * 100 + 1e-9) / 100;
}

export function formatMultiplier(value: number): string {
  return `${value.toFixed(2)}x`;
}

export type MultiplierTier = 'low' | 'medium' | 'high';

export function multiplierTier(value: number): MultiplierTier {
  if (value < 2) return 'low';
  if (value < 10) return 'medium';
  return 'high';
}
