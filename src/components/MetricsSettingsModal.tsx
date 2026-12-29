import type React from 'react';
import { useEffect } from 'react';
import { SlidersHorizontal, X } from 'lucide-react';
import type { Player } from '../poker/gameEngine';
import type { HeroSessionStats } from '../poker/sessionMemory';
import type { HeroPreflopTargets } from '../poker/preflopModel';
import { StatsPanel } from './StatsPanel';
import { SettingsPanel } from './SettingsPanel';

interface MetricsSettingsModalProps {
  heroStats: HeroSessionStats;
  heroTargets: HeroPreflopTargets;
  heroChips: number;
  startingChips: number;
  players: Player[];
  speed: number;
  setSpeed: (speed: number) => void;
  autoPlayHero: boolean;
  setAutoPlayHero: (val: boolean) => void;
  autoNextHand: boolean;
  setAutoNextHand: (val: boolean) => void;
  autoNextHandDelayMs: number;
  setAutoNextHandDelayMs: (val: number) => void;
  autoFastForwardOnFold: boolean;
  setAutoFastForwardOnFold: (val: boolean) => void;
  historyAwarenessScale: number;
  setHistoryAwarenessScale: (val: number) => void;
  debugMode: boolean;
  setDebugMode: (val: boolean) => void;
  onResetChips: () => void;
  onResetSettings: () => void;
  onClose: () => void;
}

export const MetricsSettingsModal: React.FC<MetricsSettingsModalProps> = ({
  heroStats,
  heroTargets,
  heroChips,
  startingChips,
  players,
  speed,
  setSpeed,
  autoPlayHero,
  setAutoPlayHero,
  autoNextHand,
  setAutoNextHand,
  autoNextHandDelayMs,
  setAutoNextHandDelayMs,
  autoFastForwardOnFold,
  setAutoFastForwardOnFold,
  historyAwarenessScale,
  setHistoryAwarenessScale,
  debugMode,
  setDebugMode,
  onResetChips,
  onResetSettings,
  onClose,
}) => {
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [onClose]);

  const netProfit = heroChips - startingChips;
  const isProfit = netProfit >= 0;

  return (
    <div
      className="metrics-modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="metrics-settings-modal-title"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="metrics-modal-shell">
        <div className="metrics-modal-header">
          <div className="metrics-modal-title-group">
            <SlidersHorizontal size={17} style={{ color: 'var(--accent-cyan)', flexShrink: 0 }} />
            <h2 id="metrics-settings-modal-title" className="metrics-modal-title">
              Session Metrics &amp; Simulation Settings
            </h2>
            <span className={`metrics-modal-net-badge ${isProfit ? 'plus' : 'minus'}`}>
              {isProfit ? '+' : ''}${netProfit.toFixed(2)} · {heroStats.handsPlayed}h
            </span>
          </div>
          <button
            type="button"
            className="llm-icon-btn"
            onClick={onClose}
            aria-label="Close Session Metrics and Simulation Settings"
            title="Close (Esc)"
          >
            <X size={16} />
          </button>
        </div>

        <div className="metrics-modal-body">
          <div className="panels-grid metrics-modal-grid">
            <StatsPanel
              heroStats={heroStats}
              heroTargets={heroTargets}
              heroChips={heroChips}
              startingChips={startingChips}
              players={players}
              debugMode={debugMode}
            />
            <SettingsPanel
              speed={speed}
              setSpeed={setSpeed}
              autoPlayHero={autoPlayHero}
              setAutoPlayHero={setAutoPlayHero}
              autoNextHand={autoNextHand}
              setAutoNextHand={setAutoNextHand}
              autoNextHandDelayMs={autoNextHandDelayMs}
              setAutoNextHandDelayMs={setAutoNextHandDelayMs}
              autoFastForwardOnFold={autoFastForwardOnFold}
              setAutoFastForwardOnFold={setAutoFastForwardOnFold}
              historyAwarenessScale={historyAwarenessScale}
              setHistoryAwarenessScale={setHistoryAwarenessScale}
              debugMode={debugMode}
              setDebugMode={setDebugMode}
              onResetChips={onResetChips}
              onResetSettings={onResetSettings}
            />
          </div>
        </div>
      </div>
    </div>
  );
};
