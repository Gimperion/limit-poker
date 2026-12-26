import type React from 'react';
import { useMemo, useState } from 'react';
import { Eye, EyeOff, Grid, Sliders, RotateCcw, Sparkles, Target, Layers } from 'lucide-react';
import type { GameState, PositionBucket, PositionName } from '../poker/gameEngine';
import { getSeatPosition, getPositionBucket } from '../poker/gameEngine';
import type { HeroPreflopTargets } from '../poker/preflopModel';
import {
  DEFAULT_PREFLOP_TARGETS,
  evaluatePreflopSpot,
  RANK_CHARS,
} from '../poker/preflopModel';
import type { OpponentRangeEstimate } from '../poker/rangeEstimator';
import { calculateRangeWeightedEquity, calculatePotOddsAndOuts } from '../poker/equity';
import type { HeroSessionStats } from '../poker/sessionMemory';

interface LiveStatsPanelProps {
  gameState: GameState;
  opponentRanges: Record<number, OpponentRangeEstimate>;
  heroTargets: HeroPreflopTargets;
  onUpdateTargets: (next: HeroPreflopTargets) => void;
  heroStats: HeroSessionStats;
}

const BUCKET_LABELS: Record<PositionBucket, string> = {
  early: 'Early (UTG/UTG+1)',
  mid: 'Mid (MP1/MP2)',
  late: 'Late (CO/BTN)',
  blinds: 'Blinds (SB/BB)',
};

const BUCKET_SHORT: Record<PositionBucket, string> = {
  early: 'Early',
  mid: 'Mid',
  late: 'Late',
  blinds: 'Blinds',
};

export const LiveStatsPanel: React.FC<LiveStatsPanelProps> = ({
  gameState,
  opponentRanges,
  heroTargets,
  onUpdateTargets,
  heroStats,
}) => {
  const [hidden, setHidden] = useState<boolean>(false);
  const [showGrid, setShowGrid] = useState<boolean>(false);
  const [showTargetSliders, setShowTargetSliders] = useState<boolean>(false);

  const hero = gameState.players[0];
  const isHandActive = gameState.currentStreet !== 'complete';
  const heroPosition = getSeatPosition(0, gameState.btnIndex);
  const heroBucket = getPositionBucket(heroPosition);
  const toCall = Math.max(0, gameState.currentBet - hero.currentStreetBet);

  // Derive live preflop context for Hero
  const preflopSpot = useMemo(() => {
    if (gameState.currentStreet !== 'preflop' || hero.holeCards.length !== 2 || !hero.isActive) {
      return null;
    }

    const entered = new Set<number>();
    const raised = new Set<number>();
    let lastRaiserPos: PositionName | null = null;
    let numRaises = 0;

    for (const ev of gameState.actionLog) {
      if (ev.street !== 'preflop') continue;
      if (ev.action === 'raise' || ev.action === 'bet') {
        numRaises++;
        if (ev.seatIndex !== 0) {
          entered.add(ev.seatIndex);
          raised.add(ev.seatIndex);
          lastRaiserPos = ev.position;
        }
      } else if (ev.action === 'call' && ev.seatIndex !== 0) {
        entered.add(ev.seatIndex);
      }
    }

    let numLimpers = 0;
    for (const seat of entered) {
      if (!raised.has(seat)) numLimpers++;
    }

    return evaluatePreflopSpot({
      heroCards: hero.holeCards,
      position: heroPosition,
      positionBucket: heroBucket,
      numLimpers,
      numRaises,
      raiserPosition: lastRaiserPos,
      potSize: gameState.pot,
      toCall,
      alreadyInvested: hero.currentStreetBet,
      heroTargets,
    });
  }, [
    gameState.currentStreet,
    gameState.actionLog,
    gameState.pot,
    hero.holeCards,
    hero.isActive,
    hero.currentStreetBet,
    heroPosition,
    heroBucket,
    toCall,
    heroTargets,
  ]);

  // Active postflop opponents' preflop ranges
  const activeOppIdsKey = gameState.players
    .filter(p => !p.isHero && p.isActive)
    .map(p => p.id)
    .join(',');

  const postFlopEquity = useMemo(() => {
    const isPostFlop =
      gameState.currentStreet === 'flop' ||
      gameState.currentStreet === 'turn' ||
      gameState.currentStreet === 'river';
    if (!isPostFlop || !hero.isActive || hero.holeCards.length !== 2 || gameState.communityCards.length < 3) {
      return null;
    }

    const activeRanges = gameState.players
      .filter(p => !p.isHero && p.isActive)
      .map(p => opponentRanges[p.id])
      .filter((r): r is OpponentRangeEstimate => Boolean(r));

    const eq = calculateRangeWeightedEquity(
      hero.holeCards,
      gameState.communityCards,
      activeRanges,
      1500
    );

    return {
      ...eq,
      opponentCount: activeRanges.length,
    };
    // Recompute only when hand, board, or active opponent set changes (not on every bet)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [gameState.handCount, gameState.currentStreet, gameState.communityCards.length, activeOppIdsKey, hero.isActive]);

  const postFlopReport = useMemo(() => {
    if (!postFlopEquity) return null;
    const street = gameState.currentStreet as 'flop' | 'turn' | 'river';
    return calculatePotOddsAndOuts(
      hero.holeCards,
      gameState.communityCards,
      gameState.pot,
      toCall,
      street,
      postFlopEquity.equity
    );
  }, [postFlopEquity, gameState.currentStreet, gameState.communityCards, gameState.pot, toCall, hero.holeCards]);

  // Session VPIP impact preview for Hero's current position bucket
  const bucketStats = heroStats.byBucket[heroBucket];
  const currentBucketVpip = bucketStats.handsDealt > 0
    ? (bucketStats.vpipCount / bucketStats.handsDealt) * 100
    : null;
  const vpipIfPlayed = ((bucketStats.vpipCount + 1) / (bucketStats.handsDealt + 1)) * 100;
  const vpipIfFolded = (bucketStats.vpipCount / (bucketStats.handsDealt + 1)) * 100;

  const handleSliderChange = (bucket: PositionBucket, field: 'vpip' | 'pfr', value: number) => {
    const prev = heroTargets[bucket];
    const nextVpip = field === 'vpip' ? value : Math.max(prev.vpip, value);
    const nextPfr = field === 'pfr' ? Math.min(value, nextVpip) : Math.min(prev.pfr, nextVpip);
    onUpdateTargets({
      ...heroTargets,
      [bucket]: { vpip: nextVpip, pfr: nextPfr },
    });
  };

  const verdictClass = (v: string) => {
    if (v === 'In Range' || v === '+EV Call' || v === 'Free Check') return 'verdict-good';
    if (v === 'Borderline' || v === 'Marginal') return 'verdict-warn';
    return 'verdict-bad';
  };

  return (
    <div className="live-stats-panel">
      {/* Top Bar: Hide / Reveal Instinct Check Toggle */}
      <div className="live-stats-toolbar">
        <span className="live-stats-mode-label">
          <Sparkles size={14} style={{ color: 'var(--accent-cyan)' }} />
          <span>
            {!isHandActive
              ? 'Between Hands'
              : !hero.isActive
                ? 'Hero Folded'
                : gameState.currentStreet === 'preflop'
                  ? 'Preflop Spot Math'
                  : `${gameState.currentStreet.toUpperCase()} Equity & Odds`}
          </span>
        </span>
        <button
          type="button"
          className={`instinct-toggle-btn ${hidden ? 'is-hidden' : ''}`}
          onClick={() => setHidden(!hidden)}
          title="Hide live math while making your decision, then reveal to check your instincts"
        >
          {hidden ? <Eye size={13} /> : <EyeOff size={13} />}
          <span>{hidden ? 'Reveal' : 'Hide'}</span>
        </button>
      </div>

      {/* Main Content Area */}
      <div className="live-stats-scroll">
        {hidden ? (
          <div className="instinct-mask-card">
            <EyeOff size={24} style={{ color: 'var(--text-muted)' }} />
            <div className="instinct-mask-title">Live Math Hidden</div>
            <p className="instinct-mask-desc">
              Make your read first — estimate your range percentile, equity, and pot odds — then click <strong>Reveal</strong> to verify.
            </p>
            <button
              type="button"
              className="btn btn-call"
              style={{ width: 'auto', padding: '6px 14px', fontSize: '0.8rem' }}
              onClick={() => setHidden(false)}
            >
              Reveal Spot Analysis
            </button>
          </div>
        ) : preflopSpot ? (
          /* ======================== PREFLOP MODE ======================== */
          <div className="live-section-stack">
            <div className="spot-header-card">
              <div className="spot-header-top">
                <span className="spot-label-text">{preflopSpot.spotLabel}</span>
                <span className="hero-hand-pill">{preflopSpot.handKey}</span>
              </div>

              <div className="spot-primary-row">
                <div className="spot-metric-block">
                  <span className="metric-eyebrow">Spot Rank (Context)</span>
                  <span className="metric-big">Top {preflopSpot.contextPercentile.toFixed(1)}%</span>
                  <span className="metric-sub">
                    Base: {preflopSpot.basePercentile.toFixed(1)}%
                    {Math.abs(preflopSpot.percentileDelta) >= 2 && (
                      <span className={preflopSpot.percentileDelta < 0 ? 'delta-up' : 'delta-down'}>
                        {' '}({preflopSpot.percentileDelta < 0 ? '▲' : '▼'} {Math.abs(preflopSpot.percentileDelta).toFixed(1)}%)
                      </span>
                    )}
                  </span>
                </div>

                <div className="spot-verdict-block">
                  <span className={`verdict-pill ${verdictClass(preflopSpot.verdict)}`}>
                    {preflopSpot.verdict}
                  </span>
                  <span className="rec-action-text">
                    Lean: <strong>{preflopSpot.recommendedAction}</strong>
                  </span>
                </div>
              </div>

              {/* Target Comparison Bar */}
              <div className="target-bar-wrap">
                <div className="target-bar-labels">
                  <span>Raise ≤ {preflopSpot.effectiveTargetPfr}%</span>
                  <span>Play ≤ {preflopSpot.effectiveTargetVpip}%</span>
                </div>
                <div className="target-bar-track">
                  <div
                    className="target-bar-pfr"
                    style={{ width: `${Math.min(100, preflopSpot.effectiveTargetPfr)}%` }}
                  />
                  <div
                    className="target-bar-vpip"
                    style={{
                      left: `${Math.min(100, preflopSpot.effectiveTargetPfr)}%`,
                      width: `${Math.max(0, Math.min(100, preflopSpot.effectiveTargetVpip) - Math.min(100, preflopSpot.effectiveTargetPfr))}%`,
                    }}
                  />
                  <div
                    className="target-bar-marker"
                    style={{ left: `${Math.min(99, preflopSpot.contextPercentile)}%` }}
                    title={`Your hand: Top ${preflopSpot.contextPercentile.toFixed(1)}%`}
                  />
                </div>
              </div>

              {preflopSpot.reasonTags.length > 0 && (
                <div className="tag-row">
                  {preflopSpot.reasonTags.map((tag, i) => (
                    <span key={i} className="reason-tag">{tag}</span>
                  ))}
                </div>
              )}
            </div>

            {/* Session VPIP Impact Preview */}
            <div className="compact-info-card">
              <div className="compact-card-header">
                <Target size={13} style={{ color: 'var(--accent-blue)' }} />
                <span>{BUCKET_SHORT[heroBucket]} Session VPIP Impact</span>
              </div>
              <div className="vpip-impact-row">
                <span>
                  Now: <strong>{currentBucketVpip !== null ? `${currentBucketVpip.toFixed(0)}%` : '—'}</strong>
                  <span className="muted-small"> ({bucketStats.handsDealt}h)</span>
                </span>
                <span className="muted-small">
                  Play → <strong style={{ color: 'var(--accent-emerald)' }}>{vpipIfPlayed.toFixed(0)}%</strong>
                  {' · '}
                  Fold → <strong style={{ color: 'var(--text-secondary)' }}>{vpipIfFolded.toFixed(0)}%</strong>
                </span>
              </div>
            </div>

            {/* Collapsible Dynamic 13x13 Grid */}
            <div className="collapsible-card">
              <button
                type="button"
                className="collapsible-trigger"
                onClick={() => setShowGrid(!showGrid)}
              >
                <span style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                  <Grid size={13} style={{ color: 'var(--accent-cyan)' }} />
                  Dynamic 13×13 Spot Range
                </span>
                <span className="muted-small">{showGrid ? 'Hide' : 'Show'}</span>
              </button>

              {showGrid && (
                <div className="dynamic-grid-body">
                  <div className="preflop-13x13-grid">
                    {preflopSpot.grid.map((row, rIdx) =>
                      row.map((cell, cIdx) => (
                        <div
                          key={`${rIdx}-${cIdx}`}
                          className={`grid-cell cell-${cell.action} ${cell.isHero ? 'cell-hero' : ''}`}
                          title={`${cell.key} — Top ${cell.percentile.toFixed(1)}% (${cell.action})`}
                        >
                          {rIdx === cIdx ? `${RANK_CHARS[rIdx]}${RANK_CHARS[cIdx]}` : cell.key.slice(0, 2)}
                        </div>
                      ))
                    )}
                  </div>
                  <div className="grid-legend">
                    <span><i className="dot dot-raise" /> Raise</span>
                    <span><i className="dot dot-call" /> Call</span>
                    <span><i className="dot dot-borderline" /> Borderline</span>
                    <span><i className="dot dot-fold" /> Fold</span>
                  </div>
                </div>
              )}
            </div>
          </div>
        ) : postFlopEquity && postFlopReport ? (
          /* ======================== POST-FLOP MODE ======================== */
          <div className="live-section-stack">
            {/* Chance to Win Headline */}
            <div className="spot-header-card">
              <div className="spot-header-top">
                <span className="spot-label-text">
                  Chance to Win vs {postFlopEquity.opponentCount} Range{postFlopEquity.opponentCount === 1 ? '' : 's'}
                </span>
                <span className={`verdict-pill ${verdictClass(postFlopReport.callVerdict)}`}>
                  {postFlopReport.callVerdict}
                </span>
              </div>

              <div className="equity-headline-row">
                <div className="equity-big-value">{postFlopEquity.equity.toFixed(1)}%</div>
                <div className="equity-sub-col">
                  <span>Win: <strong>{postFlopEquity.winPct.toFixed(1)}%</strong></span>
                  <span>Tie: <strong>{postFlopEquity.tiePct.toFixed(1)}%</strong></span>
                  <span className="muted-small">1,500 range sims</span>
                </div>
              </div>

              <div className="equity-bar-track">
                <div
                  className="equity-bar-fill"
                  style={{ width: `${Math.min(100, postFlopEquity.equity)}%` }}
                />
                {postFlopReport.toCall > 0 && (
                  <div
                    className="equity-req-marker"
                    style={{ left: `${Math.min(99, postFlopReport.requiredEquity)}%` }}
                    title={`Required equity: ${postFlopReport.requiredEquity.toFixed(1)}%`}
                  />
                )}
              </div>
            </div>

            {/* Pot Odds & Call Math */}
            <div className="compact-info-card">
              <div className="compact-card-header">
                <Target size={13} style={{ color: 'var(--accent-gold)' }} />
                <span>Pot Odds &amp; EV Math</span>
              </div>
              <div className="math-grid-2x2">
                <div className="math-cell">
                  <span className="metric-eyebrow">Pot Size</span>
                  <span className="math-val">
                    ${postFlopReport.pot.toFixed(0)} <span className="muted-small">({postFlopReport.potInBets.toFixed(1)} {postFlopReport.potUnitLabel})</span>
                  </span>
                </div>
                <div className="math-cell">
                  <span className="metric-eyebrow">To Call</span>
                  <span className="math-val">
                    {postFlopReport.toCall === 0 ? 'Check ($0)' : `$${postFlopReport.toCall}`}
                  </span>
                </div>
                <div className="math-cell">
                  <span className="metric-eyebrow">Pot Odds / Req. Eq</span>
                  <span className="math-val">
                    {postFlopReport.toCall === 0
                      ? 'Free (0%)'
                      : `${postFlopReport.potOddsRatio.toFixed(1)}:1 (${postFlopReport.requiredEquity.toFixed(1)}%)`}
                  </span>
                </div>
                <div className="math-cell">
                  <span className="metric-eyebrow">Equity Edge</span>
                  <span
                    className="math-val"
                    style={{
                      color:
                        postFlopReport.toCall === 0 || postFlopReport.evEdge >= 3
                          ? 'var(--accent-emerald)'
                          : postFlopReport.evEdge >= -3
                            ? 'var(--accent-gold)'
                            : 'var(--accent-rose)',
                    }}
                  >
                    {postFlopReport.toCall === 0
                      ? 'Free Card'
                      : `${postFlopReport.evEdge >= 0 ? '+' : ''}${postFlopReport.evEdge.toFixed(1)}%`}
                  </span>
                </div>
              </div>
            </div>

            {/* Hand & Board Texture Badges */}
            <div className="compact-info-card">
              <div className="compact-card-header">
                <Layers size={13} style={{ color: 'var(--accent-cyan)' }} />
                <span>Hand &amp; Board Texture</span>
              </div>
              <div className="tag-row" style={{ marginBottom: '6px' }}>
                <span className="hand-badge-primary">{postFlopReport.analysis.madeLabel}</span>
                {postFlopReport.analysis.draws.drawLabels.map((lbl, i) => (
                  <span key={i} className="draw-badge">{lbl}</span>
                ))}
              </div>
              <div className="tag-row">
                {postFlopReport.analysis.boardTexture.badges.map((b, i) => (
                  <span key={i} className="texture-badge">{b}</span>
                ))}
              </div>
            </div>

            {/* Outs Breakdown (Flop & Turn only) */}
            {gameState.currentStreet !== 'river' && (
              <div className="compact-info-card">
                <div className="compact-card-header">
                  <Sparkles size={13} style={{ color: 'var(--accent-emerald)' }} />
                  <span>Outs Breakdown</span>
                </div>
                <div className="outs-row">
                  <div className="outs-stat">
                    <span className="metric-eyebrow">Clean</span>
                    <strong style={{ color: 'var(--accent-emerald)' }}>{postFlopReport.cleanOuts}</strong>
                  </div>
                  <div className="outs-stat">
                    <span className="metric-eyebrow">Dirty</span>
                    <strong style={{ color: 'var(--accent-gold)' }}>{postFlopReport.dirtyOuts}</strong>
                  </div>
                  <div className="outs-stat">
                    <span className="metric-eyebrow">Next Card</span>
                    <strong>{postFlopReport.nextCardHitPct.toFixed(1)}%</strong>
                  </div>
                  {gameState.currentStreet === 'flop' && (
                    <div className="outs-stat">
                      <span className="metric-eyebrow">By River</span>
                      <strong style={{ color: 'var(--accent-cyan)' }}>{postFlopReport.byRiverHitPct.toFixed(1)}%</strong>
                    </div>
                  )}
                </div>
              </div>
            )}
          </div>
        ) : (
          /* ======================== IDLE / FOLDED STATE ======================== */
          <div className="compact-info-card" style={{ textAlign: 'center', padding: '16px 12px' }}>
            <div style={{ fontSize: '0.85rem', fontWeight: 600, color: 'var(--text-primary)', marginBottom: '4px' }}>
              {!isHandActive ? 'Ready for Next Hand' : 'Hand in Progress (Hero Folded)'}
            </div>
            <div style={{ fontSize: '0.75rem', color: 'var(--text-secondary)', lineHeight: 1.4 }}>
              {!isHandActive
                ? 'Start a new hand to see live preflop VPIP range framing and postflop range-weighted equity.'
                : 'Hover any opponent seat to check their preflop range, or click Fast-Forward Hand below the table.'}
            </div>
          </div>
        )}

        {/* Always-accessible Collapsible 4-Bucket Position Target Sliders */}
        <div className="collapsible-card" style={{ marginTop: '10px' }}>
          <button
            type="button"
            className="collapsible-trigger"
            onClick={() => setShowTargetSliders(!showTargetSliders)}
          >
            <span style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
              <Sliders size={13} style={{ color: 'var(--accent-blue)' }} />
              Preflop Position Targets
            </span>
            <span className="muted-small">{showTargetSliders ? 'Hide' : 'Edit'}</span>
          </button>

          {showTargetSliders && (
            <div className="targets-editor">
              {(['early', 'mid', 'late', 'blinds'] as PositionBucket[]).map(bucket => (
                <div key={bucket} className="target-bucket-group">
                  <div className="target-bucket-title">
                    <span>{BUCKET_LABELS[bucket]}</span>
                    <span className="mono-small">
                      VPIP {heroTargets[bucket].vpip}% / PFR {heroTargets[bucket].pfr}%
                    </span>
                  </div>
                  <div className="dual-slider-row">
                    <label className="mini-slider-label">
                      <span>VPIP</span>
                      <input
                        type="range"
                        min={6}
                        max={65}
                        step={1}
                        value={heroTargets[bucket].vpip}
                        onChange={e => handleSliderChange(bucket, 'vpip', Number(e.target.value))}
                        className="slider"
                      />
                    </label>
                    <label className="mini-slider-label">
                      <span>PFR</span>
                      <input
                        type="range"
                        min={3}
                        max={heroTargets[bucket].vpip}
                        step={1}
                        value={heroTargets[bucket].pfr}
                        onChange={e => handleSliderChange(bucket, 'pfr', Number(e.target.value))}
                        className="slider"
                      />
                    </label>
                  </div>
                </div>
              ))}
              <button
                type="button"
                className="reset-targets-btn"
                onClick={() => onUpdateTargets({ ...DEFAULT_PREFLOP_TARGETS })}
              >
                <RotateCcw size={12} />
                <span>Reset 4/8 Limit Defaults</span>
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
