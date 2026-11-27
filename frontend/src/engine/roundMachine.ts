import type { RoundPhase } from '../types/game';

const TRANSITIONS: Record<RoundPhase, readonly RoundPhase[]> = {
  WAITING: ['COUNTDOWN'],
  COUNTDOWN: ['RUNNING'],
  RUNNING: ['CRASHED'],
  CRASHED: ['SETTLED'],
  SETTLED: ['WAITING'],
};

export function canTransition(from: RoundPhase, to: RoundPhase): boolean {
  return TRANSITIONS[from].includes(to);
}

export function assertTransition(from: RoundPhase, to: RoundPhase): void {
  if (!canTransition(from, to)) {
    throw new Error(`Invalid round transition ${from} -> ${to}`);
  }
}
