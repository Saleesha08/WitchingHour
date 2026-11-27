import { useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { useShallow } from 'zustand/react/shallow';
import { ASSETS } from '../../config/assets';
import { useCountdown } from '../../hooks/useCountdown';
import { SceneRenderer } from '../../scene/SceneRenderer';
import { fxBus } from '../../state/fxBus';
import { selectMyBets } from '../../state/gameReducer';
import { useGameStore } from '../../state/gameStore';
import { formatCredits } from '../../utils/money';
import { formatMultiplier } from '../../utils/multiplier';

/** Safari and every iOS browser use WebKit, which can show transparent WebM as an opaque box. */
function canPlayTransparentWebm(): boolean {
  const agent = navigator.userAgent;
  return !/safari/i.test(agent) || /chrome|chromium|android|edg/i.test(agent);
}

export function GameScene() {
  const rootRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const witchVideoRef = useRef<HTMLVideoElement>(null);
  const witchJumpVideoRef = useRef<HTMLVideoElement>(null);
  const witchFallVideoRef = useRef<HTMLVideoElement>(null);
  const witchCanvasRef = useRef<HTMLCanvasElement>(null);
  const witchStillRef = useRef<HTMLImageElement>(null);
  const backgroundRef = useRef<HTMLImageElement>(null);
  const valueRef = useRef<HTMLSpanElement>(null);
  const batVideoRef = useRef<HTMLVideoElement>(null);
  const phase = useGameStore((state) => state.phase);
  const roundId = useGameStore((state) => state.roundId);
  const [useStill, setUseStill] = useState(() => !canPlayTransparentWebm());

  // The renderer holds the witch element, so it is rebuilt if the video falls back to the still.
  useEffect(() => {
    const renderer = new SceneRenderer({
      root: rootRef.current!,
      canvas: canvasRef.current!,
      witch: (witchCanvasRef.current ?? witchStillRef.current)!,
      witchVideo: witchVideoRef.current,
      witchJumpVideo: witchJumpVideoRef.current,
      witchFallVideo: witchFallVideoRef.current,
      background: backgroundRef.current!,
      multiplierValue: valueRef.current!,
      batVideo: batVideoRef.current,
    });
    return () => renderer.destroy();
  }, [useStill]);

  const witchStyle = { aspectRatio: ASSETS.witch.aspect };
  const { top: padTop, bottom: padBottom } = ASSETS.witch.jump.padding;
  const witchCanvasStyle = { aspectRatio: ASSETS.witch.aspect / (1 + padTop + padBottom) };
  const showMultiplier = phase === 'RUNNING' || phase === 'CRASHED' || phase === 'SETTLED';

  return (
    <section className="scene" ref={rootRef} data-phase={phase} aria-label="Game scene">
      <img ref={backgroundRef} className="scene__background" src={ASSETS.background.file} alt="" draggable={false} />
      <canvas ref={canvasRef} className="scene__canvas" aria-hidden="true" />
      {useStill ? (
        <img ref={witchStillRef} className="scene__witch" style={witchStyle} src={ASSETS.witch.still} alt="" draggable={false} />
      ) : (
        <>
          <canvas ref={witchCanvasRef} className="scene__witch" style={witchCanvasStyle} aria-hidden="true" />
          <video
            ref={witchVideoRef}
            className="scene__witch-source"
            src={ASSETS.witch.video}
            muted
            loop
            playsInline
            preload="auto"
            disablePictureInPicture
            aria-hidden="true"
            onError={() => setUseStill(true)}
          />
          <video
            ref={witchJumpVideoRef}
            className="scene__witch-source"
            src={ASSETS.witch.jump.video}
            muted
            playsInline
            preload="auto"
            disablePictureInPicture
            aria-hidden="true"
          />
          <video
            ref={witchFallVideoRef}
            className="scene__witch-source"
            src={ASSETS.witch.fallVideo}
            muted
            loop
            playsInline
            preload="auto"
            disablePictureInPicture
            aria-hidden="true"
          />
          <video
            ref={batVideoRef}
            className="scene__witch-source"
            src={ASSETS.bat}
            muted
            loop
            playsInline
            preload="auto"
            disablePictureInPicture
            aria-hidden="true"
          />
        </>
      )}

      <div className="scene__meta">
        <MyBetChips />
        <span className="scene__round">Round #{roundId || '—'}</span>
      </div>

      <div className="scene__center">
        <AnimatePresence mode="wait">
          {phase === 'WAITING' && <WaitingStatus key="waiting" />}
          {phase === 'COUNTDOWN' && <CountdownStatus key="countdown" />}
          {(phase === 'CRASHED' || phase === 'SETTLED') && <CrashTitle key="crashed" />}
        </AnimatePresence>
        <div className={`multiplier${showMultiplier ? '' : ' multiplier--hidden'}`} data-testid="multiplier-block">
          <span ref={valueRef} className="multiplier__value" data-testid="multiplier" data-tier="low">
            1.00x
          </span>
        </div>
        <CashOutCelebration />
      </div>
      <PhaseAnnouncer />
    </section>
  );
}

function WaitingStatus() {
  return (
    <motion.div className="status" initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }} transition={{ duration: 0.25 }}>
      <span className="status__eyebrow">Next round</span>
      <span className="status__title">Preparing the broom…</span>
    </motion.div>
  );
}

function CountdownStatus() {
  const deadline = useGameStore((state) => state.phaseDeadline);
  const { seconds, fraction } = useCountdown(deadline);
  const lastTick = useRef<number | null>(null);

  useEffect(() => {
    if (seconds <= 3 && seconds > 0 && lastTick.current !== seconds) {
      fxBus.emit({ type: 'countdownTick', seconds });
    }
    lastTick.current = seconds;
  }, [seconds]);

  return (
    <motion.div className="status" initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, scale: 0.94 }} transition={{ duration: 0.25 }}>
      <span className="status__eyebrow">Betting open</span>
      <span className="status__count" data-testid="countdown" data-urgent={seconds <= 3}>
        {seconds}
      </span>
      <span className="status__progress" aria-hidden="true">
        <span style={{ transform: `scaleX(${fraction})` }} />
      </span>
      <span className="status__hint">Take-off in {seconds}s. Place your bets.</span>
    </motion.div>
  );
}

function CrashTitle() {
  return (
    <motion.div
      className="crash-title"
      data-testid="crash-title"
      initial={{ opacity: 0, scale: 1.5, filter: 'blur(8px)' }}
      animate={{ opacity: 1, scale: 1, filter: 'blur(0px)' }}
      exit={{ opacity: 0, y: -10 }}
      transition={{ duration: 0.32, ease: 'easeOut' }}
    >
      WITCH CRASHED!
    </motion.div>
  );
}

/** Only reacts to confirmed cash-outs: the bus event comes from the engine's response. */
function CashOutCelebration() {
  const [win, setWin] = useState<{ id: number; multiplier: number; payout: number } | null>(null);

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    const unsubscribe = fxBus.subscribe((event) => {
      if (event.type !== 'cashOut') return;
      setWin({ id: Date.now(), multiplier: event.multiplier, payout: event.payout });
      clearTimeout(timer);
      timer = setTimeout(() => setWin(null), 2600);
    });
    return () => {
      unsubscribe();
      clearTimeout(timer);
    };
  }, []);

  return (
    <AnimatePresence>
      {win && (
        <motion.div
          key={win.id}
          className="cashout-toast"
          data-testid="cashout-toast"
          initial={{ opacity: 0, y: 16, scale: 0.85 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          exit={{ opacity: 0, y: -14 }}
          transition={{ type: 'spring', stiffness: 340, damping: 22 }}
        >
          <span className="cashout-toast__label">Cashed out at {formatMultiplier(win.multiplier)}</span>
          <span className="cashout-toast__amount">+{formatCredits(win.payout)}</span>
        </motion.div>
      )}
    </AnimatePresence>
  );
}

/** Keeps the player's bets in view on small screens, where the panels may be scrolled away. */
function MyBetChips() {
  const bets = useGameStore(useShallow(selectMyBets));
  if (bets.length === 0) return <span />;
  // Two chips have to share a phone's width, so they leave out the auto cash-out.
  const brief = bets.length > 1;
  return (
    <span className="scene__chips">
      {bets.map((bet) => {
        const text =
          bet.status === 'CASHED_OUT'
            ? `Won ${formatCredits(bet.payout ?? 0)}`
            : bet.status === 'LOST'
              ? `Lost ${formatCredits(bet.stake)}`
              : brief
                ? `Bet ${formatCredits(bet.stake)}`
                : `Your bet ${formatCredits(bet.stake)}${bet.autoCashOut ? ` · auto ${formatMultiplier(bet.autoCashOut)}` : ''}`;
        return (
          <span key={bet.betId} className="scene__chip" data-status={bet.status}>
            {text}
          </span>
        );
      })}
    </span>
  );
}

function PhaseAnnouncer() {
  const phase = useGameStore((state) => state.phase);
  const crashPoint = useGameStore((state) => state.crashPoint);
  const messages: Partial<Record<typeof phase, string>> = {
    COUNTDOWN: 'Betting is open.',
    RUNNING: 'The round has started.',
    CRASHED: crashPoint ? `The witch crashed at ${formatMultiplier(crashPoint)}.` : undefined,
  };
  return (
    <span className="sr-only" role="status" aria-live="polite">
      {messages[phase] ?? ''}
    </span>
  );
}
