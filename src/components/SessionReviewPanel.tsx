import type React from 'react';
import { useState } from 'react';
import {
  AlertTriangle,
  Bookmark,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Flame,
  Sparkles,
  TrendingUp,
} from 'lucide-react';
import type { GameState } from '../poker/gameEngine';
import type { HeroPreflopTargets } from '../poker/preflopModel';
import type { HeroSessionStats } from '../poker/sessionMemory';
import type {
  LeakCategory,
  ReviewedHand,
  SessionReviewState,
} from '../poker/handReview';
import {
  LEAK_LABELS,
  getPositionalVpipDriftAlerts,
} from '../poker/handReview';
import type { SavedLLMReview } from '../poker/llmReview';
import { getHandReviewKey } from '../poker/llmReview';
import { InlineCardPill } from './PlayingCard';

interface SessionReviewPanelProps {
  reviewState: SessionReviewState;
  savedLLMReviews: Record<string, SavedLLMReview>;
  gameState: GameState;
  heroStats: HeroSessionStats;
  heroTargets: HeroPreflopTargets;
  onToggleBookmark: (handCount: number) => void;
  onOpenAIReview: (hand: ReviewedHand) => void;
}

type ReviewFilter = 'all' | 'leaks' | 'big-pots' | 'ai' | 'saved';

export const SessionReviewPanel: React.FC<SessionReviewPanelProps> = ({
  reviewState,
  savedLLMReviews,
  gameState,
  heroStats,
  heroTargets,
  onToggleBookmark,
  onOpenAIReview,
}) => {
  const [filter, setFilter] = useState<ReviewFilter>('all');
  const [expandedHandKey, setExpandedHandKey] = useState<string | null>(null);

  const {
    totalDecisionsEvaluated,
    totalLeaksFlagged,
    leakCounts,
    notableHands,
    lastCompletedHand,
    pending,
  } = reviewState;

  const cleanPct =
    totalDecisionsEvaluated > 0
      ? Math.max(0, ((totalDecisionsEvaluated - totalLeaksFlagged) / totalDecisionsEvaluated) * 100)
      : null;

  const topLeakEntries = (Object.entries(leakCounts) as [LeakCategory, number][])
    .filter(([, count]) => count > 0)
    .sort((a, b) => b[1] - a[1]);

  const vpipDriftAlerts = getPositionalVpipDriftAlerts(heroStats, heroTargets);

  // Bookmark target: active hand if playing, else most recently completed hand
  const bookmarkTargetHand =
    gameState.currentStreet !== 'complete' && gameState.handCount > 0
      ? gameState.handCount
      : lastCompletedHand?.handCount ?? null;

  const isTargetBookmarked =
    bookmarkTargetHand !== null &&
    (pending?.handCount === bookmarkTargetHand
      ? pending.bookmarked
      : notableHands.some(h => h.handCount === bookmarkTargetHand && h.isBookmarked));

  // Merge current-session notable hands with any saved AI-reviewed hands (deduped by reviewKey)
  const mergedHands: { key: string; hand: ReviewedHand; savedAI?: SavedLLMReview }[] = [];
  const seenKeys = new Set<string>();

  for (const h of notableHands) {
    const key = getHandReviewKey(h);
    seenKeys.add(key);
    mergedHands.push({ key, hand: h, savedAI: savedLLMReviews[key] });
  }

  const extraSavedAI = Object.values(savedLLMReviews)
    .filter(rec => !seenKeys.has(rec.reviewKey))
    .sort((a, b) => b.updatedAt - a.updatedAt);

  for (const rec of extraSavedAI) {
    mergedHands.push({ key: rec.reviewKey, hand: rec.hand, savedAI: rec });
  }

  const leaksHandsCount = mergedHands.filter(x => x.hand.flags.length > 0).length;
  const bigPotsCount = mergedHands.filter(x => x.hand.isBigPot).length;
  const aiReviewedCount = mergedHands.filter(x => Boolean(x.savedAI)).length;
  const savedCount = mergedHands.filter(x => x.hand.isBookmarked).length;

  const filteredHands = mergedHands.filter(x => {
    if (filter === 'leaks') return x.hand.flags.length > 0;
    if (filter === 'big-pots') return x.hand.isBigPot;
    if (filter === 'ai') return Boolean(x.savedAI);
    if (filter === 'saved') return x.hand.isBookmarked;
    return true;
  });

  const renderHandCard = (entry: { key: string; hand: ReviewedHand; savedAI?: SavedLLMReview }) => {
    const { key, hand, savedAI } = entry;
    const isExpanded = expandedHandKey === key;
    const hasMajor = hand.flags.some(f => f.severity === 'major');
    const netClass = hand.heroNet > 0 ? 'plus' : hand.heroNet < 0 ? 'minus' : '';

    return (
      <div
        key={key}
        className={`review-hand-card ${hasMajor ? 'has-major-leak' : ''}`}
      >
        <div
          className="review-hand-header"
          onClick={() => setExpandedHandKey(isExpanded ? null : key)}
          role="button"
          tabIndex={0}
          onKeyDown={e => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              setExpandedHandKey(isExpanded ? null : key);
            }
          }}
        >
          <div className="review-hand-top-row">
            <div className="review-hand-id-group">
              {isExpanded ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
              <span className="review-hand-num">#{hand.handCount}</span>
              <span className="pos-badge-inline">{hand.heroPosition}</span>
              <span className="review-cards-inline">
                {hand.heroCards.map((c, idx) => (
                  <InlineCardPill key={idx} card={c} />
                ))}
              </span>
            </div>

            <div className="review-hand-right-group">
              <span className={`review-net-val ${netClass}`}>
                {hand.heroNet > 0 ? '+' : hand.heroNet < 0 ? '-' : ''}${Math.abs(hand.heroNet).toFixed(hand.heroNet % 1 === 0 ? 0 : 2)}
              </span>
              <button
                type="button"
                className={`review-bookmark-icon ${hand.isBookmarked ? 'is-saved' : ''}`}
                title={hand.isBookmarked ? 'Remove bookmark' : 'Bookmark hand'}
                onClick={e => {
                  e.stopPropagation();
                  onToggleBookmark(hand.handCount);
                }}
              >
                <Bookmark size={12} fill={hand.isBookmarked ? 'currentColor' : 'none'} />
              </button>
            </div>
          </div>

          {hand.finalBoard.length > 0 && (
            <div className="review-board-row">
              <span className="muted-small">Board:</span>
              <span className="review-cards-inline">
                {hand.finalBoard.map((c, idx) => (
                  <InlineCardPill key={idx} card={c} />
                ))}
              </span>
              <span className="muted-small">· Pot ${hand.finalPot.toFixed(0)}</span>
            </div>
          )}

          <div className="tag-row" style={{ marginTop: '5px' }}>
            {hand.flags.map((f, idx) => (
              <span
                key={idx}
                className={`review-flag-pill ${f.severity === 'major' ? 'flag-major' : 'flag-notable'}`}
              >
                {LEAK_LABELS[f.category]}
              </span>
            ))}
            {hand.isBigPot && (
              <span className="review-flag-pill flag-bigpot">Big Pot</span>
            )}
            {savedAI && (
              <span className="review-flag-pill flag-ai">
                AI ({savedAI.completedTurns.length} turn{savedAI.completedTurns.length === 1 ? '' : 's'})
              </span>
            )}
            {hand.isBookmarked && (
              <span className="review-flag-pill flag-saved">Saved</span>
            )}
          </div>
        </div>

        {isExpanded && (
          <div className="review-hand-details">
            {hand.flags.length > 0 && (
              <div className="review-flags-section">
                <div className="review-detail-label">Flagged Decision{hand.flags.length > 1 ? 's' : ''}</div>
                {hand.flags.map((f, idx) => (
                  <div key={idx} className={`review-flag-detail-box ${f.severity}`}>
                    <div className="review-flag-headline">
                      <span className="review-street-chip">{f.street.toUpperCase()}</span>
                      <span>{f.headline}</span>
                    </div>
                    <div className="review-flag-sub">{f.detail}</div>
                  </div>
                ))}
              </div>
            )}

            {hand.actionSummary.length > 0 && (
              <div className="review-replay-section">
                <div className="review-detail-label">Hand Summary</div>
                {hand.actionSummary.map((line, idx) => (
                  <div key={idx} className="review-replay-line">
                    {line}
                  </div>
                ))}
              </div>
            )}

            {hand.decisionSnapshots.length > 0 && (
              <button
                type="button"
                className="review-ai-launch-btn"
                onClick={() => onOpenAIReview(hand)}
              >
                <Sparkles size={13} />
                <span>
                  {savedAI
                    ? `View / Resume AI Coach (${savedAI.completedTurns.length} saved turn${savedAI.completedTurns.length === 1 ? '' : 's'})`
                    : `Open Multi-Turn AI Coach (${hand.decisionSnapshots.length} decision${hand.decisionSnapshots.length === 1 ? '' : 's'})`}
                </span>
              </button>
            )}
          </div>
        )}
      </div>
    );
  };

  return (
    <div className="live-stats-panel">
      {/* Top Toolbar with Quick Bookmark & Last-Hand AI Coach */}
      <div className="live-stats-toolbar">
        <span className="live-stats-mode-label">
          <TrendingUp size={14} style={{ color: 'var(--accent-gold)' }} />
          <span>Session Review</span>
        </span>
        <div style={{ display: 'flex', alignItems: 'center', gap: '5px' }}>
          {lastCompletedHand && lastCompletedHand.decisionSnapshots.length > 0 && (
            <button
              type="button"
              className="instinct-toggle-btn is-hidden"
              onClick={() => onOpenAIReview(lastCompletedHand)}
              title={`Open Multi-Turn AI Coach for Hand #${lastCompletedHand.handCount}`}
            >
              <Sparkles size={12} />
              <span>AI #{lastCompletedHand.handCount}</span>
            </button>
          )}
          {bookmarkTargetHand !== null && (
            <button
              type="button"
              className={`instinct-toggle-btn ${isTargetBookmarked ? 'is-hidden' : ''}`}
              onClick={() => onToggleBookmark(bookmarkTargetHand)}
              title={`Bookmark Hand #${bookmarkTargetHand} for review`}
            >
              <Bookmark size={12} fill={isTargetBookmarked ? 'currentColor' : 'none'} />
              <span>{isTargetBookmarked ? `Saved #${bookmarkTargetHand}` : `Save #${bookmarkTargetHand}`}</span>
            </button>
          )}
        </div>
      </div>

      <div className="live-stats-scroll">
        <div className="live-section-stack">
          {/* Discipline & Leak Summary Card */}
          <div className="spot-header-card">
            <div className="review-summary-metrics">
              <div className="review-metric-box">
                <span className="metric-eyebrow">Decisions</span>
                <span className="review-metric-val">{totalDecisionsEvaluated}</span>
              </div>
              <div className="review-metric-box">
                <span className="metric-eyebrow">Clean Play</span>
                <span
                  className="review-metric-val"
                  style={{
                    color:
                      cleanPct === null
                        ? 'var(--text-muted)'
                        : cleanPct >= 88
                          ? 'var(--accent-emerald)'
                          : cleanPct >= 75
                            ? 'var(--accent-gold)'
                            : 'var(--accent-rose)',
                  }}
                >
                  {cleanPct !== null ? `${cleanPct.toFixed(0)}%` : '—'}
                </span>
              </div>
              <div className="review-metric-box">
                <span className="metric-eyebrow">Flags</span>
                <span
                  className="review-metric-val"
                  style={{ color: totalLeaksFlagged > 0 ? 'var(--accent-rose)' : 'var(--accent-emerald)' }}
                >
                  {totalLeaksFlagged}
                </span>
              </div>
            </div>

            {topLeakEntries.length > 0 ? (
              <div className="review-patterns-list">
                <div className="review-detail-label" style={{ display: 'flex', alignItems: 'center', gap: '5px' }}>
                  <AlertTriangle size={12} style={{ color: 'var(--accent-gold)' }} />
                  <span>Recurring Session Leaks</span>
                </div>
                {topLeakEntries.map(([cat, count]) => (
                  <div key={cat} className="review-pattern-row">
                    <span>{LEAK_LABELS[cat]}</span>
                    <span className="review-pattern-count">{count}×</span>
                  </div>
                ))}
              </div>
            ) : totalDecisionsEvaluated > 0 ? (
              <div className="review-clean-banner">
                <CheckCircle2 size={14} style={{ color: 'var(--accent-emerald)', flexShrink: 0 }} />
                <span>No leaks flagged yet across {totalDecisionsEvaluated} Hero decisions.</span>
              </div>
            ) : (
              <div className="muted-small" style={{ textAlign: 'center', marginTop: '6px' }}>
                Play hands manually to track preflop range discipline, postflop EV edges, and big pots.
              </div>
            )}

            {vpipDriftAlerts.length > 0 && (
              <div className="review-drift-section">
                <div className="review-detail-label">Positional VPIP Drift</div>
                {vpipDriftAlerts.map(a => (
                  <div key={a.bucket} className="review-pattern-row">
                    <span>{a.label} ({a.handsDealt}h)</span>
                    <span style={{ color: a.direction === 'loose' ? 'var(--accent-rose)' : 'var(--accent-cyan)', fontWeight: 700 }}>
                      {a.actualVpip.toFixed(0)}% vs {a.targetVpip}% tgt
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Filter Pills */}
          <div className="review-filter-bar review-filter-bar-5">
            <button
              type="button"
              className={`review-filter-btn ${filter === 'all' ? 'active' : ''}`}
              onClick={() => setFilter('all')}
            >
              All ({mergedHands.length})
            </button>
            <button
              type="button"
              className={`review-filter-btn ${filter === 'ai' ? 'active' : ''}`}
              onClick={() => setFilter('ai')}
            >
              AI ({aiReviewedCount})
            </button>
            <button
              type="button"
              className={`review-filter-btn ${filter === 'leaks' ? 'active' : ''}`}
              onClick={() => setFilter('leaks')}
            >
              Leaks ({leaksHandsCount})
            </button>
            <button
              type="button"
              className={`review-filter-btn ${filter === 'big-pots' ? 'active' : ''}`}
              onClick={() => setFilter('big-pots')}
            >
              Big ({bigPotsCount})
            </button>
            <button
              type="button"
              className={`review-filter-btn ${filter === 'saved' ? 'active' : ''}`}
              onClick={() => setFilter('saved')}
            >
              Saved ({savedCount})
            </button>
          </div>

          {/* Notable Hands Feed */}
          {filteredHands.length > 0 ? (
            <div className="review-hands-list">
              {filteredHands.map(renderHandCard)}
            </div>
          ) : (
            <div className="compact-info-card" style={{ textAlign: 'center', padding: '16px 12px' }}>
              <Flame size={18} style={{ color: 'var(--text-muted)', marginBottom: '4px' }} />
              <div style={{ fontSize: '0.8rem', fontWeight: 600, color: 'var(--text-primary)', marginBottom: '4px' }}>
                No {filter === 'all' ? 'notable' : filter.replace('-', ' ')} hands yet
              </div>
              <div className="muted-small" style={{ lineHeight: 1.4 }}>
                Hands with preflop/postflop leaks, big swings (≥$24), or manual bookmarks appear here automatically.
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
