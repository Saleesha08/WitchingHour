import { useRef } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { BET_STEP_CENTS, QUICK_BETS } from '../../config/gameConfig';
import { useFrameLoop } from '../../hooks/useFrameLoop';
import { flightClock } from '../../state/flightClock';
import { selectMyBet } from '../../state/gameReducer';
import { useGameStore } from '../../state/gameStore';
import { useSettingsStore } from '../../state/settingsStore';
import type { Bet, RoundPhase } from '../../types/game';
import { centsToInput, formatCredits, payoutFor } from '../../utils/money';
import { floorMultiplier, formatMultiplier } from '../../utils/multiplier';
import { deriveBetButton, liveCashOutLabel, validateBetForm } from './betLogic';

/** One bet panel per bet the server lets a player have in a round. */
export function BetPanels() {
  const betSlots = useGameStore((state) => state.betSlots);
  return (
    <div className="bet-panels" data-count={betSlots}>
      {Array.from({ length: betSlots }, (_, slot) => (
        <BetPanel key={slot} slot={slot} count={betSlots} />
      ))}
    </div>
  );
}

function BetPanel({ slot, count }: { slot: number; count: number }) {
  const phase = useGameStore((state) => state.phase);
  const bettingOpen = useGameStore((state) => state.bettingOpen);
  const hasPlayer = useGameStore((state) => state.player !== null);
  const balance = useGameStore((state) => state.player?.balance ?? 0);
  const unit = useGameStore((state) => state.player?.currency ?? 'credits');
  const limits = useGameStore((state) => state.limits);
  const connection = useGameStore((state) => state.connection);
  const submittingBet = useGameStore((state) => state.placingSlots.includes(slot));
  const cashingOut = useGameStore((state) => state.cashingSlots.includes(slot));
  // An error from outside the panels (e.g. a demo top-up) shows in the first one.
  const actionError = useGameStore((state) => {
    const error = state.actionError;
    return error && (error.slot === slot || (error.slot === null && slot === 0)) ? error.message : null;
  });
  const placeBet = useGameStore((state) => state.placeBet);
  const cashOut = useGameStore((state) => state.cashOut);
  const myBet = useGameStore((state) => selectMyBet(state, slot));
  const { amountText, autoEnabled, autoText } = useSettingsStore((state) => state.betForms[slot]);
  const updateBetForm = useSettingsStore((state) => state.updateBetForm);
  const update = (partial: Parameters<typeof updateBetForm>[1]) => updateBetForm(slot, partial);

  const form = validateBetForm({ amountText, autoEnabled, autoText }, balance, limits);
  const online = connection === 'online';
  const button = deriveBetButton({
    phase,
    bettingOpen,
    myBet,
    submittingBet,
    cashingOut,
    canBet: form.error === null,
    online,
  });
  const inputsLocked = Boolean(myBet) || submittingBet;
  const name = count > 1 ? `Bet ${slot + 1}` : 'Bet';

  const labelRef = useRef<HTMLSpanElement>(null);
  const payoutRef = useRef<HTMLSpanElement>(null);
  const liveBet = phase === 'RUNNING' && myBet?.status === 'ACCEPTED' ? myBet : undefined;

  // The two numbers that change every frame are written directly, leaving React out of it.
  useFrameLoop(Boolean(liveBet), () => {
    if (!liveBet) return;
    const multiplier = floorMultiplier(flightClock.multiplier());
    if (labelRef.current && button.live) labelRef.current.textContent = liveCashOutLabel(liveBet.stake, multiplier);
    if (payoutRef.current) payoutRef.current.textContent = formatCredits(payoutFor(liveBet.stake, multiplier));
  });

  const onPrimary = () => {
    if (button.action === 'placeBet' && form.amount !== null) void placeBet(slot, form.amount, form.autoCashOut);
    if (button.action === 'cashOut') void cashOut(slot);
  };

  const setAmount = (cents: number) => update({ amountText: centsToInput(Math.max(0, cents)) });
  const stepAmount = (direction: 1 | -1) => setAmount((form.amount ?? 0) + direction * BET_STEP_CENTS);

  const showFormError = hasPlayer && !myBet && form.error !== null && amountText.trim() !== '';
  const status = actionError ?? (showFormError ? form.error : statusText(phase, bettingOpen, myBet, unit, count > 1));

  return (
    <section className="bet-panel panel" aria-label={count > 1 ? name : 'Betting controls'} data-slot={slot} data-tone={button.tone}>
      <div className="bet-panel__field bet-panel__amount">
        <label htmlFor={`bet-amount-${slot}`} className="field-label">
          {count > 1 ? name : 'Bet amount'}
        </label>
        <div className="stepper">
          <button type="button" className="stepper__button" onClick={() => stepAmount(-1)} disabled={inputsLocked} aria-label={`Decrease ${name.toLowerCase()}`}>
            −
          </button>
          <input
            id={`bet-amount-${slot}`}
            // Screen readers still hear what the field is for, now the label is just "Bet 1".
            aria-label={`${name} amount`}
            data-testid="bet-amount"
            className="stepper__input"
            inputMode="decimal"
            autoComplete="off"
            value={amountText}
            disabled={inputsLocked}
            aria-invalid={showFormError}
            onChange={(event) => update({ amountText: event.target.value })}
          />
          <button type="button" className="stepper__button" onClick={() => stepAmount(1)} disabled={inputsLocked} aria-label={`Increase ${name.toLowerCase()}`}>
            +
          </button>
        </div>
        <div className="quick-bets">
          {QUICK_BETS.map((value) => (
            <button
              key={value}
              type="button"
              className="quick-bet"
              disabled={inputsLocked}
              aria-pressed={form.amount === value * 100}
              onClick={() => setAmount(value * 100)}
            >
              {value}
            </button>
          ))}
        </div>
      </div>

      <div className="bet-panel__field bet-panel__auto">
        <div className="field-label">
          <label htmlFor={`auto-toggle-${slot}`}>Auto cash-out</label>
          <input
            id={`auto-toggle-${slot}`}
            data-testid="auto-toggle"
            type="checkbox"
            className="switch"
            checked={autoEnabled}
            disabled={inputsLocked}
            onChange={(event) => update({ autoEnabled: event.target.checked })}
          />
        </div>
        <div className="auto-input" data-disabled={!autoEnabled || inputsLocked}>
          <input
            data-testid="auto-value"
            className="stepper__input"
            inputMode="decimal"
            autoComplete="off"
            aria-label={`${name} auto cash-out multiplier`}
            value={autoText}
            disabled={!autoEnabled || inputsLocked}
            onChange={(event) => update({ autoText: event.target.value })}
          />
          <span className="auto-input__suffix">x</span>
        </div>
        <div className="payout-line">
          <span>{count > 1 ? 'Payout' : 'Potential payout'}</span>
          <PotentialPayout refObject={payoutRef} myBet={myBet} amount={form.amount} autoCashOut={form.autoCashOut} phase={phase} />
        </div>
      </div>

      <button
        type="button"
        className="primary-button bet-panel__button"
        data-testid="primary-button"
        data-tone={button.tone}
        disabled={button.disabled}
        aria-busy={button.loading}
        onClick={onPrimary}
      >
        {button.loading && <span className="spinner" aria-hidden="true" />}
        <span ref={labelRef} key={button.label} data-testid="primary-label">
          {button.label}
        </span>
      </button>

      <div className="bet-status bet-panel__status" aria-live="polite">
        <AnimatePresence mode="wait">
          <motion.p
            key={status}
            className={actionError || showFormError ? 'bet-status__error' : undefined}
            data-testid="bet-status"
            initial={{ opacity: 0, y: 4 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.15 }}
          >
            {status}
          </motion.p>
        </AnimatePresence>
      </div>
    </section>
  );
}

function PotentialPayout({
  refObject,
  myBet,
  amount,
  autoCashOut,
  phase,
}: {
  refObject: React.RefObject<HTMLSpanElement | null>;
  myBet: Bet | undefined;
  amount: number | null;
  autoCashOut: number | null;
  phase: RoundPhase;
}) {
  let text = '—';
  if (myBet?.status === 'CASHED_OUT') text = formatCredits(myBet.payout ?? 0);
  else if (myBet?.status === 'LOST') text = '0.00';
  else if (myBet && phase === 'RUNNING') text = formatCredits(myBet.stake);
  else if (myBet?.autoCashOut) text = formatCredits(payoutFor(myBet.stake, myBet.autoCashOut));
  else if (!myBet && amount && autoCashOut) text = formatCredits(payoutFor(amount, autoCashOut));
  return (
    <span ref={refObject} key={myBet?.status ?? 'none'} className="payout-line__value" data-testid="potential-payout">
      {text}
    </span>
  );
}

/** brief: two panels side by side, where the round's general news would only repeat itself in both. */
function statusText(phase: RoundPhase, bettingOpen: boolean, bet: Bet | undefined, unit: string, brief: boolean): string {
  if (bet) {
    const auto = bet.autoCashOut ? ` Auto cash-out at ${formatMultiplier(bet.autoCashOut)}.` : '';
    switch (bet.status) {
      case 'CASHED_OUT':
        return `Cashed out at ${formatMultiplier(bet.cashOutMultiplier ?? 1)}: +${formatCredits(bet.payout ?? 0)} ${unit}.`;
      case 'LOST':
        return `The witch crashed. You lost ${formatCredits(bet.stake)} ${unit}.`;
      case 'ACCEPTED':
        if (phase === 'RUNNING') return `In play: ${formatCredits(bet.stake)} ${unit}.${auto}`;
        if (phase === 'CRASHED' || phase === 'SETTLED') return `The witch crashed. You lost ${formatCredits(bet.stake)} ${unit}.`;
        return `Bet accepted: ${formatCredits(bet.stake)} ${unit}.${auto}`;
    }
  }
  if (phase === 'COUNTDOWN' && bettingOpen) {
    return brief ? 'Betting is open.' : 'Betting is open. Stake is deducted when your bet is accepted.';
  }
  if (phase === 'RUNNING') return brief ? 'Round in progress.' : 'Round in progress. Betting reopens next round.';
  if (phase === 'CRASHED' || phase === 'SETTLED') return 'No bet this round.';
  return 'Betting opens shortly.';
}
