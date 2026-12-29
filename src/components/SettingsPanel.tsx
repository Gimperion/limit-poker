import type React from 'react';
import { Settings, RefreshCw, RotateCcw } from 'lucide-react';

interface SettingsPanelProps {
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
}

export const SettingsPanel: React.FC<SettingsPanelProps> = ({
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
}) => {
  const getSpeedLabel = (ms: number) => {
    if (ms >= 1200) return 'Slow';
    if (ms >= 800) return 'Medium';
    if (ms >= 400) return 'Fast';
    return 'Hyper';
  };

  const getHistoryLabel = (scale: number) => {
    if (scale <= 0) return 'Off (0%)';
    if (scale <= 0.3) return 'Low (25%)';
    if (scale <= 0.6) return 'Faint (50%)';
    if (scale <= 0.9) return 'Standard (75%)';
    if (scale <= 1.1) return 'Full (100%)';
    if (scale <= 1.3) return 'Sharp (125%)';
    return 'Expert (150%)';
  };

  return (
    <div className="settings-card">
      <div className="panel-title settings-panel-header">
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
          <Settings size={16} />
          <span>Simulation Settings</span>
        </span>
        <div className="settings-header-actions">
          <span
            className="settings-saved-pill"
            title="All simulation settings are saved automatically in your browser between games"
          >
            Auto-saved
          </span>
          <button
            type="button"
            onClick={onResetSettings}
            className="settings-reset-link"
            title="Restore default simulation settings"
          >
            <RotateCcw size={12} />
            <span>Defaults</span>
          </button>
        </div>
      </div>

      <div className="setting-item">
        <div className="setting-label">
          <span>AI Action Speed</span>
          <span style={{ color: 'var(--accent-cyan)', fontFamily: 'var(--font-mono)' }}>
            {getSpeedLabel(speed)} ({speed}ms)
          </span>
        </div>
        <input
          type="range"
          min="50"
          max="2000"
          step="50"
          value={speed}
          onChange={(e) => setSpeed(Number(e.target.value))}
          className="slider"
        />
      </div>

      <div className="setting-item" style={{ marginTop: '12px' }}>
        <div className="setting-label">
          <span>AI History Awareness</span>
          <span style={{ color: 'var(--accent-cyan)', fontFamily: 'var(--font-mono)' }}>
            {getHistoryLabel(historyAwarenessScale)}
          </span>
        </div>
        <input
          type="range"
          min="0"
          max="1.5"
          step="0.25"
          value={historyAwarenessScale}
          onChange={(e) => setHistoryAwarenessScale(Number(e.target.value))}
          className="slider"
        />
      </div>

      <div style={{ display: 'flex', flexDirection: 'column', gap: '8px', margin: '12px 0' }}>
        <label style={{ display: 'flex', alignItems: 'center', gap: '8px', fontSize: '0.8rem', cursor: 'pointer' }}>
          <input
            type="checkbox"
            checked={autoFastForwardOnFold}
            onChange={(e) => setAutoFastForwardOnFold(e.target.checked)}
            style={{ accentColor: 'var(--accent-blue)' }}
          />
          <span>Auto Fast-Forward on Fold</span>
        </label>

        <label style={{ display: 'flex', alignItems: 'center', gap: '8px', fontSize: '0.8rem', cursor: 'pointer' }}>
          <input
            type="checkbox"
            checked={autoNextHand}
            onChange={(e) => setAutoNextHand(e.target.checked)}
            style={{ accentColor: 'var(--accent-blue)' }}
          />
          <span>Auto-Start Next Hand</span>
        </label>

        {autoNextHand && (
          <div className="setting-item settings-sub-slider">
            <div className="setting-label">
              <span>Next Hand Delay</span>
              <span style={{ color: 'var(--accent-cyan)', fontFamily: 'var(--font-mono)' }}>
                {(autoNextHandDelayMs / 1000).toFixed(1)}s
              </span>
            </div>
            <input
              type="range"
              min="500"
              max="5000"
              step="500"
              value={autoNextHandDelayMs}
              onChange={(e) => setAutoNextHandDelayMs(Number(e.target.value))}
              className="slider"
            />
          </div>
        )}

        <label style={{ display: 'flex', alignItems: 'center', gap: '8px', fontSize: '0.8rem', cursor: 'pointer' }}>
          <input
            type="checkbox"
            checked={autoPlayHero}
            onChange={(e) => setAutoPlayHero(e.target.checked)}
            style={{ accentColor: 'var(--accent-blue)' }}
          />
          <span>Auto-Play Hero (Spectate Mode)</span>
        </label>

        <label style={{ display: 'flex', alignItems: 'center', gap: '8px', fontSize: '0.8rem', cursor: 'pointer' }}>
          <input
            type="checkbox"
            checked={debugMode}
            onChange={(e) => setDebugMode(e.target.checked)}
            style={{ accentColor: 'var(--accent-blue)' }}
          />
          <span>Debug Mode (Reveal Styles &amp; Hands on Fold)</span>
        </label>
      </div>

      <button
        onClick={onResetChips}
        className="btn btn-call"
        style={{ width: '100%', fontSize: '0.8rem', padding: '6px 12px', marginTop: '8px', display: 'flex', flexDirection: 'row', gap: '6px', alignItems: 'center' }}
      >
        <RefreshCw size={14} />
        Reset Stacks &amp; Session Stats
      </button>
    </div>
  );
};
