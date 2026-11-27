import { useMemo, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { selectMyBets } from '../../state/gameReducer';
import { useGameStore } from '../../state/gameStore';
import type { Bet } from '../../types/game';
import { formatCredits } from '../../utils/money';
import { formatMultiplier } from '../../utils/multiplier';

type TabName = 'mine' | 'top';

const TABS: { id: TabName; label: string }[] = [
  { id: 'mine', label: 'My Bets' },
  { id: 'top', label: 'Top Payouts' },
];

const VISIBLE_ROWS = 50;

const STATUS_TEXT: Record<Bet['status'], string> = {
  ACCEPTED: 'In play',
  CASHED_OUT: 'Cashed out',
  LOST: 'Lost',
};

function StatusPill({ status }: { status: Bet['status'] }) {
  return (
    <span className="status-pill" data-status={status}>
      {STATUS_TEXT[status]}
    </span>
  );
}

/** `compact` fits the narrow side column by stacking status and cash-out under other cells. */
export function BetsTable({ compact = false }: { compact?: boolean }) {
  const [tab, setTab] = useState<TabName>('mine');
  const myBets = useGameStore((state) => state.myBets);
  const topPayouts = useGameStore((state) => state.topPayouts);
  const mode = useGameStore((state) => state.mode);
  const player = useGameStore((state) => state.player);
  const current = useGameStore(useShallow(selectMyBets));

  const rows = useMemo(() => {
    if (tab === 'top') return topPayouts;
    // This round's bets stay on top until they settle into the history.
    const live = current.filter((bet) => !myBets.some((past) => past.betId === bet.betId));
    return live.length > 0 ? [...live, ...myBets] : myBets;
  }, [tab, myBets, topPayouts, current]);

  return (
    <section className={compact ? 'bets-table bets-table--compact' : 'bets-table panel'} aria-label="Bets">
      <div className="tabs" role="tablist">
        {TABS.map(({ id, label }) => (
          <button key={id} role="tab" aria-selected={tab === id} className="tab" onClick={() => setTab(id)}>
            {label}
          </button>
        ))}
      </div>

      {tab === 'top' && mode === 'local' && (
        <p className="bets-table__note">Your own best cash-outs from this browser. Sample rows are never included.</p>
      )}

      <div className="bets-table__scroll">
        <table>
          <thead>
            <tr>
              <th scope="col">Player</th>
              <th scope="col" className="num">Bet</th>
              {!compact && <th scope="col" className="num">Cash-out</th>}
              <th scope="col" className="num">Payout</th>
              {!compact && <th scope="col">Status</th>}
            </tr>
          </thead>
          <tbody>
            {rows.slice(0, VISIBLE_ROWS).map((bet) => (
              <tr key={bet.betId} data-mine={bet.playerTag === player?.playerTag}>
                <td>
                  {bet.playerTag}
                  {compact && (
                    <span className="bets-table__detail">
                      <StatusPill status={bet.status} />
                    </span>
                  )}
                </td>
                <td className="num">{formatCredits(bet.stake)}</td>
                {!compact && (
                  <td className="num">{bet.cashOutMultiplier ? formatMultiplier(bet.cashOutMultiplier) : '—'}</td>
                )}
                <td className="num">
                  {bet.payout !== null ? formatCredits(bet.payout) : '—'}
                  {compact && bet.cashOutMultiplier && (
                    <span className="bets-table__detail">{formatMultiplier(bet.cashOutMultiplier)}</span>
                  )}
                </td>
                {!compact && (
                  <td>
                    <StatusPill status={bet.status} />
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
        {rows.length === 0 && <p className="empty bets-table__empty">Nothing to show yet.</p>}
      </div>
    </section>
  );
}
