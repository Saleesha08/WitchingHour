import { useEffect, useRef } from 'react';

/** Runs a callback every animation frame while active. For direct DOM writes, not React state. */
export function useFrameLoop(active: boolean, callback: () => void): void {
  const latest = useRef(callback);
  latest.current = callback;

  useEffect(() => {
    if (!active) return;
    let raf = 0;
    const loop = () => {
      latest.current();
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, [active]);
}
