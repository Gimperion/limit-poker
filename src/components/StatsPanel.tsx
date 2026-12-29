import type React from 'react';
import { Trophy, TrendingUp, Percent, Coins, Users, Activity, Shield } from 'lucide-react';
import type { Player, PositionBucket } from '../poker/gameEngine';
import type { HeroSessionStats } from '../poker/sessionMemory';
import type { HeroPreflopTargets } from '../poker/preflopModel';

interface StatsPanelProps {
  heroStats: HeroSessionStats;
  heroTargets: HeroPreflopTargets;
  heroChips: number;
  startingChips: number;
  players: Player[];
  debugMode: boolean;
}

const BUCKET_META: { key: PositionBucket; label: string }[] = [
  { key: 'early', label: 'EP' },
  { key: 'mid', label: 'MP' },
  { key: 'late', label: 'LP' },
  { key: 'blinds', label: 'BL' },
];

export const StatsPanel: React.FC<StatsPanelProps> = ({
  heroStats,
  heroTargets,
  heroChips,
  startingChips,
  players,
  debugMode,
}) => {
  const { handsPlayed, handsWon, flopsSeen, totalRake, vpipCount, pfrCount, byBucket } = heroStats;

  const netProfit = heroChips - startingChips;
  const isProfit = netProfit >= 0;

  const winRate = handsPlayed > 0 ? (handsWon / handsPlayed) * 100 : 0;
  const flopRate = handsPlayed > 0 ? (flopsSeen / handsPlayed) * 100 : 0;
  const vpipRate = handsPlayed > 0 ? (vpipCount / handsPlayed) * 100 : 0;
  const pfrRate = handsPlayed > 0 ? (pfrCount / handsPlayed) * 100 : 0;

  return (
    <div className="stats-card">
      <h3 className="panel-title">Hero Session Metrics</h3>

      <div className="stats-grid">
        <div className="stat-item">
          <span className="stat-label">
            <TrendingUp size={13} style={{ verticalAlign: 'middle', marginRight: '4px', color: 'var(--accent-blue)' }} />
            Net Balance
          </span>
          <span className={`stat-value ${isProfit ? 'plus' : 'minus'}`}>
            {isProfit ? '+' : ''}${netProfit.toFixed(2)}
          </span>
        </div>

        <div className="stat-item">
          <span className="stat-label">
            <Activity size={13} style={{ verticalAlign: 'middle', marginRight: '4px', color: 'var(--accent-cyan)' }} />
            VPIP / PFR
          </span>
          <span className="stat-value">
            {vpipRate.toFixed(0)}% <span style={{ color: 'var(--text-muted)', fontWeight: 'normal' }}>/</span> {pfrRate.toFixed(0)}%
          </span>
        </div>

        <div className="stat-item">
          <span className="stat-label">
            <Trophy size={13} style={{ verticalAlign: 'middle', marginRight: '4px', color: 'var(--accent-emerald)' }} />
            Win Rate
          </span>
          <span className="stat-value">
            {winRate.toFixed(1)}% <span style={{ fontSize: '0.72rem', fontWeight: 'normal', color: 'var(--text-secondary)' }}>({handsWon}/{handsPlayed})</span>
          </span>
        </div>

        <div className="stat-item">
          <span className="stat-label">
            <Percent size={13} style={{ verticalAlign: 'middle', marginRight: '4px', color: 'var(--accent-gold)' }} />
            Hero Flops / Rake
          </span>
          <span className="stat-value" style={{ fontSize: '0.95rem' }}>
            {flopRate.toFixed(0)}% <span style={{ color: 'var(--text-muted)', fontWeight: 'normal' }}>·</span>{' '}
            <span style={{ color: 'var(--accent-rose)' }}>${totalRake.toFixed(2)}</span>
          </span>
        </div>
      </div>

      {/* Compact 4-Bucket Positional VPIP Strip */}
      <div className="positional-vpip-section">
        <div className="positional-vpip-title">
          <span>Positional VPIP (Actual vs Target)</span>
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
            <Coins size={11} style={{ color: 'var(--accent-gold)' }} />
            {handsPlayed} hands
          </span>
        </div>
        <div className="positional-vpip-grid">
          {BUCKET_META.map(({ key, label }) => {
            const b = byBucket[key];
            const actual = b.handsDealt > 0 ? (b.vpipCount / b.handsDealt) * 100 : null;
            const target = heroTargets[key].vpip;
            const diff = actual !== null ? actual - target : 0;
            const color =
              actual === null
                ? 'var(--text-muted)'
                : Math.abs(diff) <= 6
                  ? 'var(--accent-emerald)'
                  : diff > 6
                    ? 'var(--accent-rose)'
                    : 'var(--accent-cyan)';
            return (
              <div key={key} className="pos-vpip-cell">
                <span className="pos-vpip-bucket">{label}</span>
                <span className="pos-vpip-val" style={{ color }}>
                  {actual !== null ? `${actual.toFixed(0)}%` : '—'}
                </span>
                <span className="pos-vpip-target">tgt {target}%</span>
              </div>
            );
          })}
        </div>
      </div>

      {/* AI Opponents Archetype List: Hidden unless Debug Mode is enabled */}
      <div style={{ marginTop: '0.9rem', paddingTop: '0.7rem', borderTop: '1px solid rgba(255,255,255,0.05)' }}>
        {debugMode ? (
          <>
            <span className="stat-label" style={{ display: 'flex', alignItems: 'center', gap: '6px', marginBottom: '6px' }}>
              <Users size={13} style={{ color: 'var(--accent-gold)' }} />
              AI Opponents (Debug Mode)
            </span>
            <div style={{ display: 'flex', flexDirection: 'column', gap: '4px', maxHeight: '105px', overflowY: 'auto' }}>
              {players.map((p) => {
                if (p.isHero) return null;
                return (
                  <div
                    key={p.id}
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      fontSize: '0.68rem',
                      padding: '3px 8px',
                      background: 'rgba(255,255,255,0.02)',
                      borderRadius: '4px',
                      border: '1px solid rgba(255, 255, 255, 0.03)',
                    }}
                  >
                    <span style={{ color: 'var(--text-primary)', fontWeight: 500 }}>Seat {p.id}: {p.name}</span>
                    <span style={{ color: 'var(--text-muted)', fontSize: '0.64rem' }}>
                      {p.profile.style}
                      {p.profile.preflopQuirk && p.profile.preflopQuirk !== 'balanced' ? ` (${p.profile.preflopQuirk})` : ''}
                      {p.profile.tiltProne ? ' · Tilt-prone' : ''}
                      {p.profile.positionInelastic ? ' · Position-inelastic' : ''}
                      {(p.tiltHandsRemaining ?? 0) > 0 && (
                        <span style={{ color: '#f87171', fontWeight: 600 }}>
                          {` · Tilted (${p.tiltHandsRemaining}h)`}
                        </span>
                      )}
                      {' · '}Mem {Math.round(p.profile.historyAwareness * 100)}%
                    </span>
                  </div>
                );
              })}
            </div>
          </>
        ) : (
          <div className="live-discipline-note">
            <Shield size={13} style={{ color: 'var(--accent-cyan)', flexShrink: 0 }} />
            <span>
              Opponent styles hidden for live-table discipline. Hover any seat after they act preflop for a range self-check.
            </span>
          </div>
        )}
      </div>
    </div>
  );
};
