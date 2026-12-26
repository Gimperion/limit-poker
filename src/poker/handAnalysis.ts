import type { Card, Rank, Suit } from './deck';
import { HandRankType, evaluate7CardHand, evaluate7CardFastEncoded, encodeCard } from './evaluator';
import type { HandEvaluation } from './evaluator';

export type BoardWetness = 'dry' | 'semi-wet' | 'very-wet';
export type FlushTexture = 'rainbow' | 'two-tone' | 'monotone' | 'four-flush';
export type StraightTexture = 'disconnected' | 'connected' | 'four-straight';
export type PairingTexture = 'unpaired' | 'paired' | 'two-pair-board' | 'trips-board';
export type HighCardTier = 'ace-high' | 'broadway' | 'medium' | 'low';

export interface BoardTexture {
  wetness: BoardWetness;
  flushTexture: FlushTexture;
  straightTexture: StraightTexture;
  pairing: PairingTexture;
  highCardTier: HighCardTier;
  fourToFlush: boolean;
  fourToStraight: boolean;
  threeToFlush: boolean;
  dominantFlushSuit: Suit | null;
  badges: string[];
}

export type MadeHandCategory =
  | 'straight-flush'
  | 'quads'
  | 'full-house'
  | 'flush'
  | 'straight'
  | 'set'
  | 'trips'
  | 'two-pair-top'
  | 'two-pair-other'
  | 'two-pair-board-paired'
  | 'overpair'
  | 'top-pair-good'
  | 'top-pair-weak'
  | 'second-pair'
  | 'bottom-pair'
  | 'underpair'
  | 'board-pair-only'
  | 'high-card';

export interface DrawAnalysis {
  hasFlushDraw: boolean;
  isNutFlushDraw: boolean;
  flushDrawSuit: Suit | null;
  hasOESD: boolean;
  hasGutshot: boolean;
  isNutStraightDraw: boolean;
  hasBackdoorFlush: boolean;
  hasBackdoorStraight: boolean;
  overcardCount: number;
  isComboDraw: boolean;
  cleanOuts: number;
  dirtyOuts: number;
  totalOuts: number;
  drawLabels: string[];
  drawStrengthBonus: number;
}

export interface PostFlopHandAnalysis {
  handEval: HandEvaluation;
  boardTexture: BoardTexture;
  madeCategory: MadeHandCategory;
  madeLabel: string;
  madeStrength: number;      // 0..100 made-hand strength alone
  draws: DrawAnalysis;
  combinedStrength: number;  // 0..100 combined made + draw + board danger adjusted
  usesHoleCardForMade: boolean;
  badges: string[];
}

const ALL_SUITS: Suit[] = ['H', 'D', 'C', 'S'];

/**
 * Analyzes flop, turn, or river board texture.
 */
export function analyzeBoardTexture(communityCards: Card[]): BoardTexture {
  if (communityCards.length < 3) {
    return {
      wetness: 'dry',
      flushTexture: 'rainbow',
      straightTexture: 'disconnected',
      pairing: 'unpaired',
      highCardTier: 'medium',
      fourToFlush: false,
      fourToStraight: false,
      threeToFlush: false,
      dominantFlushSuit: null,
      badges: [],
    };
  }

  // Suit distribution
  const suitCounts: Record<Suit, number> = { H: 0, D: 0, C: 0, S: 0 };
  for (const c of communityCards) {
    suitCounts[c.suit]++;
  }
  let maxSuitCount = 0;
  let dominantFlushSuit: Suit | null = null;
  for (const s of ALL_SUITS) {
    if (suitCounts[s] > maxSuitCount) {
      maxSuitCount = suitCounts[s];
      dominantFlushSuit = s;
    }
  }

  let flushTexture: FlushTexture = 'rainbow';
  if (maxSuitCount >= 4) flushTexture = 'four-flush';
  else if (maxSuitCount === 3) flushTexture = 'monotone';
  else if (maxSuitCount === 2) flushTexture = 'two-tone';

  const fourToFlush = maxSuitCount >= 4;
  const threeToFlush = maxSuitCount >= 3;

  // Rank pairing distribution
  const rankCounts = new Map<number, number>();
  for (const c of communityCards) {
    rankCounts.set(c.rank, (rankCounts.get(c.rank) || 0) + 1);
  }
  const countsSorted = Array.from(rankCounts.values()).sort((a, b) => b - a);
  let pairing: PairingTexture = 'unpaired';
  if (countsSorted[0] >= 3) pairing = 'trips-board';
  else if (countsSorted[0] === 2 && countsSorted[1] === 2) pairing = 'two-pair-board';
  else if (countsSorted[0] === 2) pairing = 'paired';

  // Straight connectivity
  const uniqueRanks = Array.from(rankCounts.keys()).sort((a, b) => a - b);
  const ranksWithAce = uniqueRanks.includes(14) ? [1, ...uniqueRanks] : [...uniqueRanks];

  let fourToStraight = false;
  if (ranksWithAce.length >= 4) {
    for (let i = 0; i <= ranksWithAce.length - 4; i++) {
      if (ranksWithAce[i + 3] - ranksWithAce[i] <= 4) {
        fourToStraight = true;
        break;
      }
    }
  }

  let threeInWindow5 = false;
  let closePairs = 0;
  if (ranksWithAce.length >= 3) {
    for (let i = 0; i <= ranksWithAce.length - 3; i++) {
      if (ranksWithAce[i + 2] - ranksWithAce[i] <= 4) {
        threeInWindow5 = true;
        break;
      }
    }
  }
  for (let i = 0; i < uniqueRanks.length - 1; i++) {
    const gap = uniqueRanks[i + 1] - uniqueRanks[i];
    if (gap <= 2 && uniqueRanks[i] >= 4) closePairs++;
  }

  let straightTexture: StraightTexture = 'disconnected';
  if (fourToStraight) straightTexture = 'four-straight';
  else if (threeInWindow5 || closePairs >= 2) straightTexture = 'connected';

  // High card tier
  const highestRank = uniqueRanks[uniqueRanks.length - 1] ?? 0;
  const broadwayCount = uniqueRanks.filter(r => r >= 10).length;
  let highCardTier: HighCardTier = 'low';
  if (highestRank === 14) highCardTier = 'ace-high';
  else if (highestRank >= 11 && broadwayCount >= 2) highCardTier = 'broadway';
  else if (highestRank >= 10) highCardTier = 'medium';

  // Wetness score
  let wetScore = 0;
  if (flushTexture === 'four-flush') wetScore += 3;
  else if (flushTexture === 'monotone') wetScore += 2.5;
  else if (flushTexture === 'two-tone') wetScore += 1;

  if (straightTexture === 'four-straight') wetScore += 3;
  else if (straightTexture === 'connected') wetScore += 1.8;
  else if (closePairs >= 1) wetScore += 0.6;

  if (pairing !== 'unpaired' && !fourToFlush && !fourToStraight) {
    wetScore -= 0.8;
  }

  let wetness: BoardWetness = 'dry';
  if (wetScore >= 3.0) wetness = 'very-wet';
  else if (wetScore >= 1.6) wetness = 'semi-wet';

  const badges: string[] = [];
  if (wetness === 'very-wet') badges.push('Very Wet');
  else if (wetness === 'semi-wet') badges.push('Semi-Wet');
  else badges.push('Dry');

  if (flushTexture === 'four-flush') badges.push('4-Flush');
  else if (flushTexture === 'monotone') badges.push('Monotone');
  else if (flushTexture === 'two-tone') badges.push('Two-Tone');
  else badges.push('Rainbow');

  if (straightTexture === 'four-straight') badges.push('4-Straight');
  else if (straightTexture === 'connected') badges.push('Connected');

  if (pairing === 'paired') badges.push('Paired');
  else if (pairing === 'two-pair-board') badges.push('Double-Paired');
  else if (pairing === 'trips-board') badges.push('Trips Board');

  return {
    wetness,
    flushTexture,
    straightTexture,
    pairing,
    highCardTier,
    fourToFlush,
    fourToStraight,
    threeToFlush,
    dominantFlushSuit,
    badges,
  };
}

/**
 * Returns the highest straight rank (5..14) achievable from a set of ranks, or 0.
 */
function bestStraightFromRanks(ranks: number[]): number {
  let mask = 0;
  for (const r of ranks) {
    mask |= 1 << r;
  }
  if (mask & (1 << 14)) mask |= 1 << 1;
  for (let high = 14; high >= 5; high--) {
    const pattern = 0x1f << (high - 4);
    if ((mask & pattern) === pattern) return high;
  }
  return 0;
}

/**
 * Checks whether at least one hole card is required to make the best straight of high `targetHigh`.
 */
function straightUsesHoleCard(holeCards: Card[], board: Card[], targetHigh: number): boolean {
  const boardStraight = bestStraightFromRanks(board.map(c => c.rank));
  if (boardStraight >= targetHigh) {
    // Board already has an equal or higher straight — check if a hole card improves or participates
    // If board already has the exact same straight, Hero is just playing the board.
    return false;
  }
  return holeCards.length === 2;
}

/**
 * Classifies made hand relative to the board texture (distinguishing board pairs,
 * sets vs trips, overpairs, top/second/bottom pairs, board-played flushes/straights).
 */
function classifyMadeHand(
  holeCards: Card[],
  communityCards: Card[],
  handEval: HandEvaluation
): {
  category: MadeHandCategory;
  label: string;
  strength: number;
  usesHoleCardForMade: boolean;
} {
  const holeRankCounts = new Map<number, number>();
  for (const c of holeCards) {
    holeRankCounts.set(c.rank, (holeRankCounts.get(c.rank) || 0) + 1);
  }

  const boardRankCounts = new Map<number, number>();
  for (const c of communityCards) {
    boardRankCounts.set(c.rank, (boardRankCounts.get(c.rank) || 0) + 1);
  }

  const uniqueBoardRanks = Array.from(boardRankCounts.keys()).sort((a, b) => b - a);
  const highestBoardRank = uniqueBoardRanks[0] || 0;
  const secondBoardRank = uniqueBoardRanks[1] || 0;
  const lowestBoardRank = uniqueBoardRanks[uniqueBoardRanks.length - 1] || 0;

  const hMax = Math.max(holeCards[0].rank, holeCards[1].rank);
  const hMin = Math.min(holeCards[0].rank, holeCards[1].rank);
  const isPocketPair = holeCards[0].rank === holeCards[1].rank;

  switch (handEval.type) {
    case HandRankType.StraightFlush:
      return {
        category: 'straight-flush',
        label: handEval.name,
        strength: 96 + (handEval.score[1] / 14) * 4,
        usesHoleCardForMade: true,
      };

    case HandRankType.FourOfAKind: {
      const quadRank = handEval.score[1];
      const holeContrib = (holeRankCounts.get(quadRank) || 0) > 0;
      if (!holeContrib) {
        // Quads strictly on the board — kicker battle!
        const strength = 20 + (hMax / 14) * 20;
        return {
          category: 'board-pair-only',
          label: `Board Quads (${hMax === 14 ? 'Ace' : hMax} kicker)`,
          strength,
          usesHoleCardForMade: false,
        };
      }
      return {
        category: 'quads',
        label: handEval.name,
        strength: 92 + (quadRank / 14) * 4,
        usesHoleCardForMade: true,
      };
    }

    case HandRankType.FullHouse: {
      const tripRank = handEval.score[1];
      const pairRank = handEval.score[2];
      const holeInTrip = holeRankCounts.get(tripRank) || 0;
      const holeInPair = holeRankCounts.get(pairRank) || 0;
      if (holeInTrip === 0 && holeInPair === 0) {
        // Full house strictly on the board
        return {
          category: 'board-pair-only',
          label: 'Board Full House',
          strength: 25,
          usesHoleCardForMade: false,
        };
      }
      const strength = 82 + (tripRank / 14) * 7 + (pairRank / 14) * 2;
      return {
        category: 'full-house',
        label: handEval.name,
        strength,
        usesHoleCardForMade: true,
      };
    }

    case HandRankType.Flush: {
      // Find flush suit
      const suitCounts: Record<Suit, number> = { H: 0, D: 0, C: 0, S: 0 };
      for (const c of [...holeCards, ...communityCards]) suitCounts[c.suit]++;
      const flushSuit = ALL_SUITS.find(s => suitCounts[s] >= 5)!;
      const holeFlushCards = holeCards.filter(c => c.suit === flushSuit).map(c => c.rank).sort((a, b) => b - a);
      const boardFlushCards = communityCards.filter(c => c.suit === flushSuit).map(c => c.rank).sort((a, b) => b - a);

      // Check if Hero plays the board's 5-card flush
      if (
        boardFlushCards.length === 5 &&
        (holeFlushCards.length === 0 || holeFlushCards[0] < boardFlushCards[4])
      ) {
        return {
          category: 'board-pair-only',
          label: 'Playing Board Flush',
          strength: 18,
          usesHoleCardForMade: false,
        };
      }

      const heroFlushRank = holeFlushCards[0] || handEval.score[1];
      // 4-flush board weakens low single-card flushes
      const singleCardFourFlushPenalty = boardFlushCards.length >= 4 && heroFlushRank < 11 ? 14 : 0;
      const strength = Math.max(48, 70 + (heroFlushRank / 14) * 11 - singleCardFourFlushPenalty);
      return {
        category: 'flush',
        label: heroFlushRank === 14 ? 'Nut Flush' : `${handEval.name}`,
        strength,
        usesHoleCardForMade: true,
      };
    }

    case HandRankType.Straight: {
      const straightHigh = handEval.score[1];
      const usesHole = straightUsesHoleCard(holeCards, communityCards, straightHigh);
      if (!usesHole) {
        return {
          category: 'board-pair-only',
          label: 'Playing Board Straight',
          strength: 22,
          usesHoleCardForMade: false,
        };
      }
      const strength = 61 + (straightHigh / 14) * 9;
      return {
        category: 'straight',
        label: handEval.name,
        strength,
        usesHoleCardForMade: true,
      };
    }

    case HandRankType.ThreeOfAKind: {
      const tripRank = handEval.score[1];
      const holeCount = holeRankCounts.get(tripRank) || 0;
      const boardCount = boardRankCounts.get(tripRank) || 0;

      if (holeCount === 0 && boardCount === 3) {
        // Trips strictly on the board — Hero only holds high cards
        const kickerBonus = (hMax / 14) * 6 + (hMin / 14) * 2;
        return {
          category: 'board-pair-only',
          label: 'Board Trips (High Card)',
          strength: 4 + kickerBonus,
          usesHoleCardForMade: false,
        };
      }

      if (holeCount === 2) {
        // Pocket pair hit the board -> SET (disguised monster)
        const strength = 56 + (tripRank / 14) * 6;
        return {
          category: 'set',
          label: tripRank === highestBoardRank ? 'Top Set' : 'Set',
          strength,
          usesHoleCardForMade: true,
        };
      }

      // Trips on paired board (1 hole card + 2 board cards) -> kicker matters a lot
      const otherHoleRank = holeCards[0].rank === tripRank ? holeCards[1].rank : holeCards[0].rank;
      const strength = 48 + (tripRank / 14) * 4 + (otherHoleRank / 14) * 5;
      return {
        category: 'trips',
        label: otherHoleRank >= 12 ? 'Trips (Good Kicker)' : 'Trips (Weak Kicker)',
        strength,
        usesHoleCardForMade: true,
      };
    }

    case HandRankType.TwoPair: {
      const highPair = handEval.score[1];
      const lowPair = handEval.score[2];
      const highIsBoardOnly = (boardRankCounts.get(highPair) || 0) === 2 && (holeRankCounts.get(highPair) || 0) === 0;
      const lowIsBoardOnly = (boardRankCounts.get(lowPair) || 0) === 2 && (holeRankCounts.get(lowPair) || 0) === 0;

      if (highIsBoardOnly && lowIsBoardOnly) {
        // Double-paired board, Hero missed completely
        const kickerStrength = 3 + (hMax / 14) * 5;
        return {
          category: 'board-pair-only',
          label: 'Double-Paired Board (High Card)',
          strength: kickerStrength,
          usesHoleCardForMade: false,
        };
      }

      if (highIsBoardOnly || lowIsBoardOnly) {
        // Paired board + Hero holds one pair (pocket pair or paired another board card)
        const heroPairRank = highIsBoardOnly ? lowPair : highPair;
        // Effective strength is closer to a strong one-pair than true two-pair!
        if (heroPairRank > highestBoardRank) {
          return {
            category: 'two-pair-board-paired',
            label: 'Overpair (Paired Board)',
            strength: 38 + (heroPairRank / 14) * 4,
            usesHoleCardForMade: true,
          };
        }
        if (heroPairRank === highestBoardRank) {
          return {
            category: 'two-pair-board-paired',
            label: 'Top Two (Paired Board)',
            strength: 33 + (heroPairRank / 14) * 5,
            usesHoleCardForMade: true,
          };
        }
        if (heroPairRank >= secondBoardRank) {
          return {
            category: 'two-pair-board-paired',
            label: 'Two Pair (Paired Board)',
            strength: 24 + (heroPairRank / 14) * 5,
            usesHoleCardForMade: true,
          };
        }
        return {
          category: 'two-pair-board-paired',
          label: 'Low Two Pair (Paired Board)',
          strength: 18 + (heroPairRank / 14) * 4,
          usesHoleCardForMade: true,
        };
      }

      // True two pair using both hole cards
      const isTopTwo = highPair === highestBoardRank && lowPair === secondBoardRank;
      if (isTopTwo) {
        return {
          category: 'two-pair-top',
          label: 'Top Two Pair',
          strength: 49 + (highPair / 14) * 4,
          usesHoleCardForMade: true,
        };
      }
      return {
        category: 'two-pair-other',
        label: highPair === highestBoardRank ? 'Top & Bottom Two' : 'Two Pair',
        strength: 42 + (highPair / 14) * 4 + (lowPair / 14) * 2,
        usesHoleCardForMade: true,
      };
    }

    case HandRankType.OnePair: {
      const pairRank = handEval.score[1];
      const boardPairCount = boardRankCounts.get(pairRank) || 0;
      const holePairCount = holeRankCounts.get(pairRank) || 0;

      // CRITICAL BUG FIX: Board pair with neither hole card pairing it!
      if (boardPairCount === 2 && holePairCount === 0) {
        const overcards = holeCards.filter(c => c.rank > highestBoardRank).length;
        const strength = 3 + (hMax / 14) * 5 + overcards * 1.2;
        return {
          category: 'board-pair-only',
          label: hMax === 14 ? 'Ace High (Paired Board)' : 'High Card (Paired Board)',
          strength,
          usesHoleCardForMade: false,
        };
      }

      if (isPocketPair) {
        if (pairRank > highestBoardRank) {
          return {
            category: 'overpair',
            label: 'Overpair',
            strength: 36 + (pairRank / 14) * 6, // ~39–42
            usesHoleCardForMade: true,
          };
        }
        if (pairRank > secondBoardRank) {
          return {
            category: 'second-pair',
            label: 'Middle Pocket Pair',
            strength: 22 + (pairRank / 14) * 4,
            usesHoleCardForMade: true,
          };
        }
        if (pairRank < lowestBoardRank) {
          return {
            category: 'underpair',
            label: 'Underpair',
            strength: 12 + (pairRank / 14) * 4,
            usesHoleCardForMade: true,
          };
        }
        return {
          category: 'bottom-pair',
          label: 'Low Pocket Pair',
          strength: 15 + (pairRank / 14) * 4,
          usesHoleCardForMade: true,
        };
      }

      // Paired one board card
      const kickerRank = holeCards[0].rank === pairRank ? holeCards[1].rank : holeCards[0].rank;
      if (pairRank === highestBoardRank) {
        const goodKicker = kickerRank >= 10 || (pairRank === 14 && kickerRank >= 11);
        if (goodKicker) {
          return {
            category: 'top-pair-good',
            label: kickerRank === 14 || (pairRank === 14 && kickerRank === 13) ? 'Top Pair Top Kicker' : 'Top Pair (Good Kicker)',
            strength: 31 + (kickerRank / 14) * 6, // 35–37
            usesHoleCardForMade: true,
          };
        }
        return {
          category: 'top-pair-weak',
          label: 'Top Pair (Weak Kicker)',
          strength: 25 + (kickerRank / 14) * 5, // 26–30
          usesHoleCardForMade: true,
        };
      }

      if (pairRank === secondBoardRank) {
        return {
          category: 'second-pair',
          label: kickerRank >= 12 ? 'Second Pair (Good Kicker)' : 'Second Pair',
          strength: 17 + (pairRank / 14) * 3 + (kickerRank / 14) * 3,
          usesHoleCardForMade: true,
        };
      }

      return {
        category: 'bottom-pair',
        label: 'Bottom Pair',
        strength: 11 + (pairRank / 14) * 3 + (kickerRank / 14) * 2,
        usesHoleCardForMade: true,
      };
    }

    case HandRankType.HighCard:
    default: {
      const overcards = holeCards.filter(c => c.rank > highestBoardRank).length;
      const strength = (hMax / 14) * 4 + (hMin / 14) * 1.5 + overcards * 1.2;
      return {
        category: 'high-card',
        label: hMax === 14 ? 'Ace High' : 'High Card',
        strength,
        usesHoleCardForMade: false,
      };
    }
  }
}

/**
 * Hole-card-verified draw, combo-draw, and clean/dirty outs analysis.
 * Always returns zero draws on the river (5 community cards).
 */
export function analyzeDraws(
  holeCards: Card[],
  communityCards: Card[],
  handEval?: HandEvaluation,
  boardTexture?: BoardTexture
): DrawAnalysis {
  const empty: DrawAnalysis = {
    hasFlushDraw: false,
    isNutFlushDraw: false,
    flushDrawSuit: null,
    hasOESD: false,
    hasGutshot: false,
    isNutStraightDraw: false,
    hasBackdoorFlush: false,
    hasBackdoorStraight: false,
    overcardCount: 0,
    isComboDraw: false,
    cleanOuts: 0,
    dirtyOuts: 0,
    totalOuts: 0,
    drawLabels: [],
    drawStrengthBonus: 0,
  };

  // No draws on preflop (<3) or river (5 cards)
  if (communityCards.length < 3 || communityCards.length >= 5 || holeCards.length !== 2) {
    return empty;
  }

  const isFlop = communityCards.length === 3;
  const currentEval = handEval ?? evaluate7CardHand(holeCards, communityCards);
  const texture = boardTexture ?? analyzeBoardTexture(communityCards);

  const boardRankCounts = new Map<number, number>();
  const boardSuitCounts: Record<Suit, number> = { H: 0, D: 0, C: 0, S: 0 };
  let highestBoardRank = 0;
  for (const c of communityCards) {
    boardRankCounts.set(c.rank, (boardRankCounts.get(c.rank) || 0) + 1);
    boardSuitCounts[c.suit]++;
    if (c.rank > highestBoardRank) highestBoardRank = c.rank;
  }

  const holeSuitCounts: Record<Suit, number> = { H: 0, D: 0, C: 0, S: 0 };
  for (const c of holeCards) holeSuitCounts[c.suit]++;

  // Overcards (only count unpaired overcards above board's highest card)
  const overcardCount = holeCards.filter(
    c => c.rank > highestBoardRank && !boardRankCounts.has(c.rank)
  ).length;

  // 1. Flush Draw (must use >= 1 hole card!)
  let hasFlushDraw = false;
  let isNutFlushDraw = false;
  let flushDrawSuit: Suit | null = null;
  let hasBackdoorFlush = false;

  if (currentEval.type < HandRankType.Flush) {
    for (const s of ALL_SUITS) {
      const holeCnt = holeSuitCounts[s];
      const totalCnt = holeCnt + boardSuitCounts[s];
      if (holeCnt >= 1 && totalCnt === 4) {
        hasFlushDraw = true;
        flushDrawSuit = s;
        // Check if nut flush draw: highest card of suit `s` not on board is in Hero's hand
        const boardSuitRanks = new Set(communityCards.filter(c => c.suit === s).map(c => c.rank));
        const holeSuitRanks = new Set(holeCards.filter(c => c.suit === s).map(c => c.rank));
        let highestUnseenOnBoard = 14;
        while (boardSuitRanks.has(highestUnseenOnBoard as Rank) && highestUnseenOnBoard >= 2) {
          highestUnseenOnBoard--;
        }
        if (holeSuitRanks.has(highestUnseenOnBoard as Rank)) {
          isNutFlushDraw = true;
        }
        break;
      }
      if (isFlop && holeCnt >= 1 && totalCnt === 3 && (holeCnt === 2 || holeCards.some(c => c.suit === s && c.rank >= 11))) {
        hasBackdoorFlush = true;
      }
    }
  }

  // 2. Exact next-card enumeration for Straight Draws + Clean/Dirty Outs
  const knownKeys = new Set<string>();
  for (const c of holeCards) knownKeys.add(`${c.rank}-${c.suit}`);
  for (const c of communityCards) knownKeys.add(`${c.rank}-${c.suit}`);

  const straightOutRanks = new Set<number>();
  let nutStraightOutFound = false;

  let cleanOuts = 0;
  let dirtyOuts = 0;

  // Current baseline hand evaluation (on 5 or 6 cards, compare against adding 1 card)
  const currentType = currentEval.type;
  const currentMadeUsesHole = classifyMadeHand(holeCards, communityCards, currentEval).usesHoleCardForMade;

  // Determine what rank improvements count as meaningful "outs"
  const needImprovementToType = (nextType: HandRankType, nextCard: Card): boolean => {
    if (nextType > currentType) {
      // Ensure the improvement isn't purely a board-only hand (e.g. board pairs itself)
      const nextBoard = [...communityCards, nextCard];
      const nextEval = evaluate7CardHand(holeCards, nextBoard);
      const nextClassified = classifyMadeHand(holeCards, nextBoard, nextEval);
      if (!nextClassified.usesHoleCardForMade) return false;

      // Don't count a board-pair-only -> two-pair-board-paired unless Hero's hole card paired
      if (currentType === HandRankType.OnePair && !currentMadeUsesHole && nextType === HandRankType.TwoPair) {
        return holeCards.some(h => h.rank === nextCard.rank);
      }
      return true;
    }
    // If Hero currently has a board-pair-only (doesn't use hole card), hitting a hole-card pair is an out!
    if (!currentMadeUsesHole && holeCards.some(h => h.rank === nextCard.rank)) {
      return true;
    }
    return false;
  };

  const isOutDirty = (nextCard: Card, nextType: HandRankType): boolean => {
    // 1. Out completes a 3-flush or 4-flush on board and Hero does NOT make a flush (or better)
    const newSuitCnt = boardSuitCounts[nextCard.suit] + 1;
    if (nextType < HandRankType.Flush && newSuitCnt >= 3 && (newSuitCnt >= 4 || texture.flushTexture === 'two-tone')) {
      return true;
    }
    // 2. Out pairs the board when Hero is making a Straight or Flush (full house risk)
    const pairsBoard = (boardRankCounts.get(nextCard.rank) || 0) >= 1;
    if (pairsBoard && (nextType === HandRankType.Straight || nextType === HandRankType.Flush)) {
      return true;
    }
    // 3. Out creates a 4-straight on the board when Hero only makes OnePair/TwoPair/Trips
    if (nextType <= HandRankType.ThreeOfAKind) {
      const nextBoardRanks = Array.from(new Set([...communityCards.map(c => c.rank), nextCard.rank])).sort((a, b) => a - b);
      const withAce = nextBoardRanks.includes(14) ? [1, ...nextBoardRanks] : nextBoardRanks;
      for (let i = 0; i <= withAce.length - 4; i++) {
        if (withAce[i + 3] - withAce[i] <= 4) return true;
      }
    }
    return false;
  };

  // Pre-encode known cards for fast checks when possible, and check straight/flush outs directly
  const holeRanks = holeCards.map(c => c.rank);
  const boardRanks = communityCards.map(c => c.rank);
  const currentStraightHigh = bestStraightFromRanks([...holeRanks, ...boardRanks]);

  for (const suit of ALL_SUITS) {
    for (let rank = 2; rank <= 14; rank++) {
      const key = `${rank}-${suit}`;
      if (knownKeys.has(key)) continue;
      const nextCard: Card = { rank: rank as Rank, suit };

      // Check straight draw out (uses hole card & better than board-only straight)
      if (currentType < HandRankType.Straight) {
        const nextAllStraight = bestStraightFromRanks([...holeRanks, ...boardRanks, rank]);
        const nextBoardStraight = bestStraightFromRanks([...boardRanks, rank]);
        if (nextAllStraight > currentStraightHigh && nextAllStraight > nextBoardStraight) {
          straightOutRanks.add(rank);
          // Check if it's the highest possible straight on that resulting board
          const nextBoardPlus = [...boardRanks, rank];
          let maxPossibleStraight = nextAllStraight;
          for (let r1 = 14; r1 >= 2; r1--) {
            for (let r2 = r1 - 1; r2 >= 2; r2--) {
              const sHigh = bestStraightFromRanks([...nextBoardPlus, r1, r2]);
              if (sHigh > maxPossibleStraight) maxPossibleStraight = sHigh;
            }
          }
          if (nextAllStraight >= maxPossibleStraight) {
            nutStraightOutFound = true;
          }
        }
      }

      // Compute fast 6-card / 5-card evaluation via evaluate7CardFastEncoded when 5 cards + 1 = 6 cards or 4 + 1 = 5
      // For exactness on 5- or 6-card sets (flop+1 = 6, turn+1 = 7), evaluate7CardHand is already fast for 47 iterations (<0.3ms),
      // and on turn (7 cards) we can use evaluate7CardFastEncoded!
      let nextType: HandRankType;
      if (communityCards.length === 4) {
        const score = evaluate7CardFastEncoded(
          encodeCard(holeCards[0]),
          encodeCard(holeCards[1]),
          encodeCard(communityCards[0]),
          encodeCard(communityCards[1]),
          encodeCard(communityCards[2]),
          encodeCard(communityCards[3]),
          encodeCard(nextCard)
        );
        nextType = (score >> 20) as HandRankType;
      } else {
        // 6 cards (flop + 1 card)
        nextType = evaluate7CardHand(holeCards, [...communityCards, nextCard]).type;
      }

      // Only count meaningful outs:
      // - For high card / board-pair-only: flush, straight, or overcard pairing
      // - For made pairs/two-pair/trips: improving hand category (e.g., pair -> two-pair/trips/straight/flush, two-pair -> boat)
      const isFlushOut = hasFlushDraw && suit === flushDrawSuit;
      const isStraightOut = straightOutRanks.has(rank) && currentType < HandRankType.Straight;
      const isOvercardOut =
        (!currentMadeUsesHole || currentType === HandRankType.HighCard) &&
        overcardCount > 0 &&
        holeCards.some(h => h.rank === rank && h.rank > highestBoardRank);

      const isMadeImprovementOut =
        currentMadeUsesHole &&
        currentType >= HandRankType.OnePair &&
        currentType <= HandRankType.ThreeOfAKind &&
        needImprovementToType(nextType, nextCard);

      if (isFlushOut || isStraightOut || isOvercardOut || isMadeImprovementOut) {
        // Check if dirty
        const effectiveTargetType = isFlushOut
          ? HandRankType.Flush
          : isStraightOut
            ? HandRankType.Straight
            : nextType;

        if (isOutDirty(nextCard, effectiveTargetType)) {
          dirtyOuts++;
        } else {
          cleanOuts++;
        }
      }
    }
  }

  const hasOESD = straightOutRanks.size >= 2;
  const hasGutshot = straightOutRanks.size === 1;
  const isNutStraightDraw = (hasOESD || hasGutshot) && nutStraightOutFound;

  // Backdoor straight draw on flop (no current straight draw, but 3 ranks including >=1 hole card in a span of 4)
  let hasBackdoorStraight = false;
  if (isFlop && !hasOESD && !hasGutshot && currentType < HandRankType.Straight) {
    const allUnique = Array.from(new Set([...holeRanks, ...boardRanks])).sort((a, b) => a - b);
    const withAce = allUnique.includes(14) ? [1, ...allUnique] : allUnique;
    const holeSet = new Set<number>(holeRanks);
    if (holeSet.has(14)) holeSet.add(1);
    for (let i = 0; i <= withAce.length - 3; i++) {
      const sub = withAce.slice(i, i + 3);
      if (sub[2] - sub[0] <= 4 && sub.some(r => holeSet.has(r))) {
        hasBackdoorStraight = true;
        break;
      }
    }
  }

  const isMadePairOrBetter = currentMadeUsesHole && currentType >= HandRankType.OnePair;
  const isComboDraw =
    (hasFlushDraw && (hasOESD || hasGutshot)) ||
    (isMadePairOrBetter && (hasFlushDraw || hasOESD));

  // Build draw labels
  const drawLabels: string[] = [];
  if (hasFlushDraw) drawLabels.push(isNutFlushDraw ? 'Nut Flush Draw' : 'Flush Draw');
  if (hasOESD) drawLabels.push(isNutStraightDraw ? 'Nut OESD' : 'OESD');
  else if (hasGutshot) drawLabels.push('Gutshot');
  if (overcardCount === 2 && !isMadePairOrBetter) drawLabels.push('2 Overcards');
  else if (overcardCount === 1 && !isMadePairOrBetter && holeCards.some(c => c.rank === 14)) drawLabels.push('Ace Overcard');
  if (hasBackdoorFlush && !hasFlushDraw) drawLabels.push('BD Flush');
  if (hasBackdoorStraight && !hasOESD && !hasGutshot) drawLabels.push('BD Straight');

  // Compute draw strength bonus (calibrated to the 0..100 postflop strength scale)
  const streetFactor = isFlop ? 1.0 : 0.56;
  let drawStrengthBonus = 0;

  if (hasFlushDraw) {
    drawStrengthBonus += (isNutFlushDraw ? 23 : 19) * streetFactor;
  }
  if (hasOESD) {
    drawStrengthBonus += (isNutStraightDraw ? 18 : 15) * streetFactor;
  } else if (hasGutshot) {
    drawStrengthBonus += 8 * streetFactor;
  }
  if (hasFlushDraw && hasOESD) {
    // Monster 15-out combo draw gets extra equity synergy
    drawStrengthBonus += 5 * streetFactor;
  }
  if (!isMadePairOrBetter && overcardCount > 0) {
    const ocValue = texture.wetness === 'dry' ? 4.5 : 2.5;
    drawStrengthBonus += overcardCount * ocValue * streetFactor;
  }
  if (isFlop) {
    if (hasBackdoorFlush && !hasFlushDraw) drawStrengthBonus += 2.5;
    if (hasBackdoorStraight && !hasOESD && !hasGutshot) drawStrengthBonus += 1.5;
  }

  // Discount draw bonus if board is paired (flush/straight draws lose value vs full house redraws)
  if (texture.pairing !== 'unpaired' && (hasFlushDraw || hasOESD || hasGutshot)) {
    drawStrengthBonus *= 0.78;
  }

  // Slight discount when draws are mostly dirty
  const totalOuts = cleanOuts + dirtyOuts;
  if (totalOuts > 0 && dirtyOuts > cleanOuts) {
    drawStrengthBonus *= 0.85;
  }

  return {
    hasFlushDraw,
    isNutFlushDraw,
    flushDrawSuit,
    hasOESD,
    hasGutshot,
    isNutStraightDraw,
    hasBackdoorFlush,
    hasBackdoorStraight,
    overcardCount,
    isComboDraw,
    cleanOuts,
    dirtyOuts,
    totalOuts,
    drawLabels,
    drawStrengthBonus,
  };
}

/**
 * Complete post-flop hand & board analysis used by both AI and Live Stats UI.
 */
export function analyzePostFlopHand(
  holeCards: Card[],
  communityCards: Card[]
): PostFlopHandAnalysis {
  const handEval = evaluate7CardHand(holeCards, communityCards);
  const boardTexture = analyzeBoardTexture(communityCards);
  const classified = classifyMadeHand(holeCards, communityCards, handEval);
  const draws = analyzeDraws(holeCards, communityCards, handEval, boardTexture);

  let madeStrength = classified.strength;

  // Apply board danger discounts to vulnerable made hands (One Pair, Two Pair, Set/Trips)
  // only when the board actually carries 4-flush / 4-straight / monotone danger.
  const isRiver = communityCards.length >= 5;
  const isTurn = communityCards.length === 4;

  if (classified.usesHoleCardForMade && handEval.type <= HandRankType.ThreeOfAKind && handEval.type >= HandRankType.OnePair) {
    if (boardTexture.fourToFlush || boardTexture.fourToStraight) {
      if (isRiver) {
        if (handEval.type === HandRankType.ThreeOfAKind) madeStrength = Math.max(14, madeStrength - 20);
        else if (handEval.type === HandRankType.TwoPair) madeStrength = Math.max(10, madeStrength - 24);
        else madeStrength = Math.max(6, madeStrength - 22);
      } else if (isTurn) {
        if (handEval.type === HandRankType.ThreeOfAKind) madeStrength = Math.max(20, madeStrength - 10);
        else if (handEval.type === HandRankType.TwoPair) madeStrength = Math.max(15, madeStrength - 13);
        else madeStrength = Math.max(9, madeStrength - 14);
      }
    } else if (boardTexture.flushTexture === 'monotone' && handEval.type === HandRankType.OnePair) {
      madeStrength = Math.max(10, madeStrength - (isRiver ? 10 : 5));
    }
  }

  // Combine made hand + draw bonus (no draw bonus on river since analyzeDraws returns 0)
  // For made hands + draws, blend sub-additively so Pair + Nut FD becomes a monster (~48-55) without exceeding Flushes.
  let combinedStrength = madeStrength;
  if (draws.drawStrengthBonus > 0) {
    if (classified.usesHoleCardForMade && handEval.type >= HandRankType.OnePair) {
      combinedStrength = Math.min(64, madeStrength + draws.drawStrengthBonus * 0.78);
    } else {
      combinedStrength = Math.min(54, madeStrength * 0.45 + draws.drawStrengthBonus);
    }
  }

  const badges: string[] = [classified.label, ...draws.drawLabels];

  return {
    handEval,
    boardTexture,
    madeCategory: classified.category,
    madeLabel: classified.label,
    madeStrength,
    draws,
    combinedStrength,
    usesHoleCardForMade: classified.usesHoleCardForMade,
    badges,
  };
}
