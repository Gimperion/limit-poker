import type { Card, Rank, Suit } from './deck';
import type { ActionEvent, GameState, Player, PositionName } from './gameEngine';
import { getSeatPosition } from './gameEngine';
import { getPreflopActionProbabilities } from './ai';
import { CANONICAL_HANDS, RANK_CHARS } from './preflopModel';

export interface OpponentRangeEstimate {
  playerId: number;
  playerName: string;
  position: PositionName;
  hasActed: boolean;
  preflopLine: string;
  percentOfHands: number;     // 0..100 (% of all 1326 starting combos)
  estimatedCombos: number;    // Live combos adjusted for dead cards
  shorthandSummary: string;   // e.g. "AA-77, AKs-A9s, KQs-KTs, AKo-AJo"
  rangeGrid: number[][];      // 13x13 normalized weights 0..1 for heatmap rendering
  handLikelihoods: Float64Array; // Length 169 raw likelihoods (0..1) per canonical hand
}

const SUITS: Suit[] = ['H', 'D', 'C', 'S'];

function countLiveCombosForCanonical(
  highRank: Rank,
  lowRank: Rank,
  suited: boolean,
  isPair: boolean,
  deadSet: Set<string>
): number {
  let count = 0;
  if (isPair) {
    for (let i = 0; i < 4; i++) {
      if (deadSet.has(`${highRank}-${SUITS[i]}`)) continue;
      for (let j = i + 1; j < 4; j++) {
        if (!deadSet.has(`${lowRank}-${SUITS[j]}`)) count++;
      }
    }
    return count;
  }
  if (suited) {
    for (const s of SUITS) {
      if (!deadSet.has(`${highRank}-${s}`) && !deadSet.has(`${lowRank}-${s}`)) count++;
    }
    return count;
  }
  for (const s1 of SUITS) {
    if (deadSet.has(`${highRank}-${s1}`)) continue;
    for (const s2 of SUITS) {
      if (s1 === s2) continue;
      if (!deadSet.has(`${lowRank}-${s2}`)) count++;
    }
  }
  return count;
}

function buildPreflopLineDescription(events: ActionEvent[], position: PositionName): string {
  if (events.length === 0) return `Yet to act (${position})`;

  const parts: string[] = [];
  for (let i = 0; i < events.length; i++) {
    const ev = events[i];
    if (ev.action === 'fold') {
      parts.push('Folded');
    } else if (ev.action === 'check') {
      parts.push(i === 0 ? `Checked ${position}` : 'Checked');
    } else if (ev.action === 'call') {
      if (i === 0 && ev.raisesCountBefore === 0) {
        parts.push(position === 'SB' ? 'Completed SB' : `Limped ${position}`);
      } else if (ev.raisesCountBefore === 1) {
        parts.push(i === 0 ? `Called Raise (${position})` : 'Called Raise');
      } else if (ev.raisesCountBefore >= 2) {
        parts.push(ev.raisesCountBefore === 2 ? 'Called 3-Bet' : 'Called Cap');
      } else {
        parts.push('Called');
      }
    } else if (ev.action === 'raise' || ev.action === 'bet') {
      if (ev.raisesCountBefore === 0) {
        parts.push(ev.limpersBefore > 0 ? `Iso-Raised ${position}` : `Opened ${position}`);
      } else if (ev.raisesCountBefore === 1) {
        parts.push(i === 0 ? `3-Bet ${position}` : '3-Bet');
      } else if (ev.raisesCountBefore === 2) {
        parts.push('4-Bet');
      } else {
        parts.push('Capped');
      }
    }
  }
  return parts.join(' → ');
}

function formatRankRun(indices: number[], prefix: string, suffix: string): string[] {
  if (indices.length === 0) return [];
  // indices are sorted ascending (0 = A, 12 = 2)
  const sorted = [...indices].sort((a, b) => a - b);
  const runs: string[] = [];
  let start = sorted[0];
  let prev = sorted[0];

  const pushRun = (s: number, e: number) => {
    const highChar = RANK_CHARS[s];
    const lowChar = RANK_CHARS[e];
    if (prefix === '') {
      // Pairs
      if (s === e) runs.push(`${highChar}${highChar}`);
      else if (s === 0) runs.push(`${lowChar}${lowChar}+`);
      else runs.push(`${highChar}${highChar}-${lowChar}${lowChar}`);
    } else {
      if (s === e) runs.push(`${prefix}${highChar}${suffix}`);
      else runs.push(`${prefix}${highChar}${suffix}-${prefix}${lowChar}${suffix}`);
    }
  };

  for (let i = 1; i < sorted.length; i++) {
    if (sorted[i] === prev + 1) {
      prev = sorted[i];
    } else {
      pushRun(start, prev);
      start = sorted[i];
      prev = sorted[i];
    }
  }
  pushRun(start, prev);
  return runs;
}

/**
 * Generates concise poker range shorthand (e.g., "AA-77, AKs-A8s, KQs-KTs, QJs-T9s, AKo-ATo")
 * from normalized 13x13 weights (thresholded at meaningful membership).
 */
function buildShorthandSummary(rangeGrid: number[][], percentOfHands: number): string {
  if (percentOfHands >= 94) return 'Any two cards (~100%)';
  if (percentOfHands < 0.8) return 'Premiums only (<1%)';

  // Include hands with relative likelihood >= 0.28 (or top hands if very narrow)
  const cutoff = 0.28;
  const parts: string[] = [];

  // 1. Pocket pairs
  const pairIndices: number[] = [];
  for (let i = 0; i < 13; i++) {
    if (rangeGrid[i][i] >= cutoff) pairIndices.push(i);
  }
  parts.push(...formatRankRun(pairIndices, '', ''));

  // 2. Suited hands grouped by high card (A, K, Q, J, T, ...)
  for (let r = 0; r < 12; r++) {
    const kickers: number[] = [];
    for (let c = r + 1; c < 13; c++) {
      if (rangeGrid[r][c] >= cutoff) kickers.push(c);
    }
    if (kickers.length > 0) {
      parts.push(...formatRankRun(kickers, RANK_CHARS[r], 's'));
    }
  }

  // 3. Offsuit hands grouped by high card
  for (let c = 0; c < 12; c++) {
    const kickers: number[] = [];
    for (let r = c + 1; r < 13; r++) {
      if (rangeGrid[r][c] >= cutoff) kickers.push(r);
    }
    if (kickers.length > 0) {
      parts.push(...formatRankRun(kickers, RANK_CHARS[c], 'o'));
    }
  }

  if (parts.length === 0) return 'Very narrow / outlier line';
  if (parts.length > 10) {
    return `${parts.slice(0, 9).join(', ')} (+${parts.length - 9} more)`;
  }
  return parts.join(', ');
}

/**
 * Builds a model-consistent preflop range estimate for an opponent strictly from
 * their underlying AIProfile and their preflop ActionEvents in the current hand.
 */
export function estimateOpponentPreflopRange(
  player: Player,
  btnIndex: number,
  actionLog: ActionEvent[],
  deadCards: Card[] = []
): OpponentRangeEstimate {
  const position = getSeatPosition(player.id, btnIndex);
  const preEvents = actionLog.filter(
    ev =>
      ev.street === 'preflop' &&
      ev.seatIndex === player.id &&
      ev.action !== 'sb' &&
      ev.action !== 'bb'
  );

  const deadSet = new Set<string>(deadCards.map(c => `${c.rank}-${c.suit}`));

  if (preEvents.length === 0) {
    const uniformGrid: number[][] = Array.from({ length: 13 }, () => Array(13).fill(1));
    const uniformLikelihoods = new Float64Array(169).fill(1);
    let liveCombos = 0;
    for (const h of CANONICAL_HANDS) {
      liveCombos += countLiveCombosForCanonical(h.highRank, h.lowRank, h.suited, h.isPair, deadSet);
    }
    return {
      playerId: player.id,
      playerName: player.name,
      position,
      hasActed: false,
      preflopLine: `Yet to act (${position})`,
      percentOfHands: 100,
      estimatedCombos: liveCombos,
      shorthandSummary: 'Unfiltered (100%)',
      rangeGrid: uniformGrid,
      handLikelihoods: uniformLikelihoods,
    };
  }

  const handLikelihoods = new Float64Array(169);
  let maxLikelihood = 0;
  let weightedAllCombos = 0;
  let weightedLiveCombos = 0;

  // Track initial blind investment for this player so range estimation mirrors live AI commitment
  const initialBlindInvested = actionLog
    .filter(ev => ev.street === 'preflop' && ev.seatIndex === player.id && (ev.action === 'sb' || ev.action === 'bb'))
    .reduce((sum, ev) => sum + ev.amount, 0);

  for (let i = 0; i < 169; i++) {
    const h = CANONICAL_HANDS[i];
    let likelihood = 1.0;
    let hasRaisedBefore = false;
    let investedSoFar = initialBlindInvested;

    for (const ev of preEvents) {
      const probs = getPreflopActionProbabilities({
        profile: player.profile,
        holeCards: h.representativeCards,
        seatIndex: player.id,
        btnIndex,
        toCall: ev.facingToCall,
        raisesCount: ev.raisesCountBefore,
        potSize: ev.potBefore,
        limpersBefore: ev.limpersBefore,
        playersEnteredBefore: ev.playersEnteredBefore,
        alreadyRaisedPreflop: hasRaisedBefore,
        alreadyInvested: investedSoFar,
      });

      if (ev.action === 'raise' || ev.action === 'bet') {
        likelihood *= probs.raise;
        hasRaisedBefore = true;
      } else if (ev.action === 'call' || ev.action === 'check') {
        likelihood *= probs.call;
      } else if (ev.action === 'fold') {
        likelihood *= probs.fold;
      }
      investedSoFar += ev.amount;
    }

    handLikelihoods[i] = likelihood;
    if (likelihood > maxLikelihood) maxLikelihood = likelihood;
    weightedAllCombos += h.combos * likelihood;
  }

  // Relative probability mass (normalized by maxLikelihood so the heatmap shows 0..1 clearly)
  const normDivisor = maxLikelihood > 1e-9 ? maxLikelihood : 1;
  const rangeGrid: number[][] = Array.from({ length: 13 }, () => Array(13).fill(0));

  for (let i = 0; i < 169; i++) {
    const h = CANONICAL_HANDS[i];
    const rel = maxLikelihood > 1e-9 ? handLikelihoods[i] / normDivisor : 0;
    rangeGrid[h.row][h.col] = rel;

    const liveCombos = countLiveCombosForCanonical(h.highRank, h.lowRank, h.suited, h.isPair, deadSet);
    weightedLiveCombos += liveCombos * rel;
  }

  // Use probability-weighted combo share relative to max-likelihood peak for intuitive "% of hands"
  // Note: For a sharp cutoff range (e.g. top 20%), sum(combos * L) / (maxL * 1326) ≈ 20%,
  // while sum(combos * L) / 1326 is the unconditional probability of taking this exact sequence.
  const percentOfHands = Math.min(100, Math.max(0.5, (weightedAllCombos / (normDivisor * 1326)) * 100));
  const estimatedCombos = Math.max(1, Math.round(weightedLiveCombos));
  const preflopLine = buildPreflopLineDescription(preEvents, position);
  const shorthandSummary = buildShorthandSummary(rangeGrid, percentOfHands);

  return {
    playerId: player.id,
    playerName: player.name,
    position,
    hasActed: true,
    preflopLine,
    percentOfHands,
    estimatedCombos,
    shorthandSummary,
    rangeGrid,
    handLikelihoods,
  };
}

/**
 * Estimates preflop ranges for all AI opponents in the current hand.
 */
export function estimateAllOpponentRanges(
  state: GameState,
  deadCards?: Card[]
): Record<number, OpponentRangeEstimate> {
  const knownDead = deadCards ?? [
    ...state.players[0].holeCards,
    ...state.communityCards,
  ];
  const result: Record<number, OpponentRangeEstimate> = {};
  for (const p of state.players) {
    if (p.isHero) continue;
    result[p.id] = estimateOpponentPreflopRange(p, state.btnIndex, state.actionLog, knownDead);
  }
  return result;
}
