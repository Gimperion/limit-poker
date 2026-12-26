import type React from 'react';
import { useState } from 'react';
import { BarChart3, ScrollText } from 'lucide-react';
import type { GameState } from '../poker/gameEngine';
import type { HeroPreflopTargets } from '../poker/preflopModel';
import type { OpponentRangeEstimate } from '../poker/rangeEstimator';
import type { HeroSessionStats } from '../poker/sessionMemory';
import { LiveStatsPanel } from './LiveStatsPanel';
import { HandHistory } from './HandHistory';

interface TrainingSidebarProps {
  gameState: GameState;
  opponentRanges: Record<number, OpponentRangeEstimate>;
  heroTargets: HeroPreflopTargets;
  onUpdateTargets: (next: HeroPreflopTargets) => void;
  heroStats: HeroSessionStats;
}

type SidebarTab = 'live-stats' | 'hand-history';

export const TrainingSidebar: React.FC<TrainingSidebarProps> = ({
  gameState,
  opponentRanges,
  heroTargets,
  onUpdateTargets,
  heroStats,
}) => {
  const [activeTab, setActiveTab] = useState<SidebarTab>('live-stats');

  return (
    <div className="training-sidebar">
      <div className="sidebar-tabs" role="tablist">
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'live-stats'}
          className={`sidebar-tab-btn ${activeTab === 'live-stats' ? 'active' : ''}`}
          onClick={() => setActiveTab('live-stats')}
        >
          <BarChart3 size={15} />
          <span>Live Stats</span>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'hand-history'}
          className={`sidebar-tab-btn ${activeTab === 'hand-history' ? 'active' : ''}`}
          onClick={() => setActiveTab('hand-history')}
        >
          <ScrollText size={15} />
          <span>Hand History</span>
        </button>
      </div>

      <div className="sidebar-tab-content">
        {activeTab === 'live-stats' ? (
          <LiveStatsPanel
            gameState={gameState}
            opponentRanges={opponentRanges}
            heroTargets={heroTargets}
            onUpdateTargets={onUpdateTargets}
            heroStats={heroStats}
          />
        ) : (
          <HandHistory logs={gameState.handHistory} />
        )}
      </div>
    </div>
  );
};
