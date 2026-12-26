import type { Card, Rank, Suit } from './deck';
import { HandRankType, evaluate7CardHand } from './evaluator';
import type { HandEvaluation } from './evaluator';
import type { Player } from './gameEngine';


export interface AIProfile {
  name: string;
  style: 'TAG' | 'LAG' | 'TP' | 'LP' | 'STANDARD' | 'NIT';
  isPositionAware: boolean;
  baseChenThreshold: number;  // Chen score needed to play (call preflop)
  raiseChenThreshold: number; // Chen score needed to raise preflop
  randomnessFactor: number;   // Amount of random variance (noise) in hand selection
  postFlopAggression: number; // 0.0 (passive) to 1.0 (very aggressive)
  historyAwareness: number;   // 0.0 (none) to 1.0 (highly aware)
}

export const AI_PROFILES: AIProfile[] = [
  {
    name: "Shark Sam",
    style: 'TAG',
    isPositionAware: true,
    baseChenThreshold: 5.0,
    raiseChenThreshold: 8.5,
    randomnessFactor: 1.0,
    postFlopAggression: 0.75,
    historyAwareness: 0.90,
  },
  {
    name: "Maniac Mike",
    style: 'LAG',
    isPositionAware: false,
    baseChenThreshold: 3.0,
    raiseChenThreshold: 5.0,
    randomnessFactor: 1.5,
    postFlopAggression: 0.90,
    historyAwareness: 0.20,
  },
  {
    name: "Calling Station Carl",
    style: 'LP',
    isPositionAware: false,
    baseChenThreshold: 3.0,
    raiseChenThreshold: 11.0, // Rarely raises
    randomnessFactor: 1.0,
    postFlopAggression: 0.15,
    historyAwareness: 0.20,
  },
  {
    name: "Rock Rocky",
    style: 'NIT',
    isPositionAware: true,
    baseChenThreshold: 7.5,
    raiseChenThreshold: 9.5,
    randomnessFactor: 0.5,
    postFlopAggression: 0.40,
    historyAwareness: 0.70,
  },
  {
    name: "Position Pete",
    style: 'TAG',
    isPositionAware: true,
    baseChenThreshold: 4.5, // Modified heavily by position
    raiseChenThreshold: 8.0,
    randomnessFactor: 1.0,
    postFlopAggression: 0.80,
    historyAwareness: 0.80,
  },
  {
    name: "Normal Ned",
    style: 'STANDARD',
    isPositionAware: true,
    baseChenThreshold: 4.0,
    raiseChenThreshold: 7.0,
    randomnessFactor: 1.2,
    postFlopAggression: 0.50,
    historyAwareness: 0.40,
  }
];


// Compute Chen Formula Score (0 - 20 range)
export function calculateChenScore(cards: Card[]): number {
  if (cards.length !== 2) return 0;

  const c1 = cards[0];
  const c2 = cards[1];

  const r1 = Math.max(c1.rank, c2.rank) as Rank;
  const r2 = Math.min(c1.rank, c2.rank) as Rank;

  // 1. High card score
  let score = 0;
  if (r1 === 14) score = 10;
  else if (r1 === 13) score = 8;
  else if (r1 === 12) score = 7;
  else if (r1 === 11) score = 6;
  else score = r1 / 2;

  // 2. Pairs
  const isPair = r1 === r2;
  if (isPair) {
    score = score * 2;
    if (score < 5) score = 5;
  }

  // 3. Suited
  const isSuited = c1.suit === c2.suit;
  if (isSuited) {
    score += 2;
  }

  // 4. Closeness (Gaps)
  if (!isPair) {
    const gap = r1 - r2 - 1;
    if (gap === 0) {
      score += 0; // Connected
    } else if (gap === 1) {
      score -= 1;
    } else if (gap === 2) {
      score -= 2;
    } else if (gap === 3) {
      score -= 4;
    } else {
      score -= 5;
    }

    // Add 1 if connected or 1-gap and both cards are lower than Queen
    if (gap <= 1 && r1 < 12) {
      score += 1;
    }
  }

  return Math.max(0, score);
}

// Get position modifier for a seat relative to the dealer button (BTN)
// Positive means tighter (needs better cards), Negative means looser (can play worse cards)
export function getPositionModifier(seatIndex: number, btnIndex: number, tableSize = 8): number {
  // Distance clockwise from BTN
  const dist = (seatIndex - btnIndex + tableSize) % tableSize;

  if (dist === 0) return -1.5;      // BTN: Late Position, very loose
  if (dist === 7) return -1.0;      // Cutoff: Late Position, loose
  if (dist === 1) return 0.5;       // SB: Blinds, slightly tighter (acts out of position postflop)
  if (dist === 2) return 0.0;       // BB: Blinds, neutral (already posted BB)
  if (dist === 3) return 1.5;       // UTG: Early Position, very tight
  if (dist === 4) return 1.0;       // UTG+1: Early Position, tight
  if (dist === 5) return 0.5;       // MP1: Middle Position, standard/slightly tight
  if (dist === 6) return 0.0;       // MP2: Middle Position, standard

  return 0;
}

// Helper to analyze board danger (straight/flush threats)
export function analyzeBoardDanger(communityCards: Card[]): {
  fourToFlush: boolean;
  fourToStraight: boolean;
} {
  if (communityCards.length < 4) {
    return { fourToFlush: false, fourToStraight: false };
  }

  // 1. Check 4 to a flush on the board
  const suitCounts: Record<string, number> = { H: 0, D: 0, C: 0, S: 0 };
  for (const c of communityCards) {
    suitCounts[c.suit] = (suitCounts[c.suit] || 0) + 1;
  }
  const fourToFlush = Object.values(suitCounts).some(count => count >= 4);

  // 2. Check 4 to a straight on the board
  const ranks = Array.from(new Set(communityCards.map(c => c.rank))).sort((a, b) => a - b);
  let fourToStraight = false;

  // Include Ace as 1 for straight checks
  const ranksWithAce: number[] = [...ranks];
  if (ranksWithAce.includes(14)) {
    ranksWithAce.unshift(1);
  }

  // A 4-card straight on the board means 4 ranks with a span of 3 or 4
  // (e.g. 3-4-5-7 has span 7-3 = 4, missing 6: 4 ranks in span of 5)
  // (e.g. 3-4-5-6 has span 6-3 = 3, open ended: 4 ranks in span of 4)
  for (let i = 0; i <= ranksWithAce.length - 4; i++) {
    const sub = ranksWithAce.slice(i, i + 4);
    const span = sub[3] - sub[0];
    if (span <= 4) {
      fourToStraight = true;
      break;
    }
  }

  return { fourToFlush, fourToStraight };
}

// Post-flop Hand Strength Score (0 to 100)
export function calculatePostFlopStrength(
  holeCards: Card[],
  communityCards: Card[]
): { strength: number; handEval: HandEvaluation } {
  const handEval = evaluate7CardHand(holeCards, communityCards);
  const boardRanks = communityCards.map(c => c.rank).sort((a, b) => b - a);
  const highestBoardRank = boardRanks[0] || 0;

  let strength = 0;

  switch (handEval.type) {
    case HandRankType.StraightFlush:
      strength = 95 + (handEval.score[1] / 14) * 5;
      break;
    case HandRankType.FourOfAKind:
      strength = 90 + (handEval.score[1] / 14) * 4 + (handEval.score[2] / 14);
      break;
    case HandRankType.FullHouse:
      strength = 80 + (handEval.score[1] / 14) * 8 + (handEval.score[2] / 14) * 2;
      break;
    case HandRankType.Flush:
      strength = 70 + (handEval.score[1] / 14) * 10;
      break;
    case HandRankType.Straight:
      strength = 60 + (handEval.score[1] / 14) * 10;
      break;
    case HandRankType.ThreeOfAKind:
      strength = 50 + (handEval.score[1] / 14) * 8 + (handEval.score[2] / 14) * 2;
      break;
    case HandRankType.TwoPair:
      const highPair = handEval.score[1];
      const lowPair = handEval.score[2];
      const isTopTwo = highPair >= highestBoardRank && lowPair >= (boardRanks[1] || 0);
      strength = isTopTwo ? 48 : 35 + (highPair / 14) * 8 + (lowPair / 14) * 4;
      break;
    case HandRankType.OnePair:
      const pairRank = handEval.score[1];
      const kickerRank = handEval.score[2];

      const isOverpair = pairRank > highestBoardRank;
      const isTopPair = pairRank === highestBoardRank;

      if (isOverpair) {
        strength = 33 + (pairRank / 14) * 2;
      } else if (isTopPair) {
        strength = 25 + (kickerRank / 14) * 7; // up to 32 with Ace kicker
      } else if (pairRank >= (boardRanks[1] || 0)) {
        strength = 15 + (pairRank / 14) * 5;   // Second/Middle pair
      } else {
        strength = 8 + (pairRank / 14) * 4;    // Bottom pair
      }
      break;
    case HandRankType.HighCard:
    default:
      // Evaluate draws
      const draws = evaluateDraws(holeCards, communityCards);
      if (draws.flushDraw) {
        // 4 cards to a flush. Very strong draw on flop (15 outs), slightly less on turn (9 outs)
        strength = communityCards.length === 3 ? 22 : 12;
      } else if (draws.straightDrawOESD) {
        // Open ended straight draw (8 outs)
        strength = communityCards.length === 3 ? 18 : 10;
      } else if (draws.straightDrawGutshot) {
        // Gutshot (4 outs)
        strength = communityCards.length === 3 ? 8 : 4;
      } else {
        // Pure high card
        const highCard = handEval.score[1];
        strength = (highCard / 14) * 5; // max 5
      }
      break;
  }

  // Apply board danger discounts for vulnerable made hands (One Pair, Two Pair, Three of a Kind)
  // when 4-to-a-straight or 4-to-a-flush are present on the board
  const danger = analyzeBoardDanger(communityCards);
  if (danger.fourToFlush || danger.fourToStraight) {
    const isRiver = communityCards.length === 5;
    const isTurn = communityCards.length === 4;

    if (isRiver) {
      if (handEval.type === HandRankType.ThreeOfAKind) {
        strength = Math.max(10, strength - 20);
      } else if (handEval.type === HandRankType.TwoPair) {
        strength = Math.max(8, strength - 25);
      } else if (handEval.type === HandRankType.OnePair) {
        strength = Math.max(5, strength - 28);
      }
    } else if (isTurn) {
      if (handEval.type === HandRankType.ThreeOfAKind) {
        strength = Math.max(15, strength - 10);
      } else if (handEval.type === HandRankType.TwoPair) {
        strength = Math.max(12, strength - 15);
      } else if (handEval.type === HandRankType.OnePair) {
        strength = Math.max(8, strength - 18);
      }
    }
  }

  return { strength, handEval };
}

// Helper to find draws (straight/flush)
function evaluateDraws(holeCards: Card[], communityCards: Card[]) {
  const allCards = [...holeCards, ...communityCards];

  // 1. Flush Draw
  const suitCounts: Record<Suit, number> = { H: 0, D: 0, C: 0, S: 0 };
  for (const c of allCards) {
    suitCounts[c.suit]++;
  }
  const flushDraw = Object.values(suitCounts).some(count => count === 4);

  // 2. Straight Draw (OESD or Gutshot)
  const uniqueRanks: number[] = Array.from(new Set(allCards.map(c => c.rank))).sort((a, b) => a - b);

  let straightDrawOESD = false;
  let straightDrawGutshot = false;

  // Include Ace as 1 for straight checks (1, 2, 3, 4, 5)
  if (uniqueRanks.includes(14)) {
    uniqueRanks.unshift(1); // Add Ace as rank 1
  }

  // Check for 4-card straights
  for (let i = 0; i <= uniqueRanks.length - 4; i++) {
    const sub = uniqueRanks.slice(i, i + 4);
    const span = sub[3] - sub[0];

    if (span === 3) {
      // 4 consecutive ranks (e.g. 5,6,7,8).
      // If it's not restricted at the ends (1,2,3,4 or 11,12,13,14 are 1-ended, so gutshot-like: 4 outs)
      const isOneEnded = sub[0] === 1 || sub[3] === 14;
      if (isOneEnded) {
        straightDrawGutshot = true;
      } else {
        straightDrawOESD = true;
      }
    } else if (span === 4) {
      // 4 cards in a span of 5 (e.g. 5,6,8,9 or 5,7,8,9 - gap in the middle: 4 outs)
      straightDrawGutshot = true;
    }
  }

  return { flushDraw, straightDrawOESD, straightDrawGutshot };
}

export function getPlayerPastAggression(player: Player, currentStreet: 'preflop' | 'flop' | 'turn' | 'river'): number {
  let aggression = 0;

  // Preflop aggression
  if (currentStreet !== 'preflop') {
    const hasPreflopRaise = player.streetActions?.preflop?.includes('raise') || (player.streetBets?.preflop ?? 0) >= 8;
    const hasPreflopBet = player.streetActions?.preflop?.includes('bet') || player.streetActions?.preflop?.includes('bb');
    if (hasPreflopRaise) {
      aggression += 1.5;
    } else if (hasPreflopBet) {
      aggression += 0.5;
    }
  }

  // Flop aggression
  if (currentStreet !== 'preflop' && currentStreet !== 'flop') {
    const hasFlopRaise = player.streetActions?.flop?.includes('raise');
    const hasFlopBet = player.streetActions?.flop?.includes('bet');
    if (hasFlopRaise) {
      aggression += 2.0;
    } else if (hasFlopBet) {
      aggression += 1.5;
    } else if (player.streetActions?.flop?.includes('call')) {
      aggression += 0.5;
    }
  }

  // Turn aggression
  if (currentStreet === 'river') {
    const hasTurnRaise = player.streetActions?.turn?.includes('raise');
    const hasTurnBet = player.streetActions?.turn?.includes('bet');
    if (hasTurnRaise) {
      aggression += 2.5;
    } else if (hasTurnBet) {
      aggression += 2.0;
    } else if (player.streetActions?.turn?.includes('call')) {
      aggression += 0.5;
    }
  }

  return aggression;
}

export function getPlayerPastWeakness(player: Player, currentStreet: 'preflop' | 'flop' | 'turn' | 'river'): number {
  let weakness = 0;

  // Flop weakness (checked preflop or just checked flop if we are on turn/river)
  if (currentStreet === 'turn' || currentStreet === 'river') {
    const hasFlopCheck = player.streetActions?.flop?.includes('check') && !player.streetActions?.flop?.includes('bet') && !player.streetActions?.flop?.includes('raise');
    if (hasFlopCheck) {
      weakness += 1.0;
    }
  }

  // Turn weakness (checked turn if we are on river)
  if (currentStreet === 'river') {
    const hasTurnCheck = player.streetActions?.turn?.includes('check') && !player.streetActions?.turn?.includes('bet') && !player.streetActions?.turn?.includes('raise');
    if (hasTurnCheck) {
      weakness += 1.0;
    }
  }

  return weakness;
}

// Main AI Decision Function
// Returns: 'fold' | 'call' | 'raise'
export function makeAIDecision(params: {
  profile: AIProfile;
  holeCards: Card[];
  communityCards: Card[];
  street: 'preflop' | 'flop' | 'turn' | 'river';
  toCall: number;              // Amount needed to call
  currentBet: number;          // Current bet on this street
  raisesCount: number;         // Number of raises on this street (cap check)
  btnIndex: number;            // Index of Dealer Button
  seatIndex: number;           // Index of AI player seat
  potSize: number;             // Current size of the pot
  minRaise: number;            // Increment to raise
  players?: Player[];          // List of players for history tracking
  historyAwarenessScale?: number; // Global scale multiplier
}): 'fold' | 'call' | 'raise' {
  const {
    profile, holeCards, communityCards, street, toCall, raisesCount,
    btnIndex, seatIndex, potSize, minRaise, currentBet, players, historyAwarenessScale = 1.0
  } = params;

  const isCapped = raisesCount >= 4;
  const activePlayersCount = players ? players.filter(p => p.isActive).length : 8;

  // PRE-FLOP DECISION
  if (street === 'preflop') {
    const baseScore = calculateChenScore(holeCards);

    // Add position modifier if position aware
    const posMod = profile.isPositionAware ? getPositionModifier(seatIndex, btnIndex, 8) : 0;

    // Add small random noise
    const noise = (Math.random() - 0.5) * profile.randomnessFactor;

    // Final thresholds
    let callThreshold = profile.baseChenThreshold + posMod + noise;
    let raiseThreshold = profile.raiseChenThreshold + posMod + noise;

    // 1. Pre-flop Field Size Modifier:
    // Tighten thresholds as more players are active (relative to heads-up/short-handed)
    const fieldSizePreflopMod = (activePlayersCount - 2) * 0.35;
    callThreshold += fieldSizePreflopMod;
    raiseThreshold += fieldSizePreflopMod;

    // Tighten up threshold if there's action in front of us
    if (toCall > 4) {
      // Someone raised. Add premium requirements
      callThreshold += 1.5;
      raiseThreshold += 2.0;
    }
    if (toCall > 8) {
      // Re-raised. Add even more premium requirements
      callThreshold += 2.0;
      raiseThreshold += 2.5;
    }

    // 2. Pre-flop Pot Odds Modifier:
    // If facing a bet/raise, adjust threshold based on preflop pot odds.
    if (toCall > 0) {
      const potRatio = Math.max(0.1, potSize / toCall);
      // Benchmarked against standard 2:1 odds pre-flop.
      // Better odds -> lower callThreshold (more willing to call).
      // Worse odds -> higher callThreshold.
      const preflopOddsMod = Math.log2(potRatio / 2.0) * 0.8;
      const cappedOddsMod = Math.max(-2.0, Math.min(2.0, preflopOddsMod));
      callThreshold -= cappedOddsMod;
    }

    // Additional caution on 3-bet / 4-bet streets preflop
    if (raisesCount >= 2) {
      callThreshold += 2.0;
      raiseThreshold += 3.5;
    }

    if (baseScore >= raiseThreshold && !isCapped) {
      return 'raise';
    } else if (baseScore >= callThreshold || toCall === 0) {
      return toCall === 0 ? 'call' : 'call'; // 'call' works as check if toCall is 0
    } else {
      // If we are in BB and toCall is 0 (or we checked), we call (which is checking)
      return toCall === 0 ? 'call' : 'fold';
    }
  }

  // POST-FLOP DECISION (Flop, Turn, River)
  const { strength } = calculatePostFlopStrength(holeCards, communityCards);

  // Aggression adjustment
  const agg = profile.postFlopAggression;

  // Random bluff factor: chance to raise/bet light or draw aggressively
  const bluffRoll = Math.random();
  // Disable bluffing on 3-bet/4-bet streets; players play cautiously
  const canBluff = raisesCount < 2;
  const isBluffing = canBluff && (bluffRoll < (agg * 0.12)); // max 12% bluff rate for maniac

  // Decide thresholds based on street and how much it costs to play
  let raiseCutoff = 45 - (agg * 15); // standard TAG needs 35+ strength to bet/raise
  let callCutoff = 22 - (agg * 10);  // standard TAG needs 15+ strength to call

  // 1. Post-flop Field Size Modifier:
  // Tighten thresholds in multi-way pots to play more defensively (hand values are diluted).
  const fieldSizePostflopMod = (activePlayersCount - 2) * 2.0;
  callCutoff += fieldSizePostflopMod;
  raiseCutoff += fieldSizePostflopMod;

  // 2. Adjust based on the size of the bet we are facing and pot odds
  if (toCall > 0) {
    // We are facing a bet. For raising, we adjust the threshold upwards since it's a re-raise.
    raiseCutoff += (toCall / minRaise) * 6;

    // For calling, we adjust based on pot odds.
    const potRatio = Math.max(0.1, potSize / toCall);
    // Benchmarked against standard 5:1 pot odds.
    // Better pot odds (ratio > 5) -> lower callCutoff (more likely to call).
    // Worse pot odds (ratio < 5) -> higher callCutoff (more likely to fold).
    const oddsAdjustment = Math.log2(potRatio / 5.0) * 8.0;
    const cappedOddsAdjustment = Math.max(-15, Math.min(15, oddsAdjustment));
    callCutoff -= cappedOddsAdjustment;
  }

  // History awareness adjustments
  const awareness = (profile.historyAwareness ?? 0.5) * historyAwarenessScale;

  if (players && players.length > 0 && awareness > 0) {
    if (toCall > 0) {
      // Facing a bet: tighten up against opponents who showed strength on prior streets
      const activeBettors = players.filter(p =>
        p.id !== seatIndex &&
        p.isActive &&
        p.currentStreetBet === currentBet &&
        currentBet > 0
      );

      let maxOpponentAgg = 0;
      for (const bettor of activeBettors) {
        const oppAgg = getPlayerPastAggression(bettor, street);
        if (oppAgg > maxOpponentAgg) {
          maxOpponentAgg = oppAgg;
        }
      }

      if (maxOpponentAgg > 0) {
        const callTighten = maxOpponentAgg * awareness * 5.0;
        const raiseTighten = maxOpponentAgg * awareness * 6.5;
        callCutoff += callTighten;
        raiseCutoff += raiseTighten;
      }
    } else {
      // Free to check/bet: exploit opponents showing weakness on prior streets
      const activeOpponents = players.filter(p => p.id !== seatIndex && p.isActive);
      let maxOpponentWeakness = 0;
      for (const opp of activeOpponents) {
        const oppWeak = getPlayerPastWeakness(opp, street);
        if (oppWeak > maxOpponentWeakness) {
          maxOpponentWeakness = oppWeak;
        }
      }

      if (maxOpponentWeakness > 0) {
        const raiseLoosen = maxOpponentWeakness * awareness * 6.0;
        raiseCutoff = Math.max(15, raiseCutoff - raiseLoosen); // limit how low we can go
      }
    }

    // A street that checks around indicates a weak/uncontested pot: increase AI aggression on subsequent streets
    let checkedAroundStreetsCount = 0;
    if (street === 'turn' || street === 'river') {
      const flopCheckedAround = players.every(p => (p.streetBets?.flop ?? 0) === 0);
      if (flopCheckedAround) {
        checkedAroundStreetsCount++;
      }
    }
    if (street === 'river') {
      const turnCheckedAround = players.every(p => (p.streetBets?.turn ?? 0) === 0);
      if (turnCheckedAround) {
        checkedAroundStreetsCount++;
      }
    }

    if (checkedAroundStreetsCount > 0) {
      const aggressionIncrease = checkedAroundStreetsCount * awareness * 8.0;
      raiseCutoff = Math.max(15, raiseCutoff - aggressionIncrease);

      const callLoosen = checkedAroundStreetsCount * awareness * 4.0;
      callCutoff = Math.max(10, callCutoff - callLoosen);
    }
  }

  // Additional caution on 3-bet / 4-bet streets postflop:
  // Players slow down and only raise with premium hands (Straight or better on most boards),
  // and call only with solid made hands (Two Pair / Three of a Kind or better on turn/river).
  if (raisesCount >= 2) {
    raiseCutoff = Math.max(raiseCutoff + 25, 65); // Needs Straight (60) or better (preferably Flush (70))
    if (street === 'flop') {
      // On flop, allow calling with strong draws (strength >= 18) or top pair/better
      callCutoff = Math.max(callCutoff + 10, 18);
    } else {
      // On turn/river, require strong made hands
      callCutoff = Math.max(callCutoff + 15, 35);
    }
  }

  // River is special: no more cards to come, draws are worthless
  if (street === 'river' && strength < 25) {
    // Hand strength must be actual pairs or better to call river bets, draws have failed
    callCutoff = Math.max(callCutoff, 25);
    raiseCutoff = Math.max(raiseCutoff, 50);
  }

  if ((strength >= raiseCutoff || isBluffing) && !isCapped) {
    return 'raise';
  } else if (strength >= callCutoff || toCall === 0) {
    return 'call'; // call / check
  } else {
    // If it's free to stay, we check (which translates to 'call' action with toCall=0)
    return toCall === 0 ? 'call' : 'fold';
  }
}

export const AI_NAMES = [
  "Sam", "Mike", "Carl", "Rocky", "Pete", "Ned", "Alex", "Jordan",
  "Taylor", "Morgan", "Chris", "Pat", "Terry", "Robin", "Casey",
  "Jamie", "Skyler", "Jesse", "Kim", "Kelly", "Dana", "Drew",
  "Ryan", "Avery", "Aiden", "Blair", "Gale", "Quinn"
];

interface StyleRanges {
  isPositionAware: boolean;
  baseChenThreshold: { min: number; max: number };
  raiseChenThreshold: { min: number; max: number };
  randomnessFactor: { min: number; max: number };
  postFlopAggression: { min: number; max: number };
  historyAwareness: { min: number; max: number };
}

export const STYLE_RANGES: Record<'TAG' | 'LAG' | 'LP' | 'STANDARD' | 'NIT', StyleRanges> = {
  STANDARD: {
    isPositionAware: true,
    baseChenThreshold: { min: 3.0, max: 4.5 },
    raiseChenThreshold: { min: 6.0, max: 7.5 },
    randomnessFactor: { min: 0.5, max: 1.5 },
    postFlopAggression: { min: 0.40, max: 0.60 },
    historyAwareness: { min: 0.35, max: 0.50 }
  },
  TAG: {
    isPositionAware: true,
    baseChenThreshold: { min: 4.5, max: 5.5 },
    raiseChenThreshold: { min: 7.5, max: 9.0 },
    randomnessFactor: { min: 0.5, max: 1.0 },
    postFlopAggression: { min: 0.70, max: 0.85 },
    historyAwareness: { min: 0.70, max: 0.95 }
  },
  LP: {
    isPositionAware: false,
    baseChenThreshold: { min: 2.5, max: 3.5 },
    raiseChenThreshold: { min: 9.0, max: 11.0 },
    randomnessFactor: { min: 0.8, max: 1.2 },
    postFlopAggression: { min: 0.10, max: 0.25 },
    historyAwareness: { min: 0.05, max: 0.25 }
  },
  LAG: {
    isPositionAware: false,
    baseChenThreshold: { min: 2.5, max: 3.5 },
    raiseChenThreshold: { min: 4.5, max: 5.0 },
    randomnessFactor: { min: 1.2, max: 1.8 },
    postFlopAggression: { min: 0.85, max: 0.95 },
    historyAwareness: { min: 0.10, max: 0.30 }
  },
  NIT: {
    isPositionAware: true,
    baseChenThreshold: { min: 7.0, max: 8.0 },
    raiseChenThreshold: { min: 9.0, max: 10.5 },
    randomnessFactor: { min: 0.3, max: 0.7 },
    postFlopAggression: { min: 0.30, max: 0.50 },
    historyAwareness: { min: 0.65, max: 0.85 }
  }
};

export function getRandomAIProfile(name?: string): AIProfile {
  const roll = Math.random() * 100;
  let style: 'TAG' | 'LAG' | 'LP' | 'STANDARD' | 'NIT';

  if (roll < 45) {
    style = 'STANDARD';
  } else if (roll < 65) {
    style = 'TAG';
  } else if (roll < 88) {
    style = 'LP';
  } else if (roll < 94) {
    style = 'LAG';
  } else {
    style = 'NIT';
  }

  const sample = (range: { min: number; max: number }, decimals = 1) => {
    const val = range.min + Math.random() * (range.max - range.min);
    const factor = Math.pow(10, decimals);
    return Math.round(val * factor) / factor;
  };

  const ranges = STYLE_RANGES[style];

  const isPositionAware = ranges.isPositionAware;
  const baseChenThreshold = sample(ranges.baseChenThreshold, 1);
  const raiseChenThreshold = sample(ranges.raiseChenThreshold, 1);
  const randomnessFactor = sample(ranges.randomnessFactor, 1);
  const postFlopAggression = sample(ranges.postFlopAggression, 2);
  const historyAwareness = sample(ranges.historyAwareness, 2);

  return {
    name: name || "AI Player",
    style,
    isPositionAware,
    baseChenThreshold,
    raiseChenThreshold,
    randomnessFactor,
    postFlopAggression,
    historyAwareness
  };
}

export function getRandomNames(count = 7): string[] {
  const shuffled = [...AI_NAMES].sort(() => Math.random() - 0.5);
  return shuffled.slice(0, count);
}

