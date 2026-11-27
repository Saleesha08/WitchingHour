import type { Bet, Cents, GameLimits, RoundPhase } from '../../types/game';
import { formatCredits, parseCredits, payoutFor } from '../../utils/money';

export interface BetFormInput {
  amountText: string;
  autoEnabled: boolean;
  autoText: string;
}

export interface BetFormResult {
  amount: Cents | null;
  autoCashOut: number | null;
  error: string | null;
}

export function validateBetForm(input: BetFormInput, balance: Cents, limits: GameLimits): BetFormResult {
  const amount = parseCredits(input.amountText);
  let autoCashOut: number | null = null;

  if (input.autoEnabled) {
    const hundredths = parseCredits(input.autoText);
    autoCashOut = hundredths === null ? null : hundredths / 100;
    if (autoCashOut === null || autoCashOut < limits.minAutoCashOut || autoCashOut > limits.maxAutoCashOut) {
      return {
        amount,
        autoCashOut: null,
        error: `Auto cash-out must be between ${limits.minAutoCashOut.toFixed(2)}x and ${limits.maxAutoCashOut.toFixed(2)}x.`,
      };
    }
  }

  if (amount === null) return { amount: null, autoCashOut, error: 'Enter a valid amount, with at most 2 decimals.' };
  if (amount <= 0) return { amount, autoCashOut, error: 'Bet amount must be greater than zero.' };
  if (amount < limits.minBet) return { amount, autoCashOut, error: `The minimum bet is ${formatCredits(limits.minBet)}.` };
  if (amount > limits.maxBet) return { amount, autoCashOut, error: `The maximum bet is ${formatCredits(limits.maxBet)}.` };
  if (amount > balance) return { amount, autoCashOut, error: 'Not enough balance for that bet.' };
  return { amount, autoCashOut, error: null };
}

export type BetButtonAction = 'none' | 'placeBet' | 'cashOut';
export type BetButtonTone = 'idle' | 'bet' | 'accepted' | 'cashout' | 'won' | 'lost';

export interface BetButtonState {
  label: string;
  action: BetButtonAction;
  tone: BetButtonTone;
  disabled: boolean;
  loading: boolean;
  /** The label shows a live payout, updated every frame without re-rendering React. */
  live: boolean;
}

interface BetButtonInput {
  phase: RoundPhase;
  bettingOpen: boolean;
  myBet: Bet | undefined;
  submittingBet: boolean;
  cashingOut: boolean;
  canBet: boolean;
  online: boolean;
}

const state = (
  label: string,
  tone: BetButtonTone,
  overrides: Partial<BetButtonState> = {},
): BetButtonState => ({ label, tone, action: 'none', disabled: true, loading: false, live: false, ...overrides });

/** Pure, so every label in the brief can be tested without rendering anything. */
export function deriveBetButton(input: BetButtonInput): BetButtonState {
  const { phase, bettingOpen, myBet, submittingBet, cashingOut, canBet, online } = input;

  if (myBet?.status === 'CASHED_OUT') return state(`CASHED OUT — ${formatCredits(myBet.payout ?? 0)}`, 'won');
  if (myBet?.status === 'LOST') return state('BET LOST', 'lost');

  switch (phase) {
    case 'WAITING':
      return state('WAITING FOR NEXT ROUND', 'idle');
    case 'COUNTDOWN':
      if (myBet) return state('BET PLACED', 'accepted');
      if (submittingBet) return state('PLACING BET…', 'bet', { loading: true });
      if (!bettingOpen) return state('WAITING FOR NEXT ROUND', 'idle');
      return state('PLACE BET', 'bet', { action: 'placeBet', disabled: !canBet || !online });
    case 'RUNNING':
      if (!myBet) return state('WAITING FOR NEXT ROUND', 'idle');
      if (cashingOut) return state('CASHING OUT…', 'cashout', { loading: true });
      return state(`CASH OUT — ${formatCredits(myBet.stake)}`, 'cashout', {
        action: 'cashOut',
        disabled: !online,
        live: true,
      });
    case 'CRASHED':
    case 'SETTLED':
      return state(myBet ? 'BET LOST' : 'ROUND FINISHED', myBet ? 'lost' : 'idle');
  }
}

export function liveCashOutLabel(stake: Cents, multiplier: number): string {
  return `CASH OUT — ${formatCredits(payoutFor(stake, multiplier))}`;
}
