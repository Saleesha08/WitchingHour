import type { Cents } from '../types/game';

/** One-shot moments for the scene and the sound engine: things that happen, not things that are. */
export type FxEvent =
  | { type: 'bettingOpened' }
  | { type: 'countdownTick'; seconds: number }
  | { type: 'betAccepted' }
  | { type: 'roundStarted' }
  | { type: 'milestone'; multiplier: number }
  | { type: 'cashOut'; multiplier: number; payout: Cents }
  | { type: 'crash'; multiplier: number };

type Listener = (event: FxEvent) => void;

const listeners = new Set<Listener>();

export const fxBus = {
  emit(event: FxEvent): void {
    listeners.forEach((listener) => listener(event));
  },
  subscribe(listener: Listener): () => void {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },
};
