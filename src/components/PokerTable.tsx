import type React from 'react';
import { useMemo, useState } from 'react';
import { FastForward, ArrowUp, ChevronsUp, Zap, CornerUpRight, Sparkles, Pause, Play } from 'lucide-react';
import type { ActionEvent, BettingStreet, GameState } from '../poker/gameEngine';
import { getSeatPosition } from '../poker/gameEngine';
import type { OpponentRangeEstimate } from '../poker/rangeEstimator';
import { OpponentRangePopover } from './OpponentRangePopover';
import { PlayingCard } from './PlayingCard';

interface PokerTableProps {
  gameState: GameState;
  onAction: (action: 'fold' | 'call' | 'raise') => void;
  onStartHand: () => void;
  onFastForward: () => void;
  onOpenAIReview?: () => void;
  hasSavedAIReview?: boolean;
  opponentRanges: Record<number, OpponentRangeEstimate>;
  debugMode?: boolean;
  autoNextHand?: boolean;
  autoNextHandDelayMs?: number;
  autoNextRemainingMs?: number | null;
  autoNextPausedForHand?: boolean;
  onToggleAutoNextPause?: () => void;
}

type AggroTier = 'none' | 'bet' | 'raise' | 'rereaise' | 'cap';

interface SeatActionMeta {
  tier: AggroTier;
  pillLabel: string;
  bubbleTag: string;
  isCheckRaise: boolean;
  eventIndex: number;
}

interface LatestAggressor {
  seatIndex: number;
  shortName: string;
  position: string;
  tier: AggroTier;
  verb: string;
  targetBet: number;
  isCheckRaise: boolean;
  eventIndex: number;
}

const BETTING_STREETS = new Set<string>(['preflop', 'flop', 'turn', 'river']);

// Bet bubble coordinates positioned in the open felt lane between each seat and the center board
const betPositions = [
  { bottom: '25.5%', left: '50%', transform: 'translateX(-50%)' },  // Seat 0 (Hero)
  { bottom: '25%', left: '22%' },                                   // Seat 1
  { top: '50%', left: '15.5%', transform: 'translateY(-50%)' },     // Seat 2
  { top: '23%', left: '22%' },                                      // Seat 3
  { top: '19.5%', left: '50%', transform: 'translateX(-50%)' },     // Seat 4
  { top: '23%', right: '22%' },                                     // Seat 5
  { top: '50%', right: '15.5%', transform: 'translateY(-50%)' },    // Seat 6
  { bottom: '25%', right: '22%' },                                  // Seat 7
];

function classifyAggressiveEvent(ev: ActionEvent): {
  tier: AggroTier;
  shortTag: string;
  pillPrefix: string;
  verb: string;
} {
  const isPreflop = ev.street === 'preflop';
  if (ev.raisesCountAfter >= 4) {
    return { tier: 'cap', shortTag: 'CAP', pillPrefix: 'Cap', verb: 'capped to' };
  }
  if (ev.action === 'bet') {
    return { tier: 'bet', shortTag: 'BET', pillPrefix: 'Bet', verb: 'bet' };
  }
  if (ev.isCheckRaise) {
    return { tier: 'rereaise', shortTag: 'C/R', pillPrefix: 'C/R', verb: 'check-raised to' };
  }
  if (isPreflop) {
    if (ev.raisesCountAfter === 1) {
      return { tier: 'raise', shortTag: 'RAISE', pillPrefix: 'Raise', verb: 'raised to' };
    }
    if (ev.raisesCountAfter === 2) {
      return { tier: 'rereaise', shortTag: '3-BET', pillPrefix: '3-Bet', verb: '3-bet to' };
    }
    return { tier: 'rereaise', shortTag: '4-BET', pillPrefix: '4-Bet', verb: '4-bet to' };
  }
  // Postflop raise
  if (ev.raisesCountAfter === 2) {
    return { tier: 'raise', shortTag: 'RAISE', pillPrefix: 'Raise', verb: 'raised to' };
  }
  return { tier: 'rereaise', shortTag: '3-BET', pillPrefix: '3-Bet', verb: '3-bet to' };
}

const getActionStyleClass = (action: string, tier: AggroTier) => {
  if (tier === 'cap') return 'action-pill action-cap';
  if (tier === 'rereaise') return 'action-pill action-rereaise';
  if (tier === 'raise') return 'action-pill action-raise';
  if (tier === 'bet') return 'action-pill action-bet';

  const norm = action.toLowerCase();
  if (norm.startsWith('fold')) return 'action-pill action-fold';
  if (norm.startsWith('check')) return 'action-pill action-check';
  if (norm.startsWith('call') || norm.startsWith('sb') || norm.startsWith('bb')) return 'action-pill action-call';
  if (norm.startsWith('bet')) return 'action-pill action-bet';
  if (norm.startsWith('raise')) return 'action-pill action-raise';
  if (norm.startsWith('cap')) return 'action-pill action-cap';
  return 'action-pill';
};

const renderTierIcon = (tier: AggroTier, isCheckRaise: boolean, size = 11) => {
  if (tier === 'cap') return <Zap size={size} strokeWidth={2.5} />;
  if (isCheckRaise) return <CornerUpRight size={size} strokeWidth={2.5} />;
  if (tier === 'rereaise') return <ChevronsUp size={size} strokeWidth={2.5} />;
  if (tier === 'raise') return <ChevronsUp size={size} strokeWidth={2.3} />;
  if (tier === 'bet') return <ArrowUp size={size} strokeWidth={2.5} />;
  return null;
};

export const PokerTable: React.FC<PokerTableProps> = ({
  gameState,
  onAction,
  onStartHand,
  onFastForward,
  onOpenAIReview,
  hasSavedAIReview = false,
  opponentRanges,
  debugMode = false,
  autoNextHand = false,
  autoNextHandDelayMs = 2000,
  autoNextRemainingMs = null,
  autoNextPausedForHand = false,
  onToggleAutoNextPause,
}) => {
  const [hoveredSeatIdx, setHoveredSeatIdx] = useState<number | null>(null);

  const {
    players,
    communityCards,
    pot,
    rake,
    btnIndex,
    sbIndex,
    bbIndex,
    activePlayerIndex,
    currentStreet,
    currentBet,
    raisesCount,
    actionLog,
  } = gameState;

  const isHandActive = currentStreet !== 'complete';
  const isBettingStreet = BETTING_STREETS.has(currentStreet);
  const hero = players[0];
  const isHeroTurn = activePlayerIndex === 0 && isHandActive;

  // Derive per-seat aggression state and latest street aggressor from actionLog
  const streetActionSummary = useMemo<{
    seatMeta: Record<number, SeatActionMeta>;
    latestAggressor: LatestAggressor | null;
  }>(() => {
    const seatMeta: Record<number, SeatActionMeta> = {};
    let latestAggressor: LatestAggressor | null = null;

    if (!isBettingStreet) {
      return { seatMeta, latestAggressor };
    }

    const activeStreet = currentStreet as BettingStreet;
    for (let idx = 0; idx < actionLog.length; idx++) {
      const ev = actionLog[idx];
      if (ev.street !== activeStreet) continue;
      if (ev.action === 'bet' || ev.action === 'raise') {
        const cls = classifyAggressiveEvent(ev);
        const eventNewBet = ev.currentBetBefore - ev.facingToCall + ev.amount;

        seatMeta[ev.seatIndex] = {
          tier: cls.tier,
          pillLabel: `${cls.pillPrefix} $${eventNewBet}`,
          bubbleTag: cls.shortTag,
          isCheckRaise: ev.isCheckRaise,
          eventIndex: idx,
        };

        latestAggressor = {
          seatIndex: ev.seatIndex,
          shortName: ev.playerName.split(' ')[0],
          position: ev.position,
          tier: cls.tier,
          verb: cls.verb,
          targetBet: eventNewBet,
          isCheckRaise: ev.isCheckRaise,
          eventIndex: idx,
        };
      } else {
        // Player subsequently called, checked, or folded on this street
        seatMeta[ev.seatIndex] = {
          tier: 'none',
          pillLabel: '',
          bubbleTag: '',
          isCheckRaise: false,
          eventIndex: idx,
        };
      }
    }

    return { seatMeta, latestAggressor };
  }, [actionLog, currentStreet, isBettingStreet]);

  // Limits Bet sizes
  const isPreflopOrFlop = currentStreet === 'preflop' || currentStreet === 'flop';
  const limitBetSize = isPreflopOrFlop ? 4 : 8;
  const potBetUnit = isPreflopOrFlop ? 'SB' : 'BB';
  const potInBets = pot / limitBetSize;

  // Calculate Hero's Action Amounts
  const toCall = Math.max(0, currentBet - hero.currentStreetBet);
  const isCapped = raisesCount >= 4;
  const raiseAmount = currentBet === 0 ? limitBetSize : currentBet + limitBetSize;

  const isPlayerWinner = (playerIdx: number) => gameState.winners.includes(playerIdx);

  const hoveredEstimate =
    hoveredSeatIdx !== null && hoveredSeatIdx > 0
      ? opponentRanges[hoveredSeatIdx]
      : undefined;
  const showPopover = Boolean(hoveredEstimate && hoveredEstimate.hasActed);

  const { seatMeta, latestAggressor } = streetActionSummary;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%', gap: '0.85rem' }}>
      {/* Flat Stage Wrapper (hosts un-tilted hover range popover cleanly above 3D felt) */}
      <div className="table-stage">
        <div className="table-area">
          <div className="table-felt-ring" />

          {/* Center of Table (Board, Pot, Cap Pips, Aggression Cue) */}
          <div className="table-center">
            <div className="pot-header-row">
              <div className="pot-bubble">
                <span className="pot-label">POT</span>
                <span>${pot.toFixed(pot % 1 === 0 ? 0 : 2)}</span>
                {pot > 0 && (
                  <span className="pot-bets-unit">({potInBets.toFixed(1)} {potBetUnit})</span>
                )}
              </div>
              <div className="cap-meter" title={`4/8 Limit — ${raisesCount} of 4 raises on this street`}>
                <span className="cap-meter-limit">4/8</span>
                <div className="cap-pips">
                  {[1, 2, 3, 4].map(pip => (
                    <span
                      key={pip}
                      className={`cap-pip ${pip <= raisesCount ? (raisesCount >= 4 ? 'pip-cap' : pip === 1 ? 'pip-bet' : 'pip-raise') : ''}`}
                    />
                  ))}
                </div>
                <span className={`cap-count ${raisesCount >= 4 ? 'is-capped' : ''}`}>
                  {raisesCount >= 4 ? 'CAP' : `${raisesCount}/4`}
                </span>
              </div>
            </div>

            <div className="board-row">
              {communityCards.length >= 1 ? <PlayingCard card={communityCards[0]} variant="board" /> : <div className="board-card-placeholder">F1</div>}
              {communityCards.length >= 2 ? <PlayingCard card={communityCards[1]} variant="board" /> : <div className="board-card-placeholder">F2</div>}
              {communityCards.length >= 3 ? <PlayingCard card={communityCards[2]} variant="board" /> : <div className="board-card-placeholder">F3</div>}
              {communityCards.length >= 4 ? <PlayingCard card={communityCards[3]} variant="board" /> : <div className="board-card-placeholder">T</div>}
              {communityCards.length >= 5 ? <PlayingCard card={communityCards[4]} variant="board" /> : <div className="board-card-placeholder">R</div>}
            </div>

            {/* Compact Street Aggression / Status Callout */}
            <div className="center-status-strip">
              {isBettingStreet && latestAggressor ? (
                <div
                  key={`aggro-${latestAggressor.eventIndex}`}
                  className={`aggro-ticker aggro-ticker-${latestAggressor.tier}`}
                >
                  {renderTierIcon(latestAggressor.tier, latestAggressor.isCheckRaise, 11)}
                  <span>
                    <strong>{latestAggressor.shortName}</strong> ({latestAggressor.position}) {latestAggressor.verb} <strong>${latestAggressor.targetBet}</strong>
                  </span>
                </div>
              ) : !isHandActive && autoNextRemainingMs !== null ? (
                <span className="auto-next-status-pill">
                  {rake > 0 ? `Rake: $${rake.toFixed(2)} • ` : ''}
                  Next hand in {(autoNextRemainingMs / 1000).toFixed(1)}s
                </span>
              ) : rake > 0 ? (
                <span className="rake-info">Rake: ${rake.toFixed(2)}</span>
              ) : (
                <span className="street-idle-label">
                  {isBettingStreet
                    ? `${currentStreet.toUpperCase()} • ${currentBet > 0 ? `To call $${currentBet}` : 'No bet yet'}`
                    : gameState.handCount === 0
                      ? `Starting seat: ${getSeatPosition(0, btnIndex)} • Ready to deal`
                      : 'Ready for next hand'}
                </span>
              )}
            </div>
          </div>

          {/* Bet Bubbles */}
          {players.map((p, idx) => {
            if (!p.isActive || p.currentStreetBet === 0) return null;
            const pos = betPositions[idx];
            const meta = seatMeta[idx];
            const tier: AggroTier = meta?.tier ?? 'none';
            const isLeadAggressor = Boolean(latestAggressor && latestAggressor.seatIndex === idx && tier !== 'none');
            const bubbleClass = [
              'table-bet-bubble',
              tier !== 'none' ? `bet-tier-${tier}` : 'bet-tier-passive',
              isLeadAggressor ? 'bet-lead-aggressor' : '',
            ]
              .filter(Boolean)
              .join(' ');

            return (
              <div
                key={`bet-${p.id}-${tier !== 'none' ? meta?.eventIndex : 'p'}`}
                className={bubbleClass}
                style={{
                  position: 'absolute',
                  ...pos,
                  zIndex: isLeadAggressor ? 6 : 4,
                  pointerEvents: 'none',
                }}
              >
                {tier !== 'none' && (
                  <span className="bet-action-tag">
                    {renderTierIcon(tier, Boolean(meta?.isCheckRaise), 10)}
                    <span>{meta?.bubbleTag}</span>
                  </span>
                )}
                <span className="bet-amount-val">${p.currentStreetBet}</span>
              </div>
            );
          })}

          {/* Player Seats */}
          <div className="seats-container">
            {players.map((p, idx) => {
              const isTurn = activePlayerIndex === idx && isHandActive;
              const isWinner = isPlayerWinner(idx);
              const seatPos = getSeatPosition(idx, btnIndex);
              const oppRange = !p.isHero ? opponentRanges[p.id] : undefined;
              const hasHoverRange = Boolean(oppRange && oppRange.hasActed);
              const meta = seatMeta[idx];
              const tier: AggroTier = isBettingStreet ? (meta?.tier ?? 'none') : 'none';
              const isLeadAggressor = Boolean(isBettingStreet && latestAggressor && latestAggressor.seatIndex === idx && tier !== 'none');
              const displayAction = tier !== 'none' && meta?.pillLabel ? meta.pillLabel : p.lastAction;

              const cardsRevealed = Boolean(p.showCards || (debugMode && !hero.isActive));
              const cardVariant = p.isHero ? 'hero' : cardsRevealed ? 'showdown' : 'opponent';

              const seatClasses = [
                'seat',
                `seat-${idx}`,
                isTurn ? 'active-turn' : '',
                isWinner ? 'winner-highlight' : '',
                !p.isActive && isHandActive ? 'folded' : '',
                hasHoverRange ? 'has-range-hover' : '',
                !p.isHero && cardsRevealed && p.isActive ? 'seat-cards-revealed' : '',
                tier !== 'none' && !isWinner ? `seat-aggro-${tier}` : '',
                isLeadAggressor && !isWinner ? 'seat-lead-aggressor' : '',
              ]
                .filter(Boolean)
                .join(' ');

              return (
                <div
                  key={p.id}
                  className={seatClasses}
                  onMouseEnter={() => {
                    if (!p.isHero) setHoveredSeatIdx(idx);
                  }}
                  onMouseLeave={() => {
                    setHoveredSeatIdx(prev => (prev === idx ? null : prev));
                  }}
                >
                  {/* Expanding pulse flash when this seat makes a bet/raise/cap */}
                  {tier !== 'none' && meta && (
                    <span
                      key={`flash-${meta.eventIndex}`}
                      className={`seat-aggro-flash flash-${tier}`}
                      aria-hidden="true"
                    />
                  )}

                  {/* Dealer Button Badge */}
                  {btnIndex === idx && <div className="badge-dealer">D</div>}

                  {/* Small/Big Blind Badge */}
                  {sbIndex === idx && <div className="badge-blind" style={{ backgroundColor: 'var(--accent-blue)' }}>SB</div>}
                  {bbIndex === idx && <div className="badge-blind" style={{ backgroundColor: 'var(--accent-rose)' }}>BB</div>}

                  <div className="seat-header-row">
                    <span className="seat-name" title={p.name}>{p.name.split(' ')[0]}</span>
                    <span className={`seat-pos-badge pos-${seatPos.toLowerCase().replace('+', 'p')}`}>
                      {seatPos}
                    </span>
                  </div>
                  <span className="seat-chips">${p.chips.toFixed(2)}</span>

                  {/* Cards rendering */}
                  {p.isActive && p.holeCards.length === 2 && (
                    <div className={`cards-row ${p.isHero ? 'hero-cards-row' : ''}`}>
                      <PlayingCard card={p.holeCards[0]} faceDown={!cardsRevealed} variant={cardVariant} />
                      <PlayingCard card={p.holeCards[1]} faceDown={!cardsRevealed} variant={cardVariant} />
                    </div>
                  )}

                  {/* Last action pill */}
                  {displayAction && (
                    <div className={getActionStyleClass(displayAction, tier)}>
                      {tier !== 'none' && renderTierIcon(tier, Boolean(meta?.isCheckRaise), 10)}
                      <span>{displayAction}</span>
                    </div>
                  )}

                  {/* Evaluated Hand Name at Showdown */}
                  {p.handEvaluation && isWinner && (
                    <div style={{ fontSize: '0.6rem', color: 'var(--accent-gold)', fontWeight: 'bold', textAlign: 'center', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                      {p.handEvaluation.name}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>

        {/* Un-tilted Hover Range Self-Check Popover */}
        {showPopover && hoveredEstimate && hoveredSeatIdx !== null && (
          <OpponentRangePopover
            estimate={hoveredEstimate}
            debugMode={debugMode}
            archetypeStyle={players[hoveredSeatIdx]?.profile.style}
            anchorClass={`popover-seat-${hoveredSeatIdx}`}
          />
        )}
      </div>

      {/* Action Console Area */}
      <div className="console-area">
        {isHandActive ? (
          isHeroTurn ? (
            <div className="action-buttons">
              <button
                className="btn btn-fold"
                onClick={() => onAction('fold')}
                disabled={toCall === 0}
              >
                <span>Fold</span>
                <span className="btn-subtext">Give up cards</span>
              </button>

              <button
                className="btn btn-call"
                onClick={() => onAction('call')}
              >
                <span>{toCall === 0 ? 'Check' : 'Call'}</span>
                <span className="btn-subtext">
                  {toCall === 0 ? 'Free' : `$${toCall}`}
                </span>
              </button>

              <button
                className="btn btn-raise"
                onClick={() => onAction('raise')}
                disabled={isCapped}
              >
                <span>{currentBet === 0 ? 'Bet' : 'Raise'}</span>
                <span className="btn-subtext">
                  {isCapped ? 'Capped' : currentBet === 0 ? `$${limitBetSize}` : `to $${raiseAmount}`}
                </span>
              </button>
            </div>
          ) : (
            <div className="table-status-bar">
              <span>
                {activePlayerIndex !== -1
                  ? `Waiting for ${players[activePlayerIndex].name} to act...`
                  : 'Dealing next street...'}
              </span>
              {!hero.isActive && (
                <button
                  type="button"
                  className="btn-fast-forward"
                  onClick={onFastForward}
                >
                  <FastForward size={14} />
                  <span>Fast-Forward Hand</span>
                </button>
              )}
            </div>
          )
        ) : (
          <div style={{ display: 'flex', gap: '10px' }}>
            <button
              className={`btn btn-primary ${autoNextRemainingMs !== null ? 'btn-auto-countdown' : ''}`}
              onClick={onStartHand}
              style={{ flex: 2 }}
            >
              <span>Start New Hand</span>
              {autoNextRemainingMs !== null ? (
                <span className="btn-subtext">
                  Auto-starting in {(autoNextRemainingMs / 1000).toFixed(1)}s (click to deal now)
                </span>
              ) : autoNextHand && gameState.handCount > 0 && autoNextPausedForHand ? (
                <span className="btn-subtext">Auto-start paused for this hand</span>
              ) : autoNextHand && gameState.handCount === 0 ? (
                <span className="btn-subtext">
                  Auto-start ON ({(autoNextHandDelayMs / 1000).toFixed(1)}s after each hand)
                </span>
              ) : null}
              {autoNextRemainingMs !== null && autoNextHandDelayMs > 0 && (
                <span
                  className="btn-countdown-bar"
                  style={{
                    width: `${Math.max(0, Math.min(100, (autoNextRemainingMs / autoNextHandDelayMs) * 100))}%`,
                  }}
                />
              )}
            </button>
            {autoNextHand && gameState.handCount > 0 && onToggleAutoNextPause && (
              <button
                type="button"
                className="btn btn-auto-pause"
                onClick={onToggleAutoNextPause}
                title={autoNextPausedForHand ? 'Resume auto-start countdown' : 'Pause auto-start for this hand'}
              >
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: '5px' }}>
                  {autoNextPausedForHand ? <Play size={14} /> : <Pause size={14} />}
                  <span>{autoNextPausedForHand ? 'Resume' : 'Pause'}</span>
                </span>
                <span className="btn-subtext">
                  {autoNextPausedForHand ? 'Auto-deal' : 'Hold hand'}
                </span>
              </button>
            )}
            {onOpenAIReview && (
              <button
                type="button"
                className="btn btn-ai-review"
                onClick={onOpenAIReview}
                style={{ flex: 1 }}
              >
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
                  <Sparkles size={15} />
                  <span>{hasSavedAIReview ? 'View AI Review' : 'AI Hand Review'}</span>
                </span>
                <span className="btn-subtext">
                  {hasSavedAIReview ? 'Resume saved analysis' : 'Multi-turn +EV coach'}
                </span>
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  );
};
