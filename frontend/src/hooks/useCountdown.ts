import { useEffect, useState } from 'react';

const COUNTDOWN_REFRESH_MS = 100;

/** Whole seconds left, plus how much of the phase remains for the progress bar. */
export function useCountdown(deadline: number | null): { seconds: number; fraction: number } {
  const [remaining, setRemaining] = useState(() => (deadline ? Math.max(0, deadline - performance.now()) : 0));
  const [total, setTotal] = useState(remaining || 1);

  useEffect(() => {
    if (!deadline) return;
    const initial = Math.max(1, deadline - performance.now());
    setTotal(initial);
    setRemaining(initial);
    const timer = setInterval(() => setRemaining(Math.max(0, deadline - performance.now())), COUNTDOWN_REFRESH_MS);
    return () => clearInterval(timer);
  }, [deadline]);

  return { seconds: Math.ceil(remaining / 1000), fraction: Math.min(1, remaining / total) };
}
