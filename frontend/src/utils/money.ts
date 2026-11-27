import type { Cents } from '../types/game';

const MONEY_PATTERN = /^\d{1,9}(\.\d{0,2})?$/;

/** Parses user-entered credits without going through a float. Returns null when malformed. */
export function parseCredits(text: string): Cents | null {
  const trimmed = text.trim();
  if (!MONEY_PATTERN.test(trimmed)) return null;
  const [whole, fraction = ''] = trimmed.split('.');
  return Number(whole) * 100 + Number(fraction.padEnd(2, '0'));
}

/** Plain text for an input field, e.g. 1250 -> "12.50" and 1000 -> "10". */
export function centsToInput(cents: Cents): string {
  const whole = Math.trunc(cents / 100);
  const fraction = cents % 100;
  return fraction === 0 ? String(whole) : `${whole}.${String(fraction).padStart(2, '0')}`;
}

export function formatCredits(cents: Cents): string {
  const whole = Math.trunc(cents / 100).toLocaleString('en-US');
  return `${whole}.${String(Math.abs(cents % 100)).padStart(2, '0')}`;
}

/** Stake x multiplier, rounded down to a whole cent, matching the backend. */
export function payoutFor(stake: Cents, multiplier: number): Cents {
  const hundredths = Math.round(multiplier * 100);
  return Math.floor((stake * hundredths) / 100);
}

/** Wire format (decimal credits) to cents. Only the server transport should need this. */
export function creditsToCents(credits: number): Cents {
  return Math.round(credits * 100);
}

export function centsToCredits(cents: Cents): number {
  return cents / 100;
}
