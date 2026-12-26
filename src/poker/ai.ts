import type { Card, Rank } from './deck';
import { HandRankType } from './evaluator';
import type { HandEvaluation } from './evaluator';
import type { ActionEvent, BettingStreet, Player } from './gameEngine';
import { analyzePostFlopHand } from './handAnalysis';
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
}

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
    isPositionAware: false,
    baseChenThreshold: 3.0,
    raiseChenThreshold: 6.2,
    randomnessFactor: 1.4,
    postFlopAggression: 0.90,
    historyAwareness: 0.20,
    preflopQuirk: 'wild-card',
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
];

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

  const posMod = profile.isPositionAware ? getPositionModifier(seatIndex, btnIndex, 8) : 0;

  // Calibrated baseline shifts for realistic live 8-handed 4/8 Limit Hold'em:
  // More multi-way limping/calling and noticeably less aggressive preflop raising & 3-betting.
  const callShift = -0.45;
  const raiseShift = 0.85;
  let callThreshold = profile.baseChenThreshold + callShift + posMod;
  let raiseThreshold = profile.raiseChenThreshold + raiseShift + posMod;

  // Archetype PFR-to-VPIP discipline calibrated to typical 4/8 Limit tables
  if (profile.style === 'TAG') {
    callThreshold += 0.45;
    raiseThreshold -= 1.15;
  } else if (profile.style === 'STANDARD') {
    raiseThreshold += 0.85;
  } else if (profile.style === 'NIT') {
    raiseThreshold += 0.20;
  }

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
    const facingSingleBetAfterLimping = alreadyInvested >= 4 && toCall <= 4;
    if (raisesCount >= 1) {
      // Facing an open raise (limpers/BB facing 1 bet are stickier than cold callers)
      callThreshold += facingSingleBetAfterLimping ? 0.55 : 1.45;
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

  let pContinue = toCall === 0 ? 1.0 : sigmoid((effectiveScore - callThreshold) / callTemp);
  let pRaiseRaw = isCapped ? 0 : sigmoid((effectiveScore - raiseThreshold) / raiseTemp);

  // Diffuse recreational mixture noise for loose players (LP / LAG):
  // Allows occasional non-top-70% hands to sneak into limped/single-bet pots while also
  // letting middling hands occasionally fold, breaking pure Chen monotonicity.
  if (isLooseStyle && toCall > 0 && !alreadyRaisedPreflop && raisesCount <= 1 && rawChen < 11) {
    const baseMix = profile.preflopQuirk === 'wild-card' ? 0.24 : 0.16;
    const mixWeight = raisesCount === 0
      ? baseMix
      : alreadyInvested >= 4
        ? baseMix * 0.65
        : baseMix * 0.40;
    const diffuseTarget = raisesCount === 0 ? 0.50 : 0.34;
    pContinue = (1 - mixWeight) * pContinue + mixWeight * diffuseTarget;
  }

  // Preflop raisers facing 1 extra small bet ($4) in 4/8 Limit virtually always call (pot odds 4.5:1+)
  if (alreadyRaisedPreflop && toCall > 0 && toCall <= 4) {
    pContinue = Math.max(pContinue, potSize / toCall >= 4.0 ? 0.99 : 0.96);
  }

  // Calling stations (LP) rarely raise preflop except true premiums
  if (profile.style === 'LP' && rawChen < 12) {
    pRaiseRaw *= 0.20;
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
      if (trapLimpFreq > 0 && profile.style !== 'LP') {
        pRaiseRaw *= 1 - trapLimpFreq;
      }
    } else if (raisesCount === 1 && alreadyInvested >= 4) {
      // Phase 2: Action was raised behind our EP limp — spring the 3-bet trap!
      if (isTopMonster) {
        pRaiseRaw = Math.max(pRaiseRaw, profile.style === 'LP' ? 0.55 : 0.90);
      } else if (isSecondaryTrap) {
        pRaiseRaw = Math.max(pRaiseRaw, profile.style === 'LP' ? 0.30 : 0.72);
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

// Backwards-compatible wrapper around analyzePostFlopHand
export function calculatePostFlopStrength(
  holeCards: Card[],
  communityCards: Card[]
): { strength: number; handEval: HandEvaluation } {
  const analysis = analyzePostFlopHand(holeCards, communityCards);
  return {
    strength: analysis.combinedStrength,
    handEval: analysis.handEval,
  };
}

/**
 * Post-flop seat order relative to BTN: SB acts first (1), BB (2), ..., CO (7), BTN acts last (8).
 */
function getPostFlopOrder(seatIndex: number, btnIndex: number, tableSize = 8): number {
  const dist = (seatIndex - btnIndex + tableSize) % tableSize;
  return dist === 0 ? tableSize : dist;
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

export function getPlayerPastAggression(player: Player, currentStreet: BettingStreet): number {
  let aggression = 0;

  if (currentStreet !== 'preflop') {
    const hasPreflopRaise = player.streetActions?.preflop?.includes('raise') || (player.streetBets?.preflop ?? 0) >= 8;
    if (hasPreflopRaise) aggression += 1.4;
  }

  if (currentStreet === 'turn' || currentStreet === 'river') {
    const hasFlopRaise = player.streetActions?.flop?.includes('raise');
    const hasFlopBet = player.streetActions?.flop?.includes('bet');
    if (hasFlopRaise) aggression += 2.2;
    else if (hasFlopBet) aggression += 1.4;
    else if (player.streetActions?.flop?.includes('call')) aggression += 0.35;
  }

  if (currentStreet === 'river') {
    const hasTurnRaise = player.streetActions?.turn?.includes('raise');
    const hasTurnBet = player.streetActions?.turn?.includes('bet');
    if (hasTurnRaise) aggression += 2.8;
    else if (hasTurnBet) aggression += 2.0;
    else if (player.streetActions?.turn?.includes('call')) aggression += 0.4;
  }

  return aggression;
}

export function getPlayerPastWeakness(player: Player, currentStreet: BettingStreet): number {
  let weakness = 0;

  if (currentStreet === 'turn' || currentStreet === 'river') {
    const flopActions = player.streetActions?.flop ?? [];
    if (flopActions.includes('check') && !flopActions.includes('bet') && !flopActions.includes('raise')) {
      weakness += 1.0;
    }
  }

  if (currentStreet === 'river') {
    const turnActions = player.streetActions?.turn ?? [];
    if (turnActions.includes('check') && !turnActions.includes('bet') && !turnActions.includes('raise')) {
      weakness += 1.1;
    }
  }

  return weakness;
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
  } = params;

  // =========================================================================
  // PRE-FLOP DECISION (Model-consistent soft probabilities + memory tweaks)
  // =========================================================================
  if (street === 'preflop') {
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
      profile,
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
    const awareness = (profile.historyAwareness ?? 0.5) * historyAwarenessScale;
    if (awareness > 0.35 && sessionMemory && raisesCount >= 1 && preflopAggressorId !== null && preflopAggressorId !== seatIndex) {
      const raiserStats = sessionMemory.byPlayer[preflopAggressorId];
      const rates = getPlayerObservedRates(raiserStats);
      if (rates.sampleSize >= 12) {
        const memWeight = clamp((rates.sampleSize - 10) / 20, 0, 1) * awareness;
        if (rates.pfr < 0.08 && toCall > 0) {
          // Very nitty raiser -> tighten up calling/3-betting slightly (but don't force preflop raisers to fold to $4)
          const shift = 0.22 * memWeight;
          probs.raise = Math.max(0, probs.raise * (1 - shift));
          if (!(alreadyRaisedPreflop && toCall <= 4)) {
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
  // POST-FLOP DECISION (Flop, Turn, River)
  // =========================================================================
  const isCapped = raisesCount >= 4;
  const analysis = analyzePostFlopHand(holeCards, communityCards);
  const { boardTexture, draws, madeCategory, usesHoleCardForMade, handEval } = analysis;
  let strength = analysis.combinedStrength;

  const activePlayers = players ? players.filter(p => p.isActive) : [];
  const activePlayersCount = Math.max(2, activePlayers.length || 3);
  const agg = profile.postFlopAggression;
  const awareness = (profile.historyAwareness ?? 0.5) * historyAwarenessScale;

  // Position & Initiative
  const myOrder = getPostFlopOrder(seatIndex, btnIndex, 8);
  const activeOpponents = activePlayers.filter(p => p.id !== seatIndex);
  const isInPosition = activeOpponents.every(op => getPostFlopOrder(op.id, btnIndex, 8) < myOrder);
  const isPreflopAggressor = preflopAggressorId === seatIndex;
  const pfaPlayer = preflopAggressorId !== null && players ? players[preflopAggressorId] : null;
  const pfaActiveAndYetToAct =
    Boolean(pfaPlayer && pfaPlayer.id !== seatIndex && pfaPlayer.isActive && !pfaPlayer.hasActed && !pfaPlayer.isAllIn);

  const myStreetActions = players?.[seatIndex]?.streetActions?.[street] ?? [];
  const didCheckThisStreet = myStreetActions.includes('check');

  // Heads-up vs Multi-way made-hand strength scaling
  // One-pair hands play much stronger HU and get diluted in 4-6 way family pots.
  if (usesHoleCardForMade && handEval.type === HandRankType.OnePair) {
    if (activePlayersCount === 2) {
      strength += 5.5;
    } else if (activePlayersCount >= 4) {
      strength -= Math.min(9, (activePlayersCount - 3) * 3.0);
    }
  } else if (activePlayersCount === 2 && handEval.type === HandRankType.HighCard && analysis.draws.overcardCount >= 1) {
    strength += 3.0;
  }

  // Base thresholds by archetype aggression
  // Note: Calling Stations (LP, agg ~0.15) should have a VERY low callCutoff (sticky!) and high raiseCutoff (passive!)
  let raiseCutoff: number;
  let callCutoff: number;

  if (profile.style === 'LP') {
    raiseCutoff = 57 - agg * 10; // Rarely bets/raises unless two-pair+ / monster
    callCutoff = 7 - agg * 4;    // Very sticky calling station
  } else if (profile.style === 'NIT') {
    raiseCutoff = 46 - agg * 10;
    callCutoff = 22 - agg * 5;
  } else if (profile.style === 'LAG') {
    raiseCutoff = 35 - agg * 8;
    callCutoff = 11 - agg * 4;
  } else if (profile.style === 'TAG') {
    raiseCutoff = 42 - agg * 10;
    callCutoff = 17 - agg * 5;
  } else {
    // STANDARD
    raiseCutoff = 45 - agg * 10;
    callCutoff = 15 - agg * 5;
  }

  // Multi-way field adjustment (softer than before, since 1-pair strength already scaled)
  const fieldMod = (activePlayersCount - 2) * 1.4;
  raiseCutoff += fieldMod;
  callCutoff += fieldMod * 0.9;

  // Big-bet street dynamics ($4 Flop -> $8 Turn/River)
  // On flop, cheap bets allow peels with overcards/gutshots/bottom pair and more active opening bets;
  // on turn/river ($8), tighter!
  if (street === 'flop') {
    callCutoff -= 3.5; // Easier flop peels in 4/8 Limit
    if (toCall === 0) {
      // Opening a cheap $4 flop bet when checked to is significantly looser than raising a bet
      raiseCutoff -= 6.5;
    }
  } else if (street === 'turn') {
    callCutoff += 3.5; // Turn peel-or-fold inflection when bet doubles to $8
    raiseCutoff += 2.0;
  } else if (street === 'river') {
    callCutoff += 5.5;
    raiseCutoff += 3.5;
  }

  // Pot odds & bet sizing adjustment when facing a bet
  if (toCall > 0) {
    raiseCutoff += (toCall / Math.max(4, minRaise)) * 5.5;

    const potRatio = Math.max(0.5, potSize / toCall);
    // Benchmarked against 5.5:1 Limit pot odds
    const oddsAdj = Math.log2(potRatio / 5.5) * 7.5;
    callCutoff -= clamp(oddsAdj, -11, 14);
  }

  // =========================================================================
  // INTRA-HAND NARRATIVE MEMORY (Check-raises, Donk bets, C-bets, Wake-ups)
  // =========================================================================
  const streetEvents = (actionLog ?? []).filter(e => e.street === street);
  const lastAggressiveEvent = [...streetEvents].reverse().find(e => e.action === 'bet' || e.action === 'raise');
  const facingCheckRaise = Boolean(toCall > 0 && lastAggressiveEvent?.isCheckRaise);
  const facingDonkBet = Boolean(toCall > 0 && lastAggressiveEvent?.isDonkBet && raisesCount === 1);

  if (awareness > 0 && players && players.length > 0) {
    if (toCall > 0) {
      // Check-raise alarm: aware players strongly respect check-raises!
      if (facingCheckRaise) {
        callCutoff += 9.0 * awareness;
        raiseCutoff += 14.0 * awareness;
      }

      // Donk bet read: often medium strength or draw rather than nutted (unless re-raised)
      if (facingDonkBet) {
        callCutoff -= 2.5 * awareness;
      }

      // Prior-street aggression from current bettor(s)
      const activeBettors = players.filter(
        p => p.id !== seatIndex && p.isActive && p.currentStreetBet === currentBet && currentBet > 0
      );

      let maxOpponentAgg = 0;
      let passiveWakeUp = false;
      let maniacBarreling = false;

      for (const bettor of activeBettors) {
        const oppAgg = getPlayerPastAggression(bettor, street);
        if (oppAgg > maxOpponentAgg) maxOpponentAgg = oppAgg;

        // Cross-hand + table observation of bettor style
        const oppStats = sessionMemory?.byPlayer[bettor.id];
        const rates = getPlayerObservedRates(oppStats);
        const hasSample = rates.sampleSize >= 10;
        const memWeight = hasSample ? clamp((rates.sampleSize - 8) / 22, 0, 1) * awareness : 0;

        // Passive player wake-up on Turn/River (e.g., Calling Station or Nit raising the big-bet street!)
        const observedPassive = hasSample && rates.af < 0.75 && rates.vpip > 0.12;
        const knownPassiveLine =
          (street === 'turn' || street === 'river') &&
          raisesCount >= 2 &&
          (observedPassive || (bettor.profile.postFlopAggression < 0.30 && !hasSample && awareness > 0.6));
        if (knownPassiveLine) {
          passiveWakeUp = true;
        }

        // Maniac / LAG barreling detection -> aware players bluff-catch lighter!
        if (hasSample && rates.af > 1.9 && rates.vpip > 0.38) {
          maniacBarreling = true;
          callCutoff -= 7.5 * memWeight;
        } else if (hasSample && rates.vpip < 0.20 && rates.pfr < 0.13) {
          // Known Nit betting -> fold marginal hands
          callCutoff += 6.5 * memWeight;
          raiseCutoff += 7.0 * memWeight;
        }
      }

      if (maxOpponentAgg > 0) {
        callCutoff += maxOpponentAgg * awareness * 3.8;
        raiseCutoff += maxOpponentAgg * awareness * 5.0;
      }

      if (passiveWakeUp && handEval.type <= HandRankType.OnePair) {
        // Big alarm: passive player woke up on turn/river -> downgrade 1-pair heavily
        callCutoff += 15.0 * awareness;
        raiseCutoff += 18.0 * awareness;
      } else if (maniacBarreling && handEval.type >= HandRankType.OnePair && usesHoleCardForMade) {
        // Call down lighter against maniacs
        callCutoff -= 4.0 * awareness;
      }
    } else {
      // Checked to us (toCall === 0): exploit checked-through weakness & opponent fold rates
      let maxWeakness = 0;
      let avgOppFoldToBet = 0;
      let sampleCount = 0;
      let facingCallingStation = false;

      for (const opp of activeOpponents) {
        const w = getPlayerPastWeakness(opp, street);
        if (w > maxWeakness) maxWeakness = w;

        const oppStats = sessionMemory?.byPlayer[opp.id];
        const rates = getPlayerObservedRates(oppStats);
        if (rates.sampleSize >= 10) {
          avgOppFoldToBet += rates.foldToBet;
          sampleCount++;
          if (rates.foldToBet < 0.26 && rates.wtsd > 0.44) {
            facingCallingStation = true;
          }
        }
      }

      if (maxWeakness > 0) {
        raiseCutoff = Math.max(16, raiseCutoff - maxWeakness * awareness * 5.0);
      }

      if (sampleCount > 0) {
        const meanFold = avgOppFoldToBet / sampleCount;
        const memWeight = clamp(awareness, 0, 1.2);
        if (meanFold > 0.48) {
          // Opponents fold too much -> bet wider / steal more
          raiseCutoff -= 5.5 * memWeight;
        } else if (facingCallingStation) {
          // Against calling stations: value-bet thinner with real pairs, DON'T bluff with air!
          if (usesHoleCardForMade && handEval.type >= HandRankType.OnePair && strength >= 22) {
            raiseCutoff -= 6.5 * memWeight;
          } else if (!usesHoleCardForMade) {
            raiseCutoff += 10.0 * memWeight;
          }
        }
      }
    }

    // Checked-around prior streets indicate weak capped ranges -> attack more often
    let checkedAroundCount = 0;
    if ((street === 'turn' || street === 'river') && players.every(p => (p.streetBets?.flop ?? 0) === 0)) {
      checkedAroundCount++;
    }
    if (street === 'river' && players.every(p => (p.streetBets?.turn ?? 0) === 0)) {
      checkedAroundCount++;
    }
    if (checkedAroundCount > 0) {
      raiseCutoff = Math.max(14, raiseCutoff - checkedAroundCount * awareness * 6.5);
      callCutoff = Math.max(10, callCutoff - checkedAroundCount * awareness * 3.0);
    }
  }

  // =========================================================================
  // TACTICAL LIMIT HOLD'EM PLAYS (C-bet, Check to PFA, Check-Raise, Slowplay, Free Card)
  // =========================================================================
  let tacticalRaiseBonus = 0; // Shifts effective raise probability
  let tacticalBetFloorProb = 0; // Direct minimum bet probability for realistic flop c-bets & LP stabs
  let forceCheckTrap = false;

  const opponentsBehind = activeOpponents.filter(op => getPostFlopOrder(op.id, btnIndex, 8) > myOrder).length;
  const hasRealFlopPiece =
    (usesHoleCardForMade && handEval.type >= HandRankType.OnePair) ||
    draws.hasFlushDraw ||
    draws.hasOESD ||
    draws.isComboDraw;
  const hasSoftFlopEquity =
    hasRealFlopPiece ||
    draws.overcardCount >= 2 ||
    (draws.hasGutshot && draws.overcardCount >= 1);

  if (toCall === 0) {
    // 1. Continuation Bet (Flop, PFA, checked to us — both HU/3-way and multi-way!)
    if (street === 'flop' && isPreflopAggressor) {
      const boardFavorable =
        boardTexture.wetness === 'dry' ||
        boardTexture.highCardTier === 'ace-high' ||
        boardTexture.highCardTier === 'broadway';

      let baseCbet =
        profile.style === 'LAG' ? 0.84 :
        profile.style === 'TAG' ? 0.76 :
        profile.style === 'STANDARD' ? 0.64 :
        profile.style === 'NIT' ? 0.54 :
        0.24; // LP stays mostly passive unless they hit

      // Scale smoothly by field size (more selective in 4-5+ way pots, not 0%!)
      if (activePlayersCount === 2) baseCbet += 0.10;
      else if (activePlayersCount === 4) baseCbet -= 0.19;
      else if (activePlayersCount >= 5) baseCbet -= 0.30;

      if (boardFavorable) baseCbet += 0.08;
      else if (boardTexture.wetness === 'very-wet') baseCbet -= 0.12;

      if (hasRealFlopPiece) {
        baseCbet += 0.16;
      } else if (hasSoftFlopEquity) {
        baseCbet += 0.06;
      } else if (activePlayersCount >= 4) {
        // Total air into 4+ players: often checks back rather than firing blindly
        baseCbet -= 0.24;
      }

      tacticalRaiseBonus += activePlayersCount <= 3 ? (10 + agg * 10) : (5 + agg * 7);
      tacticalBetFloorProb = Math.max(tacticalBetFloorProb, clamp(baseCbet, 0.10, 0.90));
    }

    // 2. Late-Position Flop Bet when Checked To in Multi-way / Limped Pots
    // In live 4/8 Limit, when early/mid players check the flop around to CO/BTN, late position frequently bets!
    if (
      street === 'flop' &&
      !pfaActiveAndYetToAct &&
      (opponentsBehind === 0 || (opponentsBehind === 1 && activePlayersCount >= 3))
    ) {
      const isLast = opponentsBehind === 0;
      const styleScale =
        profile.style === 'LAG' ? 1.25 :
        profile.style === 'TAG' ? 1.12 :
        profile.style === 'STANDARD' ? 0.95 :
        profile.style === 'NIT' ? 0.68 :
        0.38; // LP Calling Station still checks back much more often

      tacticalRaiseBonus += (isLast ? 8.5 : 4.5) * styleScale;

      let lpBetProb = 0;
      if (usesHoleCardForMade && handEval.type >= HandRankType.OnePair) {
        // Any real pair (top/mid/bottom/pocket pair) checked to in late position bets frequently
        lpBetProb = (isLast ? 0.68 : 0.46) * styleScale;
      } else if (draws.isComboDraw || draws.hasFlushDraw || draws.hasOESD) {
        // Strong draws in position bet for value (multi-way) & free-card leverage
        lpBetProb = (isLast ? 0.56 : 0.36) * styleScale;
      } else if (hasSoftFlopEquity) {
        // Two overcards or gutshot + overcard
        lpBetProb = (isLast ? 0.34 : 0.18) * styleScale;
      } else if (isLast && boardTexture.wetness === 'dry') {
        // Occasional positional stab on a dry checked-to board
        lpBetProb = 0.16 * styleScale;
      } else if (isLast) {
        lpBetProb = 0.08 * styleScale;
      }

      tacticalBetFloorProb = Math.max(tacticalBetFloorProb, clamp(lpBetProb, 0, 0.85));
    }

    // 3. OOP Non-Aggressor: default to checking to the PFA instead of donk-betting!
    if (street === 'flop' && !isPreflopAggressor && pfaActiveAndYetToAct) {
      if (profile.style === 'TAG' || profile.style === 'STANDARD' || profile.style === 'NIT') {
        // Strong hands may check-raise trap; medium/weak hands check to PFA
        if (strength >= 48 && Math.random() < 0.65) {
          forceCheckTrap = true;
        } else if (strength < 48) {
          tacticalRaiseBonus -= 18; // Strongly suppress random OOP donk bets
        }
      } else if (profile.style === 'LP') {
        tacticalRaiseBonus -= 10;
      }
    }

    // 4. Dry-flop slowplay with monster (Set / Full House / Quads / Top Two) to raise the $8 turn!
    if (
      street === 'flop' &&
      boardTexture.wetness === 'dry' &&
      (madeCategory === 'set' || madeCategory === 'full-house' || madeCategory === 'quads' || madeCategory === 'two-pair-top') &&
      (profile.style === 'TAG' || profile.style === 'STANDARD') &&
      Math.random() < 0.35
    ) {
      forceCheckTrap = true;
    }

    // 4. IP Pot-Control Check-Back on Turn with medium 1-pair on scary/wet boards
    if (
      street === 'turn' &&
      isInPosition &&
      (madeCategory === 'second-pair' || madeCategory === 'top-pair-weak') &&
      boardTexture.wetness === 'very-wet' &&
      profile.style !== 'LAG'
    ) {
      tacticalRaiseBonus -= 10;
    }

    // 5. IP Thin Value / River Stab when checked through
    if (isInPosition && (street === 'turn' || street === 'river')) {
      tacticalRaiseBonus += 4.5 + agg * 4.0;
    }
  } else {
    // Facing a bet (toCall > 0):

    // 1. Check-raise follow-through (we checked earlier on this street!)
    if (didCheckThisStreet && raisesCount === 1 && !isCapped) {
      if (strength >= 45 || (street === 'flop' && draws.isComboDraw)) {
        tacticalRaiseBonus += 14;
      }
    }

    // 2. IP Free-Card Flop Raise with strong draws (Flush Draw, OESD, Combo Draw)
    if (
      street === 'flop' &&
      isInPosition &&
      raisesCount === 1 &&
      !isCapped &&
      (draws.hasFlushDraw || draws.hasOESD || draws.isComboDraw) &&
      (profile.style === 'TAG' || profile.style === 'LAG' || profile.style === 'STANDARD')
    ) {
      tacticalRaiseBonus += draws.isComboDraw ? 16 : 9;
    }

    // 3. Dry-flop smooth-call slowplay to raise the $8 turn
    if (
      street === 'flop' &&
      boardTexture.wetness === 'dry' &&
      raisesCount === 1 &&
      (madeCategory === 'set' || madeCategory === 'full-house' || madeCategory === 'quads') &&
      (profile.style === 'TAG' || profile.style === 'STANDARD') &&
      Math.random() < 0.32
    ) {
      tacticalRaiseBonus -= 25; // Smooth-call flop, ambush turn
    }
  }

  // 3-bet / 4-bet street caution postflop
  if (raisesCount >= 2) {
    raiseCutoff = Math.max(raiseCutoff + 20, 60);
    if (street === 'flop') {
      // Allow calling flop 3-bets with combo draws, strong flush/straight draws, or strong top pair+
      callCutoff = Math.max(callCutoff + 8, 20);
    } else {
      callCutoff = Math.max(callCutoff + 13, 33);
    }
  }

  // River reality check: draws have missed; require actual made hand unless bluffing
  if (street === 'river' && !usesHoleCardForMade) {
    callCutoff = Math.max(callCutoff, 26);
    raiseCutoff = Math.max(raiseCutoff, 48);
  }

  // =========================================================================
  // EQUITY-DRIVEN SEMI-BLUFFS & RARE PURE BLUFFS
  // =========================================================================
  let semiBluffProb = 0;
  if (!isCapped && raisesCount < 2 && !forceCheckTrap) {
    if (street === 'flop' || street === 'turn') {
      // Semi-bluff with real equity (draws, combo draws, overcards on dry boards)
      const drawEquityFactor =
        (draws.isComboDraw ? 0.36 : 0) +
        (draws.hasFlushDraw ? 0.18 : 0) +
        (draws.hasOESD ? 0.16 : 0) +
        (draws.hasGutshot && draws.overcardCount >= 1 ? 0.08 : 0) +
        (draws.overcardCount === 2 && boardTexture.wetness === 'dry' && toCall === 0 ? 0.10 : 0);

      semiBluffProb = drawEquityFactor * (0.3 + agg * 0.85);

      // Pure air bluff (very rare except LAG or IP checked-to spots)
      if (drawEquityFactor === 0 && toCall === 0) {
        semiBluffProb = profile.style === 'LAG' ? 0.14 : (isInPosition ? agg * 0.04 : 0.01);
      }
    } else if (street === 'river' && toCall === 0 && isInPosition) {
      // River stab bluff when checked to in position (mostly LAG/TAG with busted draws)
      semiBluffProb = profile.style === 'LAG' ? 0.16 : (profile.style === 'TAG' ? 0.06 : 0.02);
    }
  }

  // =========================================================================
  // SOFT PROBABILISTIC DECISION (Sigmoid blending — no rigid cliffs)
  // =========================================================================
  if (forceCheckTrap && toCall === 0) {
    return 'call'; // Check to trap / slowplay
  }

  const temp = Math.max(4.0, 4.5 + profile.randomnessFactor * 2.0);
  const effectiveRaiseStrength = strength + tacticalRaiseBonus;

  let pContinue = toCall === 0 ? 1.0 : sigmoid((strength - callCutoff) / temp);
  let pRaise = isCapped ? 0 : sigmoid((effectiveRaiseStrength - raiseCutoff) / temp);

  // Blend in equity-driven semi-bluff probability & tactical flop c-bet / late-position bet tendency
  if (semiBluffProb > 0 && !isCapped) {
    pRaise = Math.max(pRaise, Math.min(0.65, pRaise + semiBluffProb * (1 - pRaise)));
  }
  if (tacticalBetFloorProb > 0 && toCall === 0 && !isCapped && !forceCheckTrap) {
    pRaise = Math.max(pRaise, tacticalBetFloorProb);
  }

  // Calling Stations stay passive unless genuinely holding a strong hand
  // (avoid double-penalizing LP when they hold a real pair checked all the way to them on the flop button)
  const lpFlopButtonPair =
    street === 'flop' &&
    toCall === 0 &&
    opponentsBehind === 0 &&
    usesHoleCardForMade &&
    handEval.type >= HandRankType.OnePair;
  if (profile.style === 'LP' && strength < 42 && !lpFlopButtonPair) {
    pRaise *= 0.28;
  }

  // Hard sanity guardrails so bots never fold the nuts or call river 4-bets with 7-high
  if (toCall === 0) {
    pContinue = 1.0;
  } else {
    if (strength >= callCutoff + 18) pContinue = 0.995;
    if (strength <= callCutoff - 18 && !draws.hasFlushDraw && !draws.hasOESD) pContinue = 0.005;
  }

  const finalRaise = clamp(Math.min(pContinue, pRaise), 0, 1);
  const finalCall = Math.max(0, pContinue - finalRaise);
  const finalFold = Math.max(0, 1 - pContinue);
  const sum = finalFold + finalCall + finalRaise;

  return sampleFromProbs({
    fold: finalFold / sum,
    call: finalCall / sum,
    raise: finalRaise / sum,
  });
}

export const AI_NAMES = [
  'Sam', 'Mike', 'Carl', 'Rocky', 'Pete', 'Ned', 'Alex', 'Jordan',
  'Taylor', 'Morgan', 'Chris', 'Pat', 'Terry', 'Robin', 'Casey',
  'Jamie', 'Skyler', 'Jesse', 'Kim', 'Kelly', 'Dana', 'Drew',
  'Ryan', 'Avery', 'Aiden', 'Blair', 'Gale', 'Quinn',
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
    historyAwareness: { min: 0.35, max: 0.50 },
  },
  TAG: {
    isPositionAware: true,
    baseChenThreshold: { min: 4.5, max: 5.5 },
    raiseChenThreshold: { min: 7.5, max: 9.0 },
    randomnessFactor: { min: 0.5, max: 1.0 },
    postFlopAggression: { min: 0.70, max: 0.85 },
    historyAwareness: { min: 0.70, max: 0.95 },
  },
  LP: {
    isPositionAware: false,
    baseChenThreshold: { min: 2.5, max: 3.5 },
    raiseChenThreshold: { min: 9.0, max: 11.0 },
    randomnessFactor: { min: 0.8, max: 1.2 },
    postFlopAggression: { min: 0.10, max: 0.25 },
    historyAwareness: { min: 0.05, max: 0.25 },
  },
  LAG: {
    isPositionAware: false,
    baseChenThreshold: { min: 2.5, max: 3.5 },
    raiseChenThreshold: { min: 5.4, max: 6.4 },
    randomnessFactor: { min: 1.1, max: 1.6 },
    postFlopAggression: { min: 0.85, max: 0.95 },
    historyAwareness: { min: 0.10, max: 0.30 },
  },
  NIT: {
    isPositionAware: true,
    baseChenThreshold: { min: 7.0, max: 8.0 },
    raiseChenThreshold: { min: 9.0, max: 10.5 },
    randomnessFactor: { min: 0.3, max: 0.7 },
    postFlopAggression: { min: 0.30, max: 0.50 },
    historyAwareness: { min: 0.65, max: 0.85 },
  },
};

export function getRandomAIProfile(name?: string): AIProfile {
  const roll = Math.random() * 100;
  let style: 'TAG' | 'LAG' | 'LP' | 'STANDARD' | 'NIT';

  if (roll < 44) {
    style = 'STANDARD';
  } else if (roll < 74) {
    style = 'LP';
  } else if (roll < 90) {
    style = 'TAG';
  } else if (roll < 96) {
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
  };
}

export function getRandomNames(count = 7): string[] {
  const shuffled = [...AI_NAMES].sort(() => Math.random() - 0.5);
  return shuffled.slice(0, count);
}
