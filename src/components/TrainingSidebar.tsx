import type React from 'react';
import { useState } from 'react';
import { BarChart3, ScrollText, ClipboardCheck } from 'lucide-react';
import type { GameState } from '../poker/gameEngine';
import type { HeroPreflopTargets } from '../poker/preflopModel';
import type { OpponentRangeEstimate } from '../poker/rangeEstimator';
import type { HeroSessionStats } from '../poker/sessionMemory';
import type { ReviewedHand, SessionReviewState } from '../poker/handReview';
import type { SavedLLMReview } from '../poker/llmReview';
import { LiveStatsPanel } from './LiveStatsPanel';
import { SessionReviewPanel } from './SessionReviewPanel';
import { HandHistory } from './HandHistory';

interface TrainingSidebarProps {
  gameState: GameState;
  opponentRanges: Record<number, OpponentRangeEstimate>;
  heroTargets: HeroPreflopTargets;
  onUpdateTargets: (next: HeroPreflopTargets) => void;
  heroStats: HeroSessionStats;
  reviewState: SessionReviewState;
  savedLLMReviews: Record<string, SavedLLMReview>;
  totalDbHands: number;
  onOpenHandDb: () => void;
  onToggleBookmark: (handCount: number) => void;
  onOpenAIReview: (hand: ReviewedHand) => void;
}

type SidebarTab = 'live-stats' | 'review' | 'hand-history';

export const TrainingSidebar: React.FC<TrainingSidebarProps> = ({
  gameState,
  opponentRanges,
  heroTargets,
  onUpdateTargets,
  heroStats,
  reviewState,
  savedLLMReviews,
  totalDbHands,
  onOpenHandDb,
  onToggleBookmark,
  onOpenAIReview,
}) => {
  const [activeTab, setActiveTab] = useState<SidebarTab>('live-stats');
  const savedAICount = Object.keys(savedLLMReviews).length;
  const notableCount = Math.max(reviewState.notableHands.length, savedAICount);

  return (
    <div className="training-sidebar">
      <div className="sidebar-tabs sidebar-tabs-3" role="tablist">
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'live-stats'}
          className={`sidebar-tab-btn ${activeTab === 'live-stats' ? 'active' : ''}`}
          onClick={() => setActiveTab('live-stats')}
        >
          <BarChart3 size={14} />
          <span>Live Stats</span>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'review'}
          className={`sidebar-tab-btn ${activeTab === 'review' ? 'active' : ''}`}
          onClick={() => setActiveTab('review')}
        >
          <ClipboardCheck size={14} />
          <span>Review</span>
          {notableCount > 0 && <span className="sidebar-tab-badge">{notableCount}</span>}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'hand-history'}
          className={`sidebar-tab-btn ${activeTab === 'hand-history' ? 'active' : ''}`}
          onClick={() => setActiveTab('hand-history')}
        >
          <ScrollText size={14} />
          <span>History</span>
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
        ) : activeTab === 'review' ? (
          <SessionReviewPanel
            reviewState={reviewState}
            savedLLMReviews={savedLLMReviews}
            gameState={gameState}
            heroStats={heroStats}
            heroTargets={heroTargets}
            onToggleBookmark={onToggleBookmark}
            onOpenAIReview={onOpenAIReview}
          />
        ) : (
          <HandHistory
            logs={gameState.handHistory}
            totalDbHands={totalDbHands}
            onOpenHandDb={onOpenHandDb}
          />
        )}
      </div>
    </div>
  );
};
