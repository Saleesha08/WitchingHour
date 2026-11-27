import { useGameStore } from '../../state/gameStore';

const MESSAGES = {
  connecting: 'Connecting to the game server…',
  reconnecting: 'Connection lost. Reconnecting… Any accepted bet is safe on the server.',
  offline: 'Cannot reach the game server. Retrying… Betting is paused.',
} as const;

export function ConnectionBanner() {
  const connection = useGameStore((state) => state.connection);
  if (connection === 'online') return null;
  return (
    <div className="connection-banner" role="status" data-state={connection}>
      {MESSAGES[connection]}
    </div>
  );
}
