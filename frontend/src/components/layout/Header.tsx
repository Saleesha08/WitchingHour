import { ASSETS } from '../../config/assets';
import { soundEngine } from '../../audio/soundEngine';
import { useGameStore } from '../../state/gameStore';
import { useSettingsStore } from '../../state/settingsStore';
import { formatCredits } from '../../utils/money';
import { HelpIcon, HistoryIcon, SettingsIcon, ShieldIcon, SoundOffIcon, SoundOnIcon } from './Icons';

interface HeaderProps {
  onOpenSettings: () => void;
  onOpenHelp: () => void;
  onOpenHistory: () => void;
  onOpenFairness: () => void;
}

export function Header({ onOpenSettings, onOpenHelp, onOpenHistory, onOpenFairness }: HeaderProps) {
  const balance = useGameStore((state) => state.player?.balance);
  const currency = useGameStore((state) => state.player?.currency);
  const demo = useGameStore((state) => state.player?.demo ?? false);
  const unit = currency ? `${currency}${demo ? ' · Demo' : ''}` : null;
  const muted = useSettingsStore((state) => state.muted);
  const update = useSettingsStore((state) => state.update);

  const toggleSound = () => {
    update({ muted: !muted });
    if (muted) soundEngine.unlock();
  };

  return (
    <header className="header">
      <img className="header__logo" src={ASSETS.logo} alt="Witching Hour" />
      <span className="header__logo-space" />
      <div className="header__spacer" />
      <div className="balance" aria-label={currency && !demo ? `Balance in ${currency}` : 'Virtual balance'}>
        <span className="balance__label">{unit ? `Balance · ${unit}` : 'Balance'}</span>
        <span className="balance__value" data-testid="balance">
          {balance === undefined ? '—' : formatCredits(balance)}
        </span>
      </div>
      <button className="icon-button" onClick={toggleSound} aria-label={muted ? 'Turn sound on' : 'Mute sound'} aria-pressed={!muted}>
        {muted ? <SoundOffIcon /> : <SoundOnIcon />}
      </button>
      <button className="icon-button header__history" onClick={onOpenHistory} aria-label="Game history">
        <HistoryIcon />
      </button>
      <button className="icon-button header__fair" onClick={onOpenFairness} aria-label="Provably fair" title="Provably fair">
        <ShieldIcon />
      </button>
      <button className="icon-button" onClick={onOpenSettings} aria-label="Settings">
        <SettingsIcon />
      </button>
      <button className="icon-button" onClick={onOpenHelp} aria-label="How to play">
        <HelpIcon />
      </button>
    </header>
  );
}
