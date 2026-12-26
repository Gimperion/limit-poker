import type { Card, Rank } from './deck';

export const HandRankType = {
  HighCard: 1,
  OnePair: 2,
  TwoPair: 3,
  ThreeOfAKind: 4,
  Straight: 5,
  Flush: 6,
  FullHouse: 7,
  FourOfAKind: 8,
  StraightFlush: 9,
} as const;

export type HandRankType = typeof HandRankType[keyof typeof HandRankType];


export interface HandEvaluation {
  type: HandRankType;
  score: number[]; // For comparison: [type, tiebreaker1, tiebreaker2, ...]
  name: string;    // E.g., "Full House, Aces full of Kings"
  cards: Card[];   // The 5 cards making this hand
}

// Convert rank number to word/letter
export function rankToName(rank: Rank, plural = false): string {
  const names: Record<number, string> = {
    2: 'Two', 3: 'Three', 4: 'Four', 5: 'Five', 6: 'Six', 7: 'Seven',
    8: 'Eight', 9: 'Nine', 10: 'Ten', 11: 'Jack', 12: 'Queen', 13: 'King', 14: 'Ace'
  };
  const name = names[rank] || rank.toString();
  if (plural) {
    if (rank === 6) return 'Sixes';
    return name + 's';
  }
  return name;
}

// Helper to evaluate a 5-card hand
export function evaluate5CardHand(cards: Card[]): HandEvaluation {
  // Sort cards descending by rank
  const sorted = [...cards].sort((a, b) => b.rank - a.rank);
  
  const ranks = sorted.map(c => c.rank);
  const suits = sorted.map(c => c.suit);
  
  const isFlush = suits.every(s => s === suits[0]);
  
  // Straight check
  let isStraight = false;
  let straightHigh: Rank = sorted[0].rank;
  
  // Check standard straight
  const uniqueRanks = Array.from(new Set(ranks));
  if (uniqueRanks.length === 5 && ranks[0] - ranks[4] === 4) {
    isStraight = true;
    straightHigh = ranks[0];
  } else if (
    uniqueRanks.length === 5 &&
    ranks[0] === 14 && ranks[1] === 5 && ranks[2] === 4 && ranks[3] === 3 && ranks[4] === 2
  ) {
    // Ace-low straight (5-4-3-2-A)
    isStraight = true;
    straightHigh = 5; // 5 is the high card
  }
  
  // Group by rank count
  const counts: Record<number, number> = {};
  for (const r of ranks) {
    counts[r] = (counts[r] || 0) + 1;
  }
  
  const groups = Object.entries(counts)
    .map(([rankStr, count]) => ({ rank: parseInt(rankStr) as Rank, count }))
    .sort((a, b) => {
      if (a.count !== b.count) return b.count - a.count;
      return b.rank - a.rank;
    });

  // 1. Straight Flush
  if (isFlush && isStraight) {
    const isRoyal = straightHigh === 14;
    return {
      type: HandRankType.StraightFlush,
      score: [HandRankType.StraightFlush, straightHigh],
      name: isRoyal ? 'Royal Flush' : `${rankToName(straightHigh)}-high Straight Flush`,
      cards: sorted
    };
  }

  // 2. Four of a Kind
  if (groups[0].count === 4) {
    const quadRank = groups[0].rank;
    const kickerRank = groups[1].rank;
    return {
      type: HandRankType.FourOfAKind,
      score: [HandRankType.FourOfAKind, quadRank, kickerRank],
      name: `Four of a Kind, ${rankToName(quadRank, true)}`,
      cards: [
        ...sorted.filter(c => c.rank === quadRank),
        ...sorted.filter(c => c.rank === kickerRank)
      ]
    };
  }

  // 3. Full House
  if (groups[0].count === 3 && groups[1].count === 2) {
    const tripleRank = groups[0].rank;
    const pairRank = groups[1].rank;
    return {
      type: HandRankType.FullHouse,
      score: [HandRankType.FullHouse, tripleRank, pairRank],
      name: `Full House, ${rankToName(tripleRank, true)} full of ${rankToName(pairRank, true)}`,
      cards: [
        ...sorted.filter(c => c.rank === tripleRank),
        ...sorted.filter(c => c.rank === pairRank)
      ]
    };
  }

  // 4. Flush
  if (isFlush) {
    return {
      type: HandRankType.Flush,
      score: [HandRankType.Flush, ...ranks],
      name: `${rankToName(ranks[0])}-high Flush`,
      cards: sorted
    };
  }

  // 5. Straight
  if (isStraight) {
    return {
      type: HandRankType.Straight,
      score: [HandRankType.Straight, straightHigh],
      name: `${rankToName(straightHigh)}-high Straight`,
      cards: straightHigh === 5 
        ? [ // Ace-low straight reordering
            ...sorted.filter(c => c.rank !== 14),
            sorted.find(c => c.rank === 14)!
          ]
        : sorted
    };
  }

  // 6. Three of a Kind
  if (groups[0].count === 3) {
    const tripleRank = groups[0].rank;
    const k1 = groups[1].rank;
    const k2 = groups[2].rank;
    return {
      type: HandRankType.ThreeOfAKind,
      score: [HandRankType.ThreeOfAKind, tripleRank, k1, k2],
      name: `Three of a Kind, ${rankToName(tripleRank, true)}`,
      cards: [
        ...sorted.filter(c => c.rank === tripleRank),
        ...sorted.filter(c => c.rank !== tripleRank)
      ]
    };
  }

  // 7. Two Pair
  if (groups[0].count === 2 && groups[1].count === 2) {
    const highPair = groups[0].rank;
    const lowPair = groups[1].rank;
    const kicker = groups[2].rank;
    return {
      type: HandRankType.TwoPair,
      score: [HandRankType.TwoPair, highPair, lowPair, kicker],
      name: `Two Pair, ${rankToName(highPair, true)} and ${rankToName(lowPair, true)}`,
      cards: [
        ...sorted.filter(c => c.rank === highPair),
        ...sorted.filter(c => c.rank === lowPair),
        ...sorted.filter(c => c.rank !== highPair && c.rank !== lowPair)
      ]
    };
  }

  // 8. One Pair
  if (groups[0].count === 2) {
    const pairRank = groups[0].rank;
    const kickers = groups.slice(1).map(g => g.rank);
    return {
      type: HandRankType.OnePair,
      score: [HandRankType.OnePair, pairRank, ...kickers],
      name: `Pair of ${rankToName(pairRank, true)}`,
      cards: [
        ...sorted.filter(c => c.rank === pairRank),
        ...sorted.filter(c => c.rank !== pairRank)
      ]
    };
  }

  // 9. High Card
  return {
    type: HandRankType.HighCard,
    score: [HandRankType.HighCard, ...ranks],
    name: `High Card, ${rankToName(ranks[0])}`,
    cards: sorted
  };
}

// Generate all 21 combinations of 5 cards from 7 cards and find the best one
export function evaluate7CardHand(holeCards: Card[], communityCards: Card[]): HandEvaluation {
  const allCards = [...holeCards, ...communityCards];
  if (allCards.length < 5) {
    // If not enough cards, evaluate what is there
    return evaluate5CardHand(allCards);
  }
  
  const combos: Card[][] = [];
  const getCombos = (start: number, current: Card[]) => {
    if (current.length === 5) {
      combos.push([...current]);
      return;
    }
    for (let i = start; i < allCards.length; i++) {
      current.push(allCards[i]);
      getCombos(i + 1, current);
      current.pop();
    }
  };
  
  getCombos(0, []);
  
  let bestEval = evaluate5CardHand(combos[0]);
  for (let i = 1; i < combos.length; i++) {
    const currentEval = evaluate5CardHand(combos[i]);
    if (compareScores(currentEval.score, bestEval.score) > 0) {
      bestEval = currentEval;
    }
  }
  
  return bestEval;
}

// Compare two evaluation scores lexicographically. Returns >0 if A beats B, <0 if B beats A, 0 if tie.
export function compareScores(scoreA: number[], scoreB: number[]): number {
  const len = Math.max(scoreA.length, scoreB.length);
  for (let i = 0; i < len; i++) {
    const valA = scoreA[i] || 0;
    const valB = scoreB[i] || 0;
    if (valA !== valB) {
      return valA - valB;
    }
  }
  return 0;
}

const SUIT_TO_INDEX: Record<string, number> = { H: 0, D: 1, C: 2, S: 3 };

/**
 * Encodes a Card into a compact integer: (suitIndex << 4) | rank.
 * suitIndex in 0..3, rank in 2..14.
 */
export function encodeCard(card: Card): number {
  return (SUIT_TO_INDEX[card.suit] << 4) | card.rank;
}

// Reusable scratch buffers for zero-allocation hot-loop evaluation.
const _rankCounts = new Uint8Array(15);
const _suitCounts = new Uint8Array(4);
const _suitMasks = new Uint16Array(4);

/**
 * Finds the highest 5-card straight high rank (5..14) in a rank bitmask
 * where bit `r` is set if rank `r` (2..14) is present. Returns 0 if none.
 */
function findStraightHigh(rankMask: number): number {
  // Mirror Ace (bit 14) to bit 1 for A-2-3-4-5 wheel straight.
  const mask = (rankMask & (1 << 14)) ? (rankMask | (1 << 1)) : rankMask;
  for (let high = 14; high >= 5; high--) {
    const pattern = 0x1f << (high - 4);
    if ((mask & pattern) === pattern) {
      return high;
    }
  }
  return 0;
}

/**
 * Extracts the top `count` highest set bits from `rankMask` (in 14..2)
 * packed into 4-bit nibbles (most significant first).
 */
function packTopBits(rankMask: number, count: number): number {
  let packed = 0;
  let found = 0;
  for (let r = 14; r >= 2 && found < count; r--) {
    if (rankMask & (1 << r)) {
      packed = (packed << 4) | r;
      found++;
    }
  }
  return packed;
}

/**
 * Ultra-fast zero-allocation 7-card (or 5-7 card) hand evaluator operating on
 * encoded card integers `(suitIndex << 4) | rank`.
 *
 * Returns a strictly comparable positive integer score whose ordering is 100%
 * equivalent to `compareScores(evaluate7CardHand(...).score, ...)`.
 */
export function evaluate7CardFastEncoded(
  c0: number,
  c1: number,
  c2: number,
  c3: number,
  c4: number,
  c5: number,
  c6: number
): number {
  _rankCounts.fill(0);
  _suitCounts[0] = 0; _suitCounts[1] = 0; _suitCounts[2] = 0; _suitCounts[3] = 0;
  _suitMasks[0] = 0; _suitMasks[1] = 0; _suitMasks[2] = 0; _suitMasks[3] = 0;

  let allRanksMask = 0;

  // Unrolled accumulation of the 7 encoded cards
  let r: number;
  let s: number;

  r = c0 & 0xf; s = c0 >> 4; _rankCounts[r]++; _suitCounts[s]++; _suitMasks[s] |= (1 << r); allRanksMask |= (1 << r);
  r = c1 & 0xf; s = c1 >> 4; _rankCounts[r]++; _suitCounts[s]++; _suitMasks[s] |= (1 << r); allRanksMask |= (1 << r);
  r = c2 & 0xf; s = c2 >> 4; _rankCounts[r]++; _suitCounts[s]++; _suitMasks[s] |= (1 << r); allRanksMask |= (1 << r);
  r = c3 & 0xf; s = c3 >> 4; _rankCounts[r]++; _suitCounts[s]++; _suitMasks[s] |= (1 << r); allRanksMask |= (1 << r);
  r = c4 & 0xf; s = c4 >> 4; _rankCounts[r]++; _suitCounts[s]++; _suitMasks[s] |= (1 << r); allRanksMask |= (1 << r);
  r = c5 & 0xf; s = c5 >> 4; _rankCounts[r]++; _suitCounts[s]++; _suitMasks[s] |= (1 << r); allRanksMask |= (1 << r);
  r = c6 & 0xf; s = c6 >> 4; _rankCounts[r]++; _suitCounts[s]++; _suitMasks[s] |= (1 << r); allRanksMask |= (1 << r);

  // Check flush suit (at most one suit can have >= 5 cards in a 7-card hand)
  let flushSuit = -1;
  if (_suitCounts[0] >= 5) flushSuit = 0;
  else if (_suitCounts[1] >= 5) flushSuit = 1;
  else if (_suitCounts[2] >= 5) flushSuit = 2;
  else if (_suitCounts[3] >= 5) flushSuit = 3;

  // 1. Straight Flush
  if (flushSuit !== -1) {
    const sfHigh = findStraightHigh(_suitMasks[flushSuit]);
    if (sfHigh > 0) {
      return (HandRankType.StraightFlush << 20) | (sfHigh << 16);
    }
  }

  // Scan ranks descending to find quads, trips, pairs
  let quadRank = 0;
  let trip1 = 0;
  let trip2 = 0;
  let pair1 = 0;
  let pair2 = 0;

  for (let rank = 14; rank >= 2; rank--) {
    const cnt = _rankCounts[rank];
    if (cnt === 4) {
      quadRank = rank;
    } else if (cnt === 3) {
      if (trip1 === 0) trip1 = rank;
      else trip2 = rank;
    } else if (cnt === 2) {
      if (pair1 === 0) pair1 = rank;
      else if (pair2 === 0) pair2 = rank;
    }
  }

  // 2. Four of a Kind
  if (quadRank > 0) {
    // Highest remaining card of any other rank
    let kicker = 0;
    for (let rank = 14; rank >= 2; rank--) {
      if (rank !== quadRank && _rankCounts[rank] > 0) {
        kicker = rank;
        break;
      }
    }
    return (HandRankType.FourOfAKind << 20) | (quadRank << 16) | (kicker << 12);
  }

  // 3. Full House
  if (trip1 > 0 && (trip2 > 0 || pair1 > 0)) {
    const fhPair = trip2 > pair1 ? trip2 : pair1;
    return (HandRankType.FullHouse << 20) | (trip1 << 16) | (fhPair << 12);
  }

  // 4. Flush
  if (flushSuit !== -1) {
    const top5 = packTopBits(_suitMasks[flushSuit], 5);
    return (HandRankType.Flush << 20) | top5;
  }

  // 5. Straight
  const straightHigh = findStraightHigh(allRanksMask);
  if (straightHigh > 0) {
    return (HandRankType.Straight << 20) | (straightHigh << 16);
  }

  // 6. Three of a Kind
  if (trip1 > 0) {
    let k1 = 0;
    let k2 = 0;
    for (let rank = 14; rank >= 2; rank--) {
      if (rank !== trip1 && _rankCounts[rank] > 0) {
        if (k1 === 0) k1 = rank;
        else { k2 = rank; break; }
      }
    }
    return (HandRankType.ThreeOfAKind << 20) | (trip1 << 16) | (k1 << 12) | (k2 << 8);
  }

  // 7. Two Pair
  if (pair1 > 0 && pair2 > 0) {
    let kicker = 0;
    for (let rank = 14; rank >= 2; rank--) {
      if (rank !== pair1 && rank !== pair2 && _rankCounts[rank] > 0) {
        kicker = rank;
        break;
      }
    }
    return (HandRankType.TwoPair << 20) | (pair1 << 16) | (pair2 << 12) | (kicker << 8);
  }

  // 8. One Pair
  if (pair1 > 0) {
    let k1 = 0;
    let k2 = 0;
    let k3 = 0;
    for (let rank = 14; rank >= 2; rank--) {
      if (rank !== pair1 && _rankCounts[rank] > 0) {
        if (k1 === 0) k1 = rank;
        else if (k2 === 0) k2 = rank;
        else { k3 = rank; break; }
      }
    }
    return (HandRankType.OnePair << 20) | (pair1 << 16) | (k1 << 12) | (k2 << 8) | (k3 << 4);
  }

  // 9. High Card
  return (HandRankType.HighCard << 20) | packTopBits(allRanksMask, 5);
}

/**
 * High-speed numeric 7-card evaluator taking Card arrays directly.
 */
export function evaluate7CardFast(holeCards: Card[], communityCards: Card[]): number {
  const c0 = encodeCard(holeCards[0]);
  const c1 = encodeCard(holeCards[1]);
  const c2 = encodeCard(communityCards[0]);
  const c3 = encodeCard(communityCards[1]);
  const c4 = encodeCard(communityCards[2]);
  const c5 = encodeCard(communityCards[3]);
  const c6 = encodeCard(communityCards[4]);
  return evaluate7CardFastEncoded(c0, c1, c2, c3, c4, c5, c6);
}
