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
