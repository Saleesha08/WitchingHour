import { useLayoutEffect, useRef, useState } from 'react';
import type { RefObject } from 'react';
import { useGameStore } from '../../state/gameStore';
import type { RoundResult } from '../../types/game';
import { formatMultiplier, multiplierTier } from '../../utils/multiplier';

/** Matches `grid-template-columns` on `.recent__grid`. */
const PANEL_COLUMNS = 2;
const STRIP_COUNT = 14;

/**
 * How many results fit in the grid as whole rows. The panel shows only that many,
 * so each new result pushes the oldest one out instead of overflowing.
 */
function useFittingCount(grid: RefObject<HTMLDivElement | null>, hasResults: boolean): number {
  const [count, setCount] = useState(PANEL_COLUMNS);

  useLayoutEffect(() => {
    const element = grid.current;
    if (!element) return;
    const measure = () => {
      const chip = element.firstElementChild as HTMLElement | null;
      if (!chip || chip.offsetHeight === 0) return;
      const gap = parseFloat(getComputedStyle(element).rowGap) || 0;
      const rows = Math.max(1, Math.floor((element.clientHeight + gap) / (chip.offsetHeight + gap)));
      setCount(rows * PANEL_COLUMNS);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    // The chip height changes if the web font arrives after the first measurement.
    void document.fonts?.ready.then(measure);
    return () => observer.disconnect();
  }, [grid, hasResults]);

  return count;
}

export function ResultChip({ round }: { round: RoundResult }) {
  return (
    <span className="result-chip" data-tier={multiplierTier(round.crashPoint)} title={`Round #${round.roundId}`}>
      {formatMultiplier(round.crashPoint)}
    </span>
  );
}

export function RecentResults({ onViewAll }: { onViewAll: () => void }) {
  const history = useGameStore((state) => state.history);
  const gridRef = useRef<HTMLDivElement>(null);
  const count = useFittingCount(gridRef, history.length > 0);
  return (
    <div className="recent">
      <h2 className="panel__title">Recent Results</h2>
      {history.length === 0 ? (
        <p className="empty">No rounds finished yet.</p>
      ) : (
        <div className="recent__grid" ref={gridRef} data-testid="recent-results">
          {history.slice(0, count).map((round) => (
            <ResultChip key={round.roundId} round={round} />
          ))}
        </div>
      )}
      <button className="text-button recent__all" onClick={onViewAll}>
        View full history
      </button>
    </div>
  );
}

/** The compact version for screens with no side panel. */
export function RecentStrip({ onViewAll }: { onViewAll: () => void }) {
  const history = useGameStore((state) => state.history);
  return (
    <div className="recent-strip">
      <div className="recent-strip__list" aria-label="Recent results">
        {history.length === 0 && <span className="empty">No rounds finished yet.</span>}
        {history.slice(0, STRIP_COUNT).map((round) => (
          <ResultChip key={round.roundId} round={round} />
        ))}
      </div>
      <button className="text-button recent-strip__all" onClick={onViewAll}>
        All
      </button>
    </div>
  );
}
