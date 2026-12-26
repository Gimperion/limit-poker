import type React from 'react';
import { Trophy, TrendingUp, Percent, Coins, Users } from 'lucide-react';
import type { Player } from '../poker/gameEngine';

interface StatsPanelProps {
  handsPlayed: number;
  handsWon: number;
  flopsSeen: number;
  totalRake: number;
  heroChips: number;
  startingChips: number;
  players: Player[];
}

export const StatsPanel: React.FC<StatsPanelProps> = ({
  handsPlayed,
  handsWon,
  flopsSeen,
  totalRake,
  heroChips,
  startingChips,
  players,
}) => {
  const netProfit = heroChips - startingChips;
  const isProfit = netProfit >= 0;
  
  const winRate = handsPlayed > 0 ? (handsWon / handsPlayed) * 100 : 0;
  const flopRate = handsPlayed > 0 ? (flopsSeen / handsPlayed) * 100 : 0;

  return (
    <div className="stats-card">
      <h3 className="panel-title">Session Metrics</h3>
      
      <div className="stats-grid">
        <div className="stat-item">
          <span className="stat-label">
            <TrendingUp size={14} style={{ verticalAlign: 'middle', marginRight: '4px', color: 'var(--accent-blue)' }} />
            Net Balance
          </span>
          <span className={`stat-value ${isProfit ? 'plus' : 'minus'}`}>
            {isProfit ? '+' : ''}${netProfit.toFixed(2)}
          </span>
        </div>

        <div className="stat-item">
          <span className="stat-label">
            <Coins size={14} style={{ verticalAlign: 'middle', marginRight: '4px', color: 'var(--accent-gold)' }} />
            Total Rake
          </span>
          <span className="stat-value" style={{ color: 'var(--accent-rose)' }}>
            ${totalRake.toFixed(2)}
          </span>
        </div>

        <div className="stat-item">
          <span className="stat-label">
            <Trophy size={14} style={{ verticalAlign: 'middle', marginRight: '4px', color: 'var(--accent-emerald)' }} />
            Win Rate
          </span>
          <span className="stat-value">
            {winRate.toFixed(1)}% <span style={{ fontSize: '0.75rem', fontWeight: 'normal', color: 'var(--text-secondary)' }}>({handsWon}/{handsPlayed})</span>
          </span>
        </div>

        <div className="stat-item">
          <span className="stat-label">
            <Percent size={14} style={{ verticalAlign: 'middle', marginRight: '4px', color: 'var(--accent-cyan)' }} />
            Flop Seen %
          </span>
          <span className="stat-value">
            {flopRate.toFixed(1)}%
          </span>
        </div>
      </div>

      <div style={{ marginTop: '1.2rem', paddingTop: '0.8rem', borderTop: '1px solid rgba(255,255,255,0.05)' }}>
        <span className="stat-label" style={{ display: 'flex', alignItems: 'center', gap: '6px', marginBottom: '8px' }}>
          <Users size={14} style={{ color: 'var(--text-secondary)' }} />
          AI Opponents
        </span>
        <div style={{ display: 'flex', flexDirection: 'column', gap: '6px', maxHeight: '120px', overflowY: 'auto' }}>
          {players.map((p) => {
            if (p.isHero) return null;
            return (
              <div key={p.id} style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.7rem', padding: '4px 8px', background: 'rgba(255,255,255,0.02)', borderRadius: '4px', border: '1px solid rgba(255, 255, 255, 0.03)' }}>
                <span style={{ color: 'var(--text-primary)', fontWeight: '500' }}>Seat {p.id}: {p.name}</span>
                <span style={{ color: 'var(--text-muted)', fontSize: '0.65rem' }}>
                  Style: {p.profile.style} | Memory: {Math.round(p.profile.historyAwareness * 100)}%
                </span>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
};
