import { useState } from 'react';
import { soundEngine } from '../../audio/soundEngine';
import { parseCrashList } from '../../engine/crashSource';
import { selectMyBets } from '../../state/gameReducer';
import { useGameStore } from '../../state/gameStore';
import { useSettingsStore } from '../../state/settingsStore';
import type { AnimationQuality } from '../../state/settingsStore';
import { Dialog } from './Dialog';

function Toggle({ label, checked, onChange }: { label: string; checked: boolean; onChange: (value: boolean) => void }) {
  return (
    <label className="setting setting--toggle">
      <span>{label}</span>
      <input type="checkbox" className="switch" checked={checked} onChange={(event) => onChange(event.target.checked)} />
    </label>
  );
}

export function SettingsDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const settings = useSettingsStore();
  const mode = useGameStore((state) => state.mode);
  const liveBet = useGameStore((state) => selectMyBets(state).some((bet) => !bet.settled));
  const resetDemoBalance = useGameStore((state) => state.resetDemoBalance);
  const queueCrashPoints = useGameStore((state) => state.queueCrashPoints);
  const queuedCrashPoints = useGameStore((state) => state.queuedCrashPoints);
  const [crashText, setCrashText] = useState('');
  const [queued, setQueued] = useState<number[]>([]);

  const queue = () => {
    const points = parseCrashList(crashText);
    if (points.length === 0) return;
    queueCrashPoints(points);
    setQueued(queuedCrashPoints());
    setCrashText('');
  };

  return (
    <Dialog open={open} onClose={onClose} title="Settings">
      <div className="settings">
        <h3>Sound</h3>
        <Toggle
          label="Sound on"
          checked={!settings.muted}
          onChange={(on) => {
            settings.update({ muted: !on });
            if (on) soundEngine.unlock();
          }}
        />
        <label className="setting">
          <span>Master volume</span>
          <input
            type="range"
            min={0}
            max={1}
            step={0.01}
            value={settings.masterVolume}
            onChange={(event) => settings.update({ masterVolume: Number(event.target.value) })}
          />
        </label>
        <Toggle label="Sound effects" checked={settings.sfxEnabled} onChange={(sfxEnabled) => settings.update({ sfxEnabled })} />
        <Toggle label="Background music" checked={settings.musicEnabled} onChange={(musicEnabled) => settings.update({ musicEnabled })} />

        <h3>Visuals</h3>
        <label className="setting">
          <span>Animation quality</span>
          <select
            value={settings.quality}
            onChange={(event) => settings.update({ quality: event.target.value as AnimationQuality })}
          >
            <option value="high">High</option>
            <option value="medium">Medium</option>
            <option value="low">Low</option>
          </select>
        </label>
        <Toggle label="Reduced motion" checked={settings.reducedMotion} onChange={(reducedMotion) => settings.update({ reducedMotion })} />

        {mode !== 'engine' && (
          <>
            <h3>Demo</h3>
            <div className="setting">
              <span>Restore virtual credits</span>
              <button className="secondary-button" disabled={liveBet} onClick={() => void resetDemoBalance()}>
                Reset balance
              </button>
            </div>
          </>
        )}
        {mode === 'server' && <p className="dialog__hint">Resetting starts a new demo session on the server.</p>}

        {mode === 'local' && (
          <div className="setting setting--stack">
            <span>Test crash points (local demo only)</span>
            <p className="dialog__hint">
              Queue exact outcomes for upcoming rounds, e.g. <code>1.5, 2, 10</code>. The round already prepared is unaffected. Links work too: <code>?crash=1.5,2&amp;seed=42</code>.
            </p>
            <div className="setting__row">
              <input
                className="text-input"
                value={crashText}
                placeholder="1.5, 2, 10"
                aria-label="Crash points to queue"
                onChange={(event) => setCrashText(event.target.value)}
              />
              <button className="secondary-button" onClick={queue}>
                Queue
              </button>
            </div>
            {queued.length > 0 && <p className="dialog__hint">Queued: {queued.join(', ')}</p>}
          </div>
        )}
      </div>
    </Dialog>
  );
}
