import { useEffect, useState } from 'react';
import { useGameStore } from '../../state/gameStore';
import type { RevealedRound } from '../../types/game';
import { formatMultiplier } from '../../utils/multiplier';
import { Dialog } from './Dialog';

async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

/** Hashes the revealed seed in the browser. Null while working, or where crypto.subtle is missing (plain http). */
function useHashCheck(round: RevealedRound | null): boolean | null {
  const [checked, setChecked] = useState<{ seed: string; matches: boolean } | null>(null);
  useEffect(() => {
    if (!round || !globalThis.crypto?.subtle) return;
    let current = true;
    void sha256Hex(round.serverSeed).then((hash) => {
      if (current) setChecked({ seed: round.serverSeed, matches: hash === round.serverSeedHash.toLowerCase() });
    });
    return () => {
      current = false;
    };
  }, [round]);
  return checked && round && checked.seed === round.serverSeed ? checked.matches : null;
}

function Detail({ label, value }: { label: string; value: string }) {
  return (
    <div className="fair__row">
      <span>{label}</span>
      <span className="fair__number">{value}</span>
    </div>
  );
}

function Seed({ label, value }: { label: string; value: string }) {
  return (
    <div className="fair__seed">
      <span className="fair__label">{label}</span>
      <code className="fair__value">{value}</code>
    </div>
  );
}

export function FairnessDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const mode = useGameStore((state) => state.mode);
  const fairness = useGameStore((state) => state.fairness);
  const current = fairness?.current ?? null;
  const last = fairness?.lastRevealed ?? null;
  const hashMatches = useHashCheck(last);
  // Once a round crashes its seed is revealed below, so the current round is the next one.
  const upcoming = current && current.roundId !== last?.roundId ? current : null;

  return (
    <Dialog open={open} onClose={onClose} title="Provably Fair">
      <div className="fair">
        <p className="dialog__hint">
          Before betting opens, the game server publishes a SHA-256 hash of a secret server seed. The server seed,
          client seed and nonce decide where the witch falls, so the hash locks the result in before anyone bets:
          changing the seed afterwards would change its hash. When she falls, the seed is revealed so you can check
          it, and the next round starts on a new one.
        </p>

        {mode === 'local' ? (
          <p className="empty">This demo runs in your browser, so there are no server seeds to check.</p>
        ) : (
          <>
            <h3>Current round</h3>
            {upcoming ? (
              <>
                <Detail label="Round" value={`#${upcoming.roundId}`} />
                <Detail label="Nonce" value={String(upcoming.nonce)} />
                <Seed label="Server seed hash" value={upcoming.serverSeedHash} />
                {upcoming.clientSeed && <Seed label="Client seed" value={upcoming.clientSeed} />}
              </>
            ) : (
              <p className="empty">The next round's seed hash appears when betting opens.</p>
            )}

            <h3>Last round — revealed</h3>
            {last ? (
              <>
                <Detail label="Round" value={`#${last.roundId}`} />
                <Detail label="Crash point" value={formatMultiplier(last.crashPoint)} />
                <Detail label="Nonce" value={String(last.nonce)} />
                <Seed label="Server seed (revealed)" value={last.serverSeed} />
                <Seed label="Server seed hash" value={last.serverSeedHash} />
                {last.clientSeed && <Seed label="Client seed" value={last.clientSeed} />}
                {hashMatches !== null && (
                  <p className={`fair__check ${hashMatches ? 'fair__check--ok' : 'fair__check--bad'}`}>
                    {hashMatches
                      ? '✓ The SHA-256 of this seed matches the hash published before the round.'
                      : '✗ The SHA-256 of this seed does not match its hash.'}
                  </p>
                )}
                <p className="dialog__hint">
                  To check it yourself, put the server seed into any SHA-256 tool as text and compare the result with
                  the hash. If they match, the crash point was fixed before any bets were placed.
                </p>
              </>
            ) : (
              <p className="empty">After the next crash, its server seed will appear here so you can check it.</p>
            )}
          </>
        )}
      </div>
    </Dialog>
  );
}
