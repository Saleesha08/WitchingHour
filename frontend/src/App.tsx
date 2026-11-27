import { useState, useSyncExternalStore } from 'react';
import { MotionConfig } from 'framer-motion';
import { BetPanels } from './components/betting/BetPanel';
import { FairnessDialog } from './components/dialogs/FairnessDialog';
import { HelpDialog } from './components/dialogs/HelpDialog';
import { HistoryDialog } from './components/dialogs/HistoryDialog';
import { SettingsDialog } from './components/dialogs/SettingsDialog';
import { RecentResults, RecentStrip } from './components/history/RecentResults';
import { ConnectionBanner } from './components/layout/ConnectionBanner';
import { Header } from './components/layout/Header';
import { GameScene } from './components/scene/GameScene';
import { BetsTable } from './components/table/BetsTable';
import { useSettingsStore } from './state/settingsStore';
import { appLayoutWidth, subscribeToFit } from './fitToScreen';

type DialogName = 'settings' | 'help' | 'history' | 'fairness' | null;

/** Matches the tablet breakpoint in index.css (the app's width, which is bigger than the window's when it is
 * scaled down to fit), below which there is no left column. */
const hasSideColumnNow = () => appLayoutWidth() >= 1181;

export default function App() {
  const [dialog, setDialog] = useState<DialogName>(null);
  const hasSideColumn = useSyncExternalStore(subscribeToFit, hasSideColumnNow);
  const reducedMotion = useSettingsStore((state) => state.reducedMotion);
  const close = () => setDialog(null);
  const openHistory = () => setDialog('history');
  const openFairness = () => setDialog('fairness');

  return (
    <MotionConfig reducedMotion={reducedMotion ? 'always' : 'never'}>
      <div className="app" data-reduced-motion={reducedMotion}>
        <Header
          onOpenSettings={() => setDialog('settings')}
          onOpenHelp={() => setDialog('help')}
          onOpenHistory={openHistory}
          onOpenFairness={openFairness}
        />
        <ConnectionBanner />
        <main className="layout">
          {hasSideColumn && (
            <aside className="layout__left panel">
              <BetsTable compact />
            </aside>
          )}
          <div className="layout__center">
            <div className="layout__stage">
              <RecentStrip onViewAll={openHistory} />
              <GameScene />
            </div>
            <BetPanels />
            {!hasSideColumn && <BetsTable />}
          </div>
          <aside className="layout__right panel" aria-label="Recent results">
            <RecentResults onViewAll={openHistory} />
          </aside>
        </main>
        <SettingsDialog open={dialog === 'settings'} onClose={close} />
        <HelpDialog open={dialog === 'help'} onClose={close} onOpenFairness={openFairness} />
        <HistoryDialog open={dialog === 'history'} onClose={close} />
        <FairnessDialog open={dialog === 'fairness'} onClose={close} />
      </div>
    </MotionConfig>
  );
}
