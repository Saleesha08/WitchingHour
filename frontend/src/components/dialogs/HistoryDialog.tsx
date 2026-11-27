import { useGameStore } from '../../state/gameStore';
import { ResultChip } from '../history/RecentResults';
import { Dialog } from './Dialog';

const timeFormat = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit', second: '2-digit' });

export function HistoryDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const history = useGameStore((state) => state.history);
  const mode = useGameStore((state) => state.mode);
  return (
    <Dialog open={open} onClose={onClose} title="Round History">
      <p className="dialog__hint">
        {mode === 'local' ? 'Stored in this browser for the local demo.' : 'Reported by the game server.'} Showing the last {history.length} rounds.
      </p>
      {history.length === 0 ? (
        <p className="empty">No rounds finished yet.</p>
      ) : (
        <ul className="history-list">
          {history.map((round) => (
            <li key={round.roundId}>
              <span className="history-list__round">#{round.roundId}</span>
              <span className="history-list__time">{round.crashedAt ? timeFormat.format(round.crashedAt) : '—'}</span>
              <ResultChip round={round} />
            </li>
          ))}
        </ul>
      )}
    </Dialog>
  );
}
