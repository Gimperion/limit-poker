import type React from 'react';
import { useState } from 'react';
import { FastForward } from 'lucide-react';
import type { GameState } from '../poker/gameEngine';
import { getSeatPosition } from '../poker/gameEngine';
import type { Card } from '../poker/deck';
import type { OpponentRangeEstimate } from '../poker/rangeEstimator';
import { OpponentRangePopover } from './OpponentRangePopover';

interface PokerTableProps {
  gameState: GameState;
  onAction: (action: 'fold' | 'call' | 'raise') => void;
  onStartHand: () => void;
  onFastForward: () => void;
  opponentRanges: Record<number, OpponentRangeEstimate>;
  debugMode?: boolean;
}

const betPositions = [
  { bottom: '15%', left: '50%', transform: 'translateX(-50%) rotateX(-12deg) translateZ(65px)' },      // Seat 0 (Hero)
  { bottom: '21%', left: '24%', transform: 'rotateX(-12deg) translateZ(65px)' },                      // Seat 1
  { top: '50%', left: '14%', transform: 'translateY(-50%) rotateX(-12deg) translateZ(65px)' },        // Seat 2
  { top: '18%', left: '24%', transform: 'rotateX(-12deg) translateZ(65px)' },                         // Seat 3
  { top: '18%', left: '50%', transform: 'translateX(-50%) rotateX(-12deg) translateZ(65px)' },        // Seat 4
  { top: '18%', right: '24%', transform: 'rotateX(-12deg) translateZ(65px)' },                        // Seat 5
  { top: '50%', right: '14%', transform: 'translateY(-50%) rotateX(-12deg) translateZ(65px)' },       // Seat 6
  { bottom: '21%', right: '24%', transform: 'rotateX(-12deg) translateZ(65px)' },                     // Seat 7
];

const getActionStyleClass = (action: string) => {
  const norm = action.toLowerCase();
  if (norm.startsWith('fold')) return 'action-pill action-fold';
  if (norm.startsWith('check')) return 'action-pill action-check';
  if (norm.startsWith('call') || norm.startsWith('sb') || norm.startsWith('bb')) return 'action-pill action-call';
  if (norm.startsWith('raise') || norm.startsWith('bet')) return 'action-pill action-raise';
  if (norm.startsWith('cap')) return 'action-pill action-cap';
  return 'action-pill';
};

export const PokerTable: React.FC<PokerTableProps> = ({
  gameState,
  onAction,
  onStartHand,
  onFastForward,
  opponentRanges,
  debugMode = false,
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
  } = gameState;

  const isHandActive = currentStreet !== 'complete';
  const hero = players[0];
  const isHeroTurn = activePlayerIndex === 0 && isHandActive;

  // Limits Bet sizes
  const isPreflopOrFlop = currentStreet === 'preflop' || currentStreet === 'flop';
  const limitBetSize = isPreflopOrFlop ? 4 : 8;

  // Calculate Hero's Action Amounts
  const toCall = Math.max(0, currentBet - hero.currentStreetBet);
  const isCapped = raisesCount >= 4;
  const raiseAmount = currentBet === 0 ? limitBetSize : currentBet + limitBetSize;

  // Render Card helper
  const renderCard = (card: Card, faceDown: boolean, isHero = false) => {
    if (faceDown) {
      return <div className={`card face-down ${isHero ? 'hero-card' : ''}`} />;
    }
    const isRed = card.suit === 'H' || card.suit === 'D';
    const suitSymbols: Record<string, string> = { H: '♥', D: '♦', C: '♣', S: '♠' };
    const rankNames: Record<number, string> = { 11: 'J', 12: 'Q', 13: 'K', 14: 'A' };
    const rankStr = rankNames[card.rank] || card.rank.toString();
    return (
      <div className={`card ${isRed ? 'suit-red' : 'suit-black'} ${isHero ? 'hero-card' : ''}`}>
        <div style={{ alignSelf: 'flex-start', fontSize: isHero ? '0.95rem' : '0.65rem', lineHeight: 1 }}>{rankStr}</div>
        <div style={{ alignSelf: 'center', fontSize: isHero ? '1.8rem' : '0.9rem', lineHeight: 1, margin: isHero ? '0px 0' : '-2px 0' }}>{suitSymbols[card.suit]}</div>
        <div style={{ alignSelf: 'flex-end', fontSize: isHero ? '0.95rem' : '0.65rem', lineHeight: 1, transform: 'rotate(180deg)' }}>{rankStr}</div>
      </div>
    );
  };

  // Render Community Card helper
  const renderBoardCard = (card: Card) => {
    const isRed = card.suit === 'H' || card.suit === 'D';
    const suitSymbols: Record<string, string> = { H: '♥', D: '♦', C: '♣', S: '♠' };
    const rankNames: Record<number, string> = { 11: 'J', 12: 'Q', 13: 'K', 14: 'A' };
    const rankStr = rankNames[card.rank] || card.rank.toString();
    return (
      <div className={`board-card ${isRed ? 'suit-red' : 'suit-black'}`}>
        <div style={{ alignSelf: 'flex-start', fontSize: '0.75rem', lineHeight: 1 }}>{rankStr}</div>
        <div style={{ alignSelf: 'center', fontSize: '1.3rem', lineHeight: 1 }}>{suitSymbols[card.suit]}</div>
        <div style={{ alignSelf: 'flex-end', fontSize: '0.75rem', lineHeight: 1, transform: 'rotate(180deg)' }}>{rankStr}</div>
      </div>
    );
  };

  const isPlayerWinner = (playerIdx: number) => gameState.winners.includes(playerIdx);

  const hoveredEstimate =
    hoveredSeatIdx !== null && hoveredSeatIdx > 0
      ? opponentRanges[hoveredSeatIdx]
      : undefined;
  const showPopover = Boolean(hoveredEstimate && hoveredEstimate.hasActed);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%', gap: '1rem' }}>
      {/* Flat Stage Wrapper (hosts un-tilted hover range popover cleanly above 3D felt) */}
      <div className="table-stage">
        <div className="table-area">
          <div className="table-felt-ring" />

          {/* Center of Table (Board, Pot, Rake) */}
          <div className="table-center">
            <div className="pot-info">
              <div className="pot-bubble">
                <span>POT:</span>
                <span>${pot.toFixed(2)}</span>
              </div>
              <div style={{ fontSize: '0.7rem', color: 'var(--accent-cyan)', marginTop: '2px', fontFamily: 'var(--font-mono)', fontWeight: 'bold', letterSpacing: '0.3px' }}>
                4/8 Limit | Cap: {raisesCount}/4 Raises
              </div>
              {rake > 0 && (
                <span className="rake-info">Rake: ${rake.toFixed(2)}</span>
              )}
            </div>

            <div className="board-row">
              {communityCards.length >= 1 ? renderBoardCard(communityCards[0]) : <div className="board-card-placeholder">F1</div>}
              {communityCards.length >= 2 ? renderBoardCard(communityCards[1]) : <div className="board-card-placeholder">F2</div>}
              {communityCards.length >= 3 ? renderBoardCard(communityCards[2]) : <div className="board-card-placeholder">F3</div>}
              {communityCards.length >= 4 ? renderBoardCard(communityCards[3]) : <div className="board-card-placeholder">T</div>}
              {communityCards.length >= 5 ? renderBoardCard(communityCards[4]) : <div className="board-card-placeholder">R</div>}
            </div>
          </div>

          {/* Bet Bubbles */}
          {players.map((p, idx) => {
            if (!p.isActive || p.currentStreetBet === 0) return null;
            const pos = betPositions[idx];
            return (
              <div
                key={`bet-${p.id}`}
                className="table-bet-bubble"
                style={{
                  position: 'absolute',
                  ...pos,
                  zIndex: 4,
                  pointerEvents: 'none',
                }}
              >
                ${p.currentStreetBet}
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

              return (
                <div
                  key={p.id}
                  className={`seat seat-${idx} ${isTurn ? 'active-turn' : ''} ${isWinner ? 'winner-highlight' : ''} ${!p.isActive && isHandActive ? 'folded' : ''} ${hasHoverRange ? 'has-range-hover' : ''}`}
                  onMouseEnter={() => {
                    if (!p.isHero) setHoveredSeatIdx(idx);
                  }}
                  onMouseLeave={() => {
                    setHoveredSeatIdx(prev => (prev === idx ? null : prev));
                  }}
                >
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
                    <div className="cards-row" style={{ height: p.isHero ? '82px' : 'auto', alignItems: 'center' }}>
                      {renderCard(p.holeCards[0], !(p.showCards || (debugMode && !hero.isActive)), p.isHero)}
                      {renderCard(p.holeCards[1], !(p.showCards || (debugMode && !hero.isActive)), p.isHero)}
                    </div>
                  )}

                  {/* Last action pill */}
                  {p.lastAction && (
                    <div className={getActionStyleClass(p.lastAction)}>
                      {p.lastAction}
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
          <div style={{ display: 'flex', gap: '15px' }}>
            <button
              className="btn btn-primary"
              onClick={onStartHand}
              style={{ flex: 1 }}
            >
              Start New Hand
            </button>
          </div>
        )}
      </div>
    </div>
  );
};
