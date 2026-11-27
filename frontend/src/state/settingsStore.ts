import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { MAX_BET_SLOTS } from '../config/gameConfig';

export type AnimationQuality = 'low' | 'medium' | 'high';

/** What the player has typed into one bet panel. */
export interface BetForm {
  amountText: string;
  autoEnabled: boolean;
  autoText: string;
}

export interface SettingsState {
  muted: boolean;
  masterVolume: number;
  sfxEnabled: boolean;
  musicEnabled: boolean;
  quality: AnimationQuality;
  reducedMotion: boolean;
  /** One per bet panel. */
  betForms: BetForm[];
  update: (partial: Partial<Omit<SettingsState, 'update' | 'updateBetForm'>>) => void;
  updateBetForm: (slot: number, partial: Partial<BetForm>) => void;
}

const DEFAULT_BET_FORM: BetForm = { amountText: '10', autoEnabled: false, autoText: '2.00' };

const prefersReducedMotion =
  typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

/** Sound starts muted: nothing plays until the player has explicitly asked for it. */
export const useSettingsStore = create<SettingsState>()(
  persist(
    (set) => ({
      muted: true,
      masterVolume: 0.6,
      sfxEnabled: true,
      musicEnabled: true,
      quality: 'high',
      reducedMotion: prefersReducedMotion,
      betForms: Array.from({ length: MAX_BET_SLOTS }, () => ({ ...DEFAULT_BET_FORM })),
      update: (partial) => set(partial),
      updateBetForm: (slot, partial) =>
        set((state) => ({ betForms: state.betForms.map((form, index) => (index === slot ? { ...form, ...partial } : form)) })),
    }),
    {
      name: 'wh.settings.v1',
      version: 1,
      // Version 0 had a single bet form; it becomes the first panel's.
      migrate: (persisted, version) => {
        const state = (persisted ?? {}) as Record<string, unknown>;
        if (version < 1) {
          const first: BetForm = {
            amountText: typeof state.amountText === 'string' ? state.amountText : DEFAULT_BET_FORM.amountText,
            autoEnabled: typeof state.autoEnabled === 'boolean' ? state.autoEnabled : DEFAULT_BET_FORM.autoEnabled,
            autoText: typeof state.autoText === 'string' ? state.autoText : DEFAULT_BET_FORM.autoText,
          };
          delete state.amountText;
          delete state.autoEnabled;
          delete state.autoText;
          state.betForms = [first, ...Array.from({ length: MAX_BET_SLOTS - 1 }, () => ({ ...DEFAULT_BET_FORM }))];
        }
        return state as unknown as SettingsState;
      },
      // Keep a panel's defaults if the saved list is shorter than the panels shown.
      merge: (persisted, current) => {
        const saved = (persisted ?? {}) as Partial<SettingsState>;
        const forms = current.betForms.map((form, index) => ({ ...form, ...saved.betForms?.[index] }));
        return { ...current, ...saved, betForms: forms };
      },
    },
  ),
);
