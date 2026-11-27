export interface CrashSource {
  next(): number;
  /** Queues exact crash points to be used before falling back to the seeded sequence. */
  enqueue(points: number[]): void;
  queued(): number[];
}

/** Small seeded PRNG. Reproducible for testing, and explicitly not secure. */
export function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** P(crash >= x) = (1 - edge) / x, floored to 2dp and clamped. */
export function crashPointFromUniform(uniform: number, houseEdge: number, max: number): number {
  const raw = Math.floor((100 * (1 - houseEdge)) / (1 - uniform)) / 100;
  return Math.min(max, Math.max(1, raw));
}

/**
 * LOCAL DEMO ONLY. The browser choosing its own crash point is fine for a practice mode with
 * virtual credits and never acceptable for anything else. Server mode does not use this file.
 */
export function createCrashSource(opts: {
  seed: number;
  script?: number[];
  houseEdge: number;
  maxCrashPoint: number;
}): CrashSource {
  const random = mulberry32(opts.seed);
  const queue = [...(opts.script ?? [])];
  return {
    next: () => queue.shift() ?? crashPointFromUniform(random(), opts.houseEdge, opts.maxCrashPoint),
    enqueue: (points) => queue.push(...points),
    queued: () => [...queue],
  };
}

/** Reads ?seed=42 and ?crash=1.5,2,10 so a specific outcome can be linked to and reproduced. */
export function readDemoParams(search: string): { seed: number; script: number[] } {
  const params = new URLSearchParams(search);
  const parsedSeed = Number(params.get('seed'));
  const seed = params.has('seed') && Number.isFinite(parsedSeed) ? parsedSeed : Date.now();
  return { seed, script: parseCrashList(params.get('crash') ?? '') };
}

export function parseCrashList(text: string): number[] {
  return text
    .split(',')
    .filter((part) => part.trim() !== '')
    .map((part) => Number(part.trim()))
    .filter((value) => Number.isFinite(value) && value >= 1)
    .map((value) => Math.floor(value * 100) / 100);
}
