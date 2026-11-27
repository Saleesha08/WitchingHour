/** She reaches the end of her path this long after take-off (about 4.2x), then holds there. */
export const ARRIVAL_MS = 12_000;
/** Above 1 she slows to a stop on arrival. Higher values start faster and brake harder. */
const ARRIVAL_EASE = 1.6;
const CURVE_EXPONENT = 1.65;

export interface Point {
  x: number;
  y: number;
}

export interface FlightBounds {
  startX: number;
  startY: number;
  endX: number;
  endY: number;
}

export function smoothstep(t: number): number {
  const clamped = Math.min(1, Math.max(0, t));
  return clamped * clamped * (3 - 2 * clamped);
}

/** She starts wherever she waits before take-off (the background picture decides that), and ends near the top right. */
export function flightBounds(width: number, height: number, start: Point): FlightBounds {
  return {
    startX: start.x,
    startY: start.y,
    endX: width * 0.84,
    endY: height * 0.28,
  };
}

export function flightProgress(elapsedMs: number): number {
  const remaining = 1 - Math.min(1, Math.max(0, elapsedMs / ARRIVAL_MS));
  return 1 - Math.pow(remaining, ARRIVAL_EASE);
}

export function pointAt(progress: number, bounds: FlightBounds): Point {
  return {
    x: bounds.startX + (bounds.endX - bounds.startX) * progress,
    y: bounds.startY + (bounds.endY - bounds.startY) * Math.pow(progress, CURVE_EXPONENT),
  };
}

/** Climb angle in radians at this point of the curve, negative meaning upwards. */
export function headingAt(progress: number, bounds: FlightBounds): number {
  const dx = bounds.endX - bounds.startX;
  const dy = (bounds.endY - bounds.startY) * CURVE_EXPONENT * Math.pow(Math.max(progress, 0.001), CURVE_EXPONENT - 1);
  return Math.atan2(dy, dx);
}
