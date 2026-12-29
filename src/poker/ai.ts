import type { Card, Rank } from './deck';
import type { ActionEvent, BettingStreet, Player } from './gameEngine';
import { decidePostflop } from './postflopAI';
import type { OpponentRead } from './postflopAI';
import { CANONICAL_HANDS } from './preflopModel';
import type { SessionMemory } from './sessionMemory';
import { getPlayerObservedRates } from './sessionMemory';

export type PreflopQuirk =
  | 'balanced'
  | 'suited-lover'
  | 'paint-chaser'
  | 'connector-gambler'
  | 'wild-card';

export interface AIProfile {
  name: string;
  style: 'TAG' | 'LAG' | 'TP' | 'LP' | 'STANDARD' | 'NIT';
  isPositionAware: boolean;
  baseChenThreshold: number;  // Chen score needed to play (call preflop)
  raiseChenThreshold: number; // Chen score needed to raise preflop
  randomnessFactor: number;   // Amount of random variance (noise) in hand selection
  postFlopAggression: number; // 0.0 (passive) to 1.0 (very aggressive)
  historyAwareness: number;   // 0.0 (none) to 1.0 (highly aware)
  preflopQuirk?: PreflopQuirk; // Recreational preflop hand-taste distortion (for loose/rec styles)
  tiltProne?: boolean;        // Can temporarily tilt after a big losing hand
  positionInelastic?: boolean; // Plays much the same preflop range from every seat (common in live games)
}

/**
 * Fixed named archetype presets used ONLY as deterministic test fixtures in
 * `scripts/verify.ts` (and `AI_PROFILES[5]` as a type-safety placeholder on Hero's seat).
 * Live AI opponents are NEVER seated from this array — they are randomly generated
 * from `STYLE_RANGES` + `POSITION_INELASTIC_CHANCE` in `getRandomAIProfile()` below.
 */
export const AI_PROFILES: AIProfile[] = [
  {
    name: 'Shark Sam',
    style: 'TAG',
    isPositionAware: true,
    baseChenThreshold: 5.0,
    raiseChenThreshold: 8.5,
    randomnessFactor: 1.0,
    postFlopAggression: 0.75,
    historyAwareness: 0.90,
    preflopQuirk: 'balanced',
  },
  {
    name: 'Maniac Mike',
    style: 'LAG',
    isPositionAware: true,
    baseChenThreshold: 3.0,
    raiseChenThreshold: 6.2,
    randomnessFactor: 1.4,
    postFlopAggression: 0.90,
    historyAwareness: 0.20,
    preflopQuirk: 'wild-card',
    positionInelastic: true,
  },
  {
    name: 'Calling Station Carl',
    style: 'LP',
    isPositionAware: false,
    baseChenThreshold: 3.0,
    raiseChenThreshold: 11.0,
    randomnessFactor: 1.0,
    postFlopAggression: 0.15,
    historyAwareness: 0.20,
    preflopQuirk: 'suited-lover',
  },
  {
    name: 'Rock Rocky',
    style: 'NIT',
    isPositionAware: true,
    baseChenThreshold: 7.5,
    raiseChenThreshold: 9.5,
    randomnessFactor: 0.5,
    postFlopAggression: 0.40,
    historyAwareness: 0.70,
    preflopQuirk: 'balanced',
  },
  {
    name: 'Position Pete',
    style: 'TAG',
    isPositionAware: true,
    baseChenThreshold: 4.5,
    raiseChenThreshold: 8.0,
    randomnessFactor: 1.0,
    postFlopAggression: 0.80,
    historyAwareness: 0.80,
    preflopQuirk: 'balanced',
  },
  {
    name: 'Normal Ned',
    style: 'STANDARD',
    isPositionAware: true,
    baseChenThreshold: 4.0,
    raiseChenThreshold: 7.0,
    randomnessFactor: 1.2,
    postFlopAggression: 0.50,
    historyAwareness: 0.40,
    preflopQuirk: 'balanced',
  },
  {
    name: 'Fit-or-Fold Frank',
    style: 'TP',
    isPositionAware: true,
    baseChenThreshold: 5.4,
    raiseChenThreshold: 9.8,
    randomnessFactor: 0.6,
    postFlopAggression: 0.18,
    historyAwareness: 0.40,
    preflopQuirk: 'balanced',
  },
];

// How often a generated player of each style barely adjusts preflop for position.
// LP is already fully position-blind (isPositionAware: false); good TAGs always adjust.
const POSITION_INELASTIC_CHANCE: Partial<Record<AIProfile['style'], number>> = {
  LAG: 0.75,
  TP: 0.60,
  NIT: 0.50,
  STANDARD: 0.35,
};
// Fraction of the normal position adjustment an inelastic player still makes.
const INELASTIC_POSITION_SCALE = 0.25;

function clamp(val: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, val));
}

function sigmoid(x: number): number {
  if (x >= 12) return 0.99999;
  if (x <= -12) return 0.00001;
  return 1 / (1 + Math.exp(-x));
}

// Compute Chen Formula Score (0 - 20 range)
export function calculateChenScore(cards: Card[]): number {
  if (cards.length !== 2) return 0;

  const c1 = cards[0];
  const c2 = cards[1];

  const r1 = Math.max(c1.rank, c2.rank) as Rank;
  const r2 = Math.min(c1.rank, c2.rank) as Rank;

  // 1. High card score
  let score: number;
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
    if (gap === 1) {
      score -= 1;
    } else if (gap === 2) {
      score -= 2;
    } else if (gap === 3) {
      score -= 4;
    } else if (gap >= 4) {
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
  const dist = (seatIndex - btnIndex + tableSize) % tableSize;

  if (dist === 0) return -1.6; // BTN
  if (dist === 7) return -1.1; // CO
  if (dist === 1) return 0.3;  // SB
  if (dist === 2) return -0.3; // BB (already has $4 in)
  if (dist === 3) return 1.8;  // UTG
  if (dist === 4) return 1.2;  // UTG+1
  if (dist === 5) return 0.5;  // MP1
  if (dist === 6) return -0.2; // MP2

  return 0;
}

/**
 * Computes multi-way drawing boost or domination risk adjustment (in Chen-score points)
 * for a 2-card hand in a specific preflop Limit Hold'em context.
 */
function getPreflopHandContextBonus(
  cards: Card[],
  limpersBefore: number,
  raisesCount: number,
  playersEnteredBefore: number
): number {
  if (cards.length !== 2) return 0;
  const r1 = Math.max(cards[0].rank, cards[1].rank);
  const r2 = Math.min(cards[0].rank, cards[1].rank);
  const isPair = r1 === r2;
  const isSuited = cards[0].suit === cards[1].suit;
  const gap = isPair ? 0 : r1 - r2 - 1;

  let bonus = 0;

  // Multi-way limped or multi-way raised pots boost drawing hands (small pairs, suited aces/kings, suited connectors)
  if (limpersBefore >= 1 || playersEnteredBefore >= 2) {
    const multiFactor = Math.min(3, limpersBefore + (playersEnteredBefore >= 2 ? 0.5 : 0));
    if (isPair && r1 <= 8) {
      // Set-mining gold in 4/8 Limit multi-way pots
      bonus += 0.85 * multiFactor;
    } else if (isSuited && r1 === 14 && r2 <= 9) {
      // Suited wheel/rag aces love multi-way pots (nut flush draws)
      bonus += 0.75 * multiFactor;
    } else if (isSuited && r1 === 13 && r2 <= 9) {
      bonus += 0.50 * multiFactor;
    } else if (isSuited && gap <= 1 && r2 >= 4) {
      // Suited connectors & 1-gappers (e.g., 76s, 98s, J9s, T8s)
      bonus += 0.85 * multiFactor;
    } else if (isSuited && gap === 2 && r2 >= 5) {
      bonus += 0.40 * multiFactor;
    }
  }

  // Domination penalty for offsuit weak-kicker broadways/aces facing a raise
  if (raisesCount >= 1 && !isPair && !isSuited) {
    if ((r1 === 14 && r2 <= 10) || (r1 === 13 && r2 <= 10) || (r1 === 12 && r2 <= 10) || (r1 === 11 && r2 <= 9)) {
      bonus -= raisesCount >= 2 ? 2.4 : 1.3;
    }
  }

  return bonus;
}

/**
 * Recreational hand-taste distortion so loose players with ~50-70% VPIP do NOT
 * simply play the deterministic top 50-70% by Chen score.
 * Produces believable live-table tendencies ("any two suited", "any paint", "any connector/gap",
 * or chaotic wild-card play) while keeping the model pure & consistent with rangeEstimator.ts.
 */
function getPreflopQuirkAdjustment(cards: Card[], profile: AIProfile, rawChen: number): number {
  const quirk = profile.preflopQuirk ?? 'balanced';
  if (quirk === 'balanced' || cards.length !== 2) return 0;

  const strength =
    profile.style === 'LP' || profile.style === 'LAG'
      ? 1.0
      : profile.style === 'STANDARD'
        ? 0.55
        : 0;
  if (strength === 0) return 0;

  const r1 = Math.max(cards[0].rank, cards[1].rank);
  const r2 = Math.min(cards[0].rank, cards[1].rank);
  const isPair = r1 === r2;
  const isSuited = cards[0].suit === cards[1].suit;
  const gap = isPair ? 0 : r1 - r2 - 1;

  let adj = 0;

  if (quirk === 'suited-lover') {
    // "It was suited!" — loves Q2s, J3s, 94s, 83s; cools off on mediocre offsuit hands
    if (isSuited && !isPair) {
      adj += gap >= 2 ? 3.1 : 2.2;
    } else if (!isPair && r2 < 10) {
      adj -= 1.2;
    }
  } else if (quirk === 'paint-chaser') {
    // Loves any Ace, King, Queen, or Jack regardless of kicker; undervalues small suited connectors
    if (!isPair && r1 >= 11) {
      if (r2 <= 8) adj += 2.3;
      else if (r2 <= 10) adj += 1.2;
    } else if (!isPair && r1 <= 9) {
      adj -= isSuited && gap <= 1 ? 1.9 : 1.1;
    }
  } else if (quirk === 'connector-gambler') {
    // Loves connected & 1-to-2 gap cards (85o, 96o, 74s, T7o); less excited by disconnected rags
    if (!isPair && gap <= 1 && r1 <= 11) {
      adj += 2.5;
    } else if (!isPair && gap === 2 && r1 <= 12) {
      adj += 1.9;
    } else if (!isPair && r1 >= 11 && r1 <= 13 && gap >= 4) {
      adj -= 1.6;
    }
  } else if (quirk === 'wild-card') {
    // Compresses Chen differentiation so marginal/junk hands blend together unpredictably
    if (rawChen < 9.5) {
      adj += (4.8 - rawChen) * 0.34;
    }
    if (isSuited && gap >= 2 && r1 <= 11) adj += 1.1;
  }

  return adj * strength;
}

/** Seat distance from the button: 0 = BTN, 1 = SB, 2 = BB, 3 = UTG ... 7 = CO. */
function seatDistance(seatIndex: number, btnIndex: number, tableSize = 8): number {
  return (seatIndex - btnIndex + tableSize) % tableSize;
}

function isEarlyPreflopSeat(seatIndex: number, btnIndex: number, tableSize = 8): boolean {
  const dist = (seatIndex - btnIndex + tableSize) % tableSize;
  return dist === 3 || dist === 4; // UTG or UTG+1
}

export interface PreflopProbabilityParams {
  profile: AIProfile;
  holeCards: Card[];
  seatIndex: number;
  btnIndex: number;
  toCall: number;
  raisesCount: number;
  potSize: number;
  limpersBefore: number;
  playersEnteredBefore: number;
  alreadyRaisedPreflop?: boolean;
  alreadyInvested?: number;
}

export interface ActionProbabilities {
  fold: number;
  call: number;
  raise: number;
}

/**
 * Pure, deterministic preflop action probability model shared between live AI
 * decision-making (`makeAIDecision`) and the preflop opponent range estimator
 * (`rangeEstimator.ts`), ensuring 100% consistency between play and hover ranges.
 */
export function getPreflopActionProbabilities(params: PreflopProbabilityParams): ActionProbabilities {
  const {
    profile,
    holeCards,
    seatIndex,
    btnIndex,
    toCall,
    raisesCount,
    potSize,
    limpersBefore,
    playersEnteredBefore,
    alreadyRaisedPreflop = false,
    alreadyInvested = 0,
  } = params;

  const isCapped = raisesCount >= 4;
  const rawChen = calculateChenScore(holeCards);
  // Don't apply cold-facing domination penalty when we already raised and are just calling 1 more small bet
  const effectiveRaisesForContext = alreadyRaisedPreflop && toCall <= 4 ? 0 : raisesCount;
  const contextBonus = getPreflopHandContextBonus(
    holeCards,
    limpersBefore,
    effectiveRaisesForContext,
    playersEnteredBefore
  );
  const quirkBonus = getPreflopQuirkAdjustment(holeCards, profile, rawChen);
  const effectiveScore = rawChen + contextBonus + quirkBonus;

  const seatDist = seatDistance(seatIndex, btnIndex);
  let posMod = profile.isPositionAware ? getPositionModifier(seatIndex, btnIndex, 8) : 0;
  // TAGs widen up in the CO and on the button, but less than the other styles.
  if (profile.style === 'TAG' && (seatDist === 0 || seatDist === 7)) posMod *= 0.7;
  if (profile.positionInelastic) posMod *= INELASTIC_POSITION_SCALE;

  // TAGs raise on high-card strength: the multi-way drawing boost justifies a call, not a raise,
  // and Chen overrates low non-pairs (76s) and easily dominated offsuit hands (QTo, KTo) for raising.
  let raiseScore = effectiveScore;
  if (profile.style === 'TAG' && holeCards.length === 2) {
    const high = Math.max(holeCards[0].rank, holeCards[1].rank);
    const low = Math.min(holeCards[0].rank, holeCards[1].rank);
    const isOffsuit = holeCards[0].suit !== holeCards[1].suit;
    const isLowNonPair = high !== low && high <= 9;
    const isDominatedBroadway = isOffsuit && (high === 12 || high === 13) && low <= 10 && high !== low;
    raiseScore = rawChen + Math.min(0, contextBonus) - (isLowNonPair ? 1.0 : 0) - (isDominatedBroadway ? 0.5 : 0);
  }

  // Calibrated baseline shifts for realistic live 8-handed 4/8 Limit Hold'em:
  // More multi-way limping/calling and noticeably less aggressive preflop raising & 3-betting.
  const callShift = -0.45;
  const raiseShift = 0.85;
  let callThreshold = profile.baseChenThreshold + callShift + posMod;
  let raiseThreshold = profile.raiseChenThreshold + raiseShift + posMod;

  // Archetype PFR-to-VPIP discipline calibrated to typical 4/8 Limit tables
  if (profile.style === 'TAG') {
    callThreshold += 0.45;
    raiseThreshold -= 1.8;
  } else if (profile.style === 'STANDARD') {
    raiseThreshold += 0.85;
  } else if (profile.style === 'TP') {
    raiseThreshold += 0.6;
  } else if (profile.style === 'NIT') {
    raiseThreshold -= 1.0;
  } else if (profile.style === 'LAG') {
    raiseThreshold -= 0.8;
  }

  const inBlinds = seatDist === 1 || seatDist === 2;
  // Good players enter an unopened pot with a raise or not at all.
  const isTagOpening = profile.style === 'TAG' && raisesCount === 0 && limpersBefore === 0 && !inBlinds;
  if (isTagOpening) {
    callThreshold = Math.max(callThreshold, raiseThreshold - 0.5);
  }
  // Put money in by choice (limp, completed SB, or called a raise) and the pot got raised again.
  const isBigBlind = seatDist === 2;
  const hasCalledIn = !alreadyRaisedPreflop && (isBigBlind ? alreadyInvested > 4 : alreadyInvested >= 4);

  // Slight tightening for offsuit non-drawing hands in already crowded pots (handled alongside drawing boost)
  if (playersEnteredBefore > 0) {
    callThreshold += Math.min(3, playersEnteredBefore) * 0.12;
    raiseThreshold += Math.min(3, playersEnteredBefore) * 0.28;
  }

  // Action facing us
  if (alreadyRaisedPreflop && toCall > 0) {
    // A player who already raised preflop ($8+) has strong pot commitment in 4/8 Limit:
    // calling 1 extra small bet ($4) vs a 3-bet/cap is nearly automatic given 5:1–9:1 pot odds,
    // while 4-betting/capping still requires genuine premiums.
    if (toCall <= 4) {
      callThreshold -= 4.5;
    } else {
      // Facing 2+ cold bets after opening (e.g., 3-bet + cap behind)
      callThreshold += 0.6;
    }
    if (raisesCount >= 1) raiseThreshold += 2.75;
    if (raisesCount >= 2) raiseThreshold += 3.3;
  } else {
    const facingOneMoreBet = alreadyInvested >= 4 && toCall <= 4;
    if (raisesCount >= 1) {
      // Facing an open raise (limpers/BB facing 1 bet are stickier than cold callers)
      callThreshold += facingOneMoreBet ? 0.55 : 1.45;
      raiseThreshold += 2.75;
    }
    if (raisesCount >= 2) {
      // Facing a 3-bet or cap cold
      callThreshold += 1.75;
      raiseThreshold += 3.3;
    }
    if (toCall >= 8) {
      // Cold-calling 2+ bets is tighter than completing 1 bet
      callThreshold += 0.95;
    }
    // Limpers rarely give up for two more bets either, but junk can.
    if (hasCalledIn && toCall > 4) callThreshold -= 2.5;
    // Nothing invested yet: even loose players want a real hand to call raises cold.
    if (!hasCalledIn && !inBlinds && raisesCount >= 1) callThreshold += raisesCount >= 2 ? 1.8 : 0.7;
    // The big blind closes the action for one bet, so good odds justify a wide defense.
    if (isBigBlind && raisesCount === 1 && toCall <= 4) {
      callThreshold -= 2.2 * clamp((potSize / toCall - 3.5) / 2, 0, 1);
    }
  }

  // Pot odds modifier when facing a bet
  if (toCall > 0) {
    const potRatio = Math.max(0.5, potSize / toCall);
    // Benchmark against 2.2:1 preflop odds so standard opens aren't artificially penalized
    // while multi-way limped / BB defense pots (4:1 to 9:1) get realistic looseness.
    const oddsMod = Math.log2(potRatio / 2.2) * 0.85;
    callThreshold -= clamp(oddsMod, -1.0, 2.5);
  }

  // Soft probabilistic cutoffs via logistic sigmoid.
  // Loose styles (LP / LAG) use a noticeably wider call temperature so their range is diffuse
  // rather than a razor-sharp "top X% by Chen score" cliff.
  const isLooseStyle = profile.style === 'LP' || profile.style === 'LAG';
  const callTemp = isLooseStyle
    ? Math.max(1.30, profile.randomnessFactor * 1.38)
    : profile.style === 'STANDARD'
      ? Math.max(0.75, profile.randomnessFactor * 0.86)
      : Math.max(0.55, profile.randomnessFactor * 0.72);
  const raiseTemp = Math.max(0.36, profile.randomnessFactor * 0.44);

  let pContinue = toCall === 0 ? 1.0 : sigmoid(((isTagOpening ? raiseScore : effectiveScore) - callThreshold) / callTemp);
  let pRaiseRaw = isCapped ? 0 : sigmoid((raiseScore - raiseThreshold) / raiseTemp);

  // Diffuse recreational mixture noise for loose players (LP / LAG):
  // Allows occasional non-top-70% hands to sneak into limped/single-bet pots while also
  // letting middling hands occasionally fold, breaking pure Chen monotonicity.
  const isPocketPair = holeCards.length === 2 && holeCards[0].rank === holeCards[1].rank;
  if (isLooseStyle && toCall > 0 && !alreadyRaisedPreflop && raisesCount <= 1 && rawChen < 11 && !isPocketPair) {
    const baseMix = profile.preflopQuirk === 'wild-card' ? 0.24 : 0.16;
    const mixWeight = raisesCount === 0
      ? baseMix
      : alreadyInvested >= 4
        ? baseMix * 0.65
        : baseMix * 0.15;
    const diffuseTarget = raisesCount === 0 ? 0.50 : 0.34;
    pContinue = (1 - mixWeight) * pContinue + mixWeight * diffuseTarget;
  }

  // Preflop raisers facing 1 extra small bet ($4) in 4/8 Limit virtually always call (pot odds 4.5:1+)
  if (alreadyRaisedPreflop && toCall > 0 && toCall <= 4) {
    pContinue = Math.max(pContinue, potSize / toCall >= 4.0 ? 0.99 : 0.96);
  }

  // A caller facing one more small bet is getting at least 4.5:1, and usually 6:1+.
  // Any hand worth limping is worth that call, so folding is a rare lapse, not a strategy.
  if (hasCalledIn && toCall > 0 && toCall <= 4) {
    pContinue = Math.max(
      pContinue,
      profile.style === 'NIT'
        ? 0.95
        : profile.style === 'TP'
          ? 0.96
          : profile.style === 'TAG'
            ? 0.97
            : 0.985
    );
  }

  // Nobody folds JJ+ or AK to normal preflop action (only a nit might, facing a cap).
  const highCard = Math.max(...holeCards.map(c => c.rank));
  const lowCard = Math.min(...holeCards.map(c => c.rank));
  if ((highCard === lowCard && highCard >= 11) || (highCard === 14 && lowCard === 13)) {
    pContinue = Math.max(pContinue, profile.style === 'NIT' && raisesCount >= 3 ? 0.9 : 0.995);
  }

  // Passive archetypes rarely raise preflop except true premiums
  if (profile.style === 'LP' && rawChen < 12) {
    pRaiseRaw *= 0.20;
  } else if (profile.style === 'TP' && rawChen < 11) {
    pRaiseRaw *= 0.35;
  }

  // =========================================================================
  // RARE EARLY-POSITION LIMP-RERAISE TRAP (Classic Live 4/8 Limit Move)
  // =========================================================================
  if (holeCards.length === 2 && isEarlyPreflopSeat(seatIndex, btnIndex, 8) && !alreadyRaisedPreflop && toCall > 0 && !isCapped) {
    const r1 = Math.max(holeCards[0].rank, holeCards[1].rank);
    const r2 = Math.min(holeCards[0].rank, holeCards[1].rank);
    const isSuited = holeCards[0].suit === holeCards[1].suit;
    const isTopMonster = r1 === r2 && r1 >= 13; // AA, KK
    const isSecondaryTrap = (r1 === r2 && r1 === 12) || (r1 === 14 && r2 === 13 && isSuited); // QQ, AKs

    if (raisesCount === 0 && limpersBefore === 0 && alreadyInvested === 0) {
      // Phase 1: Rarely limp unopened from UTG / UTG+1 with a monster intending to limp-reraise
      let trapLimpFreq = 0;
      if (isTopMonster) {
        trapLimpFreq = profile.style === 'NIT' ? 0.14 : 0.20;
      } else if (isSecondaryTrap) {
        trapLimpFreq = profile.style === 'NIT' ? 0.04 : 0.08;
      }
      if (trapLimpFreq > 0 && profile.style !== 'LP' && profile.style !== 'TP') {
        pRaiseRaw *= 1 - trapLimpFreq;
      }
    } else if (raisesCount === 1 && alreadyInvested >= 4) {
      // Phase 2: Action was raised behind our EP limp — spring the 3-bet trap!
      const isPassive = profile.style === 'LP' || profile.style === 'TP';
      if (isTopMonster) {
        pRaiseRaw = Math.max(pRaiseRaw, isPassive ? 0.55 : 0.90);
      } else if (isSecondaryTrap) {
        pRaiseRaw = Math.max(pRaiseRaw, isPassive ? 0.30 : 0.72);
      }
    }
  }

  // When continuing is free (BB option), raise probability is bounded cleanly
  const pRaise = clamp(Math.min(pContinue, pRaiseRaw), 0, 1);
  if (toCall === 0) {
    pContinue = 1.0;
  }
  const pCall = Math.max(0, pContinue - pRaise);
  const pFold = Math.max(0, 1 - pContinue);

  // Normalize to sum to 1.0
  const total = pFold + pCall + pRaise;
  return {
    fold: pFold / total,
    call: pCall / total,
    raise: pRaise / total,
  };
}

/**
 * Derives how many limpers and total players entered preflop before `seatIndex` acted.
 */
function inferPreflopContextFromState(
  seatIndex: number,
  players: Player[] | undefined,
  actionLog: ActionEvent[] | undefined
): { limpersBefore: number; playersEnteredBefore: number } {
  if (actionLog && actionLog.length > 0) {
    const entered = new Set<number>();
    const raised = new Set<number>();
    for (const ev of actionLog) {
      if (ev.street !== 'preflop' || ev.seatIndex === seatIndex) continue;
      if (ev.action === 'call') {
        entered.add(ev.seatIndex);
      } else if (ev.action === 'raise') {
        entered.add(ev.seatIndex);
        raised.add(ev.seatIndex);
      }
    }
    let limpers = 0;
    for (const s of entered) {
      if (!raised.has(s)) limpers++;
    }
    return { limpersBefore: limpers, playersEnteredBefore: entered.size };
  }

  if (!players) return { limpersBefore: 0, playersEnteredBefore: 0 };
  let limpersBefore = 0;
  let playersEnteredBefore = 0;
  for (const p of players) {
    if (p.id === seatIndex || !p.isActive) continue;
    const preActions = p.streetActions?.preflop ?? [];
    const didRaise = preActions.includes('raise');
    const didCall = preActions.includes('call');
    if (didRaise) {
      playersEnteredBefore++;
    } else if (didCall) {
      playersEnteredBefore++;
      limpersBefore++;
    }
  }
  return { limpersBefore, playersEnteredBefore };
}

const preflopReadCache = new Map<string, Float64Array>();

/**
 * What a bot believes about one opponent. Everyone starts as an average low-stakes
 * player and drifts toward their observed stats as the sample grows; the bot never
 * looks at the opponent's real profile or cards.
 */
function readOpponent(
  seatIndex: number,
  btnIndex: number,
  actionLog: ActionEvent[],
  sessionMemory: SessionMemory | undefined,
  awareness: number
): OpponentRead {
  const rates = getPlayerObservedRates(sessionMemory?.byPlayer[seatIndex]);
  const confidence = (rates.sampleSize / (rates.sampleSize + 25)) * clamp(awareness * 1.2, 0, 1);

  const roundHalf = (v: number) => Math.round(v * 2) / 2;
  const believed: AIProfile = {
    name: '',
    style: 'STANDARD',
    isPositionAware: true,
    baseChenThreshold: roundHalf(clamp(3.75 + (0.42 - rates.vpip) * 11 * confidence, 2, 8)),
    raiseChenThreshold: roundHalf(clamp(6.75 + (0.08 - rates.pfr) * 25 * confidence, 4, 9)),
    randomnessFactor: 1,
    postFlopAggression: 0.5,
    historyAwareness: 0.5,
  };

  const events = actionLog.filter(ev => ev.street === 'preflop' && ev.seatIndex === seatIndex);
  const key = [
    seatDistance(seatIndex, btnIndex),
    believed.baseChenThreshold,
    believed.raiseChenThreshold,
    ...events.map(ev =>
      [ev.action, ev.facingToCall, ev.raisesCountBefore, ev.potBefore, ev.limpersBefore, ev.playersEnteredBefore].join(':')
    ),
  ].join('|');

  let preflopRange = preflopReadCache.get(key);
  if (!preflopRange) {
    preflopRange = Float64Array.from(CANONICAL_HANDS, hand => {
      let likelihood = 1;
      let invested = 0;
      let raised = false;
      for (const ev of events) {
        if (ev.action !== 'sb' && ev.action !== 'bb') {
          const probs = getPreflopActionProbabilities({
            profile: believed,
            holeCards: hand.representativeCards,
            seatIndex,
            btnIndex,
            toCall: ev.facingToCall,
            raisesCount: ev.raisesCountBefore,
            potSize: ev.potBefore,
            limpersBefore: ev.limpersBefore,
            playersEnteredBefore: ev.playersEnteredBefore,
            alreadyRaisedPreflop: raised,
            alreadyInvested: invested,
          });
          if (ev.action === 'raise') {
            likelihood *= probs.raise;
            raised = true;
          } else {
            likelihood *= probs.call;
          }
        }
        invested += ev.amount;
      }
      return Math.max(likelihood, 1e-5);
    });
    if (preflopReadCache.size >= 400) preflopReadCache.clear();
    preflopReadCache.set(key, preflopRange);
  }

  return {
    seatIndex,
    preflopRange,
    aggression: clamp(Math.log2(Math.max(0.25, rates.af)) / 1.6, -1, 1) * confidence,
    looseness: clamp((0.42 - rates.foldToBet) / 0.2, -1, 1) * confidence,
  };
}

function sampleFromProbs(probs: ActionProbabilities): 'fold' | 'call' | 'raise' {
  const r = Math.random();
  if (r < probs.raise) return 'raise';
  if (r < probs.raise + probs.call) return 'call';
  return 'fold';
}

// Main AI Decision Function
// Returns: 'fold' | 'call' | 'raise'
export function makeAIDecision(params: {
  profile: AIProfile;
  holeCards: Card[];
  communityCards: Card[];
  street: BettingStreet;
  toCall: number;
  currentBet: number;
  raisesCount: number;
  btnIndex: number;
  seatIndex: number;
  potSize: number;
  minRaise: number;
  players?: Player[];
  historyAwarenessScale?: number;
  preflopAggressorId?: number | null;
  actionLog?: ActionEvent[];
  sessionMemory?: SessionMemory;
  tiltLevel?: number;
}): 'fold' | 'call' | 'raise' {
  const {
    profile,
    holeCards,
    communityCards,
    street,
    toCall,
    raisesCount,
    btnIndex,
    seatIndex,
    potSize,
    minRaise,
    currentBet,
    players,
    historyAwarenessScale = 1.0,
    preflopAggressorId = null,
    actionLog,
    sessionMemory,
    tiltLevel = 0,
  } = params;

  const tilt = clamp(tiltLevel, 0, 1);

  // =========================================================================
  // PRE-FLOP DECISION (Model-consistent soft probabilities + memory tweaks)
  // =========================================================================
  if (street === 'preflop') {
    const preflopProfile: AIProfile = tilt > 0
      ? {
        ...profile,
        baseChenThreshold: Math.max(1.5, profile.baseChenThreshold - tilt * 2.2),
        raiseChenThreshold: Math.max(4.5, profile.raiseChenThreshold - tilt * 2.6),
        randomnessFactor: profile.randomnessFactor + tilt * 0.35,
        historyAwareness: profile.historyAwareness * (1 - tilt * 0.5),
      }
      : profile;

    const { limpersBefore, playersEnteredBefore } = inferPreflopContextFromState(
      seatIndex,
      players,
      actionLog
    );

    const selfPlayer = players?.[seatIndex];
    const alreadyRaisedPreflop = Boolean(
      selfPlayer?.streetActions?.preflop?.includes('raise') ||
      actionLog?.some(ev => ev.street === 'preflop' && ev.seatIndex === seatIndex && ev.action === 'raise')
    );
    const alreadyInvested = selfPlayer?.streetBets?.preflop ?? 0;

    const probs = getPreflopActionProbabilities({
      profile: preflopProfile,
      holeCards,
      seatIndex,
      btnIndex,
      toCall,
      raisesCount,
      potSize,
      limpersBefore,
      playersEnteredBefore,
      alreadyRaisedPreflop,
      alreadyInvested,
    });

    // Subtle cross-hand preflop adaptation for aware players facing a known Nit or Maniac raiser
    const awareness = (preflopProfile.historyAwareness ?? 0.5) * historyAwarenessScale;
    if (awareness > 0.35 && sessionMemory && raisesCount >= 1 && preflopAggressorId !== null && preflopAggressorId !== seatIndex) {
      const raiserStats = sessionMemory.byPlayer[preflopAggressorId];
      const rates = getPlayerObservedRates(raiserStats);
      if (rates.sampleSize >= 12) {
        const memWeight = clamp((rates.sampleSize - 10) / 20, 0, 1) * awareness;
        if (rates.pfr < 0.08 && toCall > 0) {
          // Very nitty raiser -> tighten up calling/3-betting slightly (but never fold premiums, or fold for $4 with money already in)
          const shift = 0.22 * memWeight;
          probs.raise = Math.max(0, probs.raise * (1 - shift));
          if (!(alreadyInvested >= 4 && toCall <= 4) && probs.fold > 0.01) {
            probs.call = Math.max(0, probs.call * (1 - shift * 0.7));
            probs.fold = Math.max(0, 1 - probs.raise - probs.call);
          } else {
            probs.call = Math.max(0, 1 - probs.raise - probs.fold);
          }
        } else if (rates.pfr > 0.28 && toCall > 0) {
          // Very loose raiser -> defend / 3-bet slightly lighter
          const boost = 0.16 * memWeight;
          const move = probs.fold * boost;
          probs.fold -= move;
          probs.call += move * 0.72;
          probs.raise += move * 0.28;
        }
      }
    }

    return sampleFromProbs(probs);
  }

  // =========================================================================
  // POST-FLOP DECISION (range reading + EV, see postflopAI.ts)
  // =========================================================================
  if (!players || !actionLog) {
    throw new Error('Postflop AI decisions need the live players and action log');
  }
  const awareness = profile.historyAwareness * historyAwarenessScale;
  return decidePostflop({
    profile,
    holeCards,
    communityCards,
    street,
    seatIndex,
    btnIndex,
    toCall,
    currentBet,
    raisesCount,
    potSize,
    betSize: minRaise,
    players,
    actionLog,
    preflopAggressorId,
    awareness,
    tiltLevel: tilt,
    opponents: players
      .filter(p => p.isActive && p.id !== seatIndex)
      .map(p => readOpponent(p.id, btnIndex, actionLog, sessionMemory, awareness)),
  });
}

export const AI_NAMES = [
  'Sam', 'Mike', 'Carl', 'Rocky', 'Pete', 'Ned', 'Alex', 'Jordan',
  'Taylor', 'Morgan', 'Chris', 'Pat', 'Terry', 'Robin', 'Casey',
  'Jamie', 'Skyler', 'Jesse', 'Kim', 'Kelly', 'Dana', 'Drew',
  'Ryan', 'Avery', 'Aiden', 'Blair', 'Gale', 'Quinn',
  'Kenji', 'Mei', 'Wei', 'Linh', 'Hiro', 'Yuki', 'Tuan', 'Priya',
  'Raj', 'Dev', 'Mateo', 'Sofia', 'Carlos', 'Diego', 'Camila',
  'Javier', 'Lucia', 'Elena', 'Hector', 'Darius', 'Imani', 'Malik',
  'Nia', 'Keisha', 'Marcus', 'Kofi', 'Amara', 'Omar', 'Layla', 'Tariq',
];

interface StyleRanges {
  isPositionAware: boolean;
  baseChenThreshold: { min: number; max: number };
  raiseChenThreshold: { min: number; max: number };
  randomnessFactor: { min: number; max: number };
  postFlopAggression: { min: number; max: number };
  historyAwareness: { min: number; max: number };
}

/**
 * Live-table opponent generator ranges used by `getRandomAIProfile()`.
 * Edit these ranges (and `POSITION_INELASTIC_CHANCE` above) to change the AI
 * opponents you actually play against — `AI_PROFILES` at the top of this file
 * is only for tests/simulations.
 */
export const STYLE_RANGES: Record<AIProfile['style'], StyleRanges> = {
  STANDARD: {
    isPositionAware: true,
    baseChenThreshold: { min: 2.8, max: 5.0 },
    raiseChenThreshold: { min: 7.0, max: 9.0 },
    randomnessFactor: { min: 0.5, max: 1.2 },
    postFlopAggression: { min: 0.35, max: 0.60 },
    historyAwareness: { min: 0.30, max: 0.50 },
  },
  TAG: {
    isPositionAware: true,
    baseChenThreshold: { min: 4.5, max: 5.7 },
    raiseChenThreshold: { min: 7.0, max: 8.5 },
    randomnessFactor: { min: 0.3, max: 0.8 },
    postFlopAggression: { min: 0.65, max: 0.90 },
    historyAwareness: { min: 0.65, max: 0.95 },
  },
  TP: {
    isPositionAware: true,
    baseChenThreshold: { min: 4.5, max: 6.0 },
    raiseChenThreshold: { min: 8.8, max: 10.8 },
    randomnessFactor: { min: 0.4, max: 0.8 },
    postFlopAggression: { min: 0.10, max: 0.28 },
    historyAwareness: { min: 0.25, max: 0.55 },
  },
  LP: {
    isPositionAware: false,
    baseChenThreshold: { min: 1.8, max: 3.6 },
    raiseChenThreshold: { min: 8.8, max: 11.5 },
    randomnessFactor: { min: 0.5, max: 1.4 },
    postFlopAggression: { min: 0.08, max: 0.28 },
    historyAwareness: { min: 0.10, max: 0.25 },
  },
  LAG: {
    isPositionAware: true,
    baseChenThreshold: { min: 2.0, max: 4.0 },
    raiseChenThreshold: { min: 4.8, max: 6.6 },
    randomnessFactor: { min: 0.8, max: 1.5 },
    postFlopAggression: { min: 0.75, max: 0.95 },
    historyAwareness: { min: 0.20, max: 0.75 },
  },
  NIT: {
    isPositionAware: true,
    baseChenThreshold: { min: 6.8, max: 8.5 },
    raiseChenThreshold: { min: 9.0, max: 10.8 },
    randomnessFactor: { min: 0.2, max: 0.6 },
    postFlopAggression: { min: 0.30, max: 0.60 },
    historyAwareness: { min: 0.40, max: 0.80 },
  },
};

export function getRandomAIProfile(name?: string): AIProfile {
  const roll = Math.random() * 100;
  let style: AIProfile['style'];

  if (roll < 45) {
    style = 'STANDARD';
  } else if (roll < 60) {
    style = 'LP';
  } else if (roll < 73) {
    style = 'TP';
  } else if (roll < 86) {
    style = 'TAG';
  } else if (roll < 94) {
    style = 'NIT';
  } else {
    style = 'LAG';
  }

  const sample = (range: { min: number; max: number }, decimals = 1) => {
    const val = range.min + Math.random() * (range.max - range.min);
    const factor = Math.pow(10, decimals);
    return Math.round(val * factor) / factor;
  };

  const ranges = STYLE_RANGES[style];

  // Assign recreational preflop hand-taste quirks (heaviest on LP/LAG, light on STANDARD)
  let preflopQuirk: PreflopQuirk = 'balanced';
  const qRoll = Math.random();
  if (style === 'LP') {
    if (qRoll < 0.35) preflopQuirk = 'suited-lover';
    else if (qRoll < 0.65) preflopQuirk = 'paint-chaser';
    else if (qRoll < 0.85) preflopQuirk = 'connector-gambler';
    else preflopQuirk = 'wild-card';
  } else if (style === 'LAG') {
    if (qRoll < 0.35) preflopQuirk = 'wild-card';
    else if (qRoll < 0.65) preflopQuirk = 'connector-gambler';
    else if (qRoll < 0.90) preflopQuirk = 'suited-lover';
    else preflopQuirk = 'paint-chaser';
  } else if (style === 'STANDARD') {
    if (qRoll < 0.55) preflopQuirk = 'balanced';
    else if (qRoll < 0.70) preflopQuirk = 'suited-lover';
    else if (qRoll < 0.85) preflopQuirk = 'paint-chaser';
    else preflopQuirk = 'connector-gambler';
  }

  let tiltProne = false;
  if (style === 'TAG' || style === 'NIT') {
    tiltProne = Math.random() < 0.40;
  } else if (style === 'STANDARD') {
    tiltProne = Math.random() < 0.10;
  }

  return {
    name: name || 'AI Player',
    style,
    isPositionAware: ranges.isPositionAware,
    baseChenThreshold: sample(ranges.baseChenThreshold, 1),
    raiseChenThreshold: sample(ranges.raiseChenThreshold, 1),
    randomnessFactor: sample(ranges.randomnessFactor, 1),
    postFlopAggression: sample(ranges.postFlopAggression, 2),
    historyAwareness: sample(ranges.historyAwareness, 2),
    preflopQuirk,
    tiltProne,
    positionInelastic: Math.random() < (POSITION_INELASTIC_CHANCE[style] ?? 0),
  };
}

export function getRandomNames(count = 7, excludeNames: Iterable<string> = []): string[] {
  const excluded = new Set(excludeNames);
  const filtered = AI_NAMES.filter(n => !excluded.has(n));
  const pool = filtered.length >= count ? [...filtered] : [...AI_NAMES];
  for (let i = pool.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [pool[i], pool[j]] = [pool[j], pool[i]];
  }
  return pool.slice(0, count);
}

export function getRandomName(excludeNames: Iterable<string> = []): string {
  return getRandomNames(1, excludeNames)[0];
}
