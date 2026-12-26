import type { Card, Rank, Suit } from './deck';
import type { PositionBucket, PositionName } from './gameEngine';

export const RANK_ORDER: Rank[] = [14, 13, 12, 11, 10, 9, 8, 7, 6, 5, 4, 3, 2];
export const RANK_CHARS = ['A', 'K', 'Q', 'J', 'T', '9', '8', '7', '6', '5', '4', '3', '2'] as const;

export interface CanonicalHand {
  index: number;     // 0..168 (row * 13 + col)
  key: string;       // e.g. 'AA', 'AKs', 'AKo'
  row: number;       // 0..12
  col: number;       // 0..12
  highRank: Rank;
  lowRank: Rank;
  suited: boolean;
  isPair: boolean;
  combos: number;    // 6 (pair), 4 (suited), 12 (offsuit)
  shortHandedScore: number; // 0..100
  multiWayScore: number;    // 0..100
  dominationRisk: number;   // 0..100
  representativeCards: [Card, Card];
}

export interface BucketTarget {
  vpip: number; // 5..70 (%)
  pfr: number;  // 2..50 (%)
}

export type HeroPreflopTargets = Record<PositionBucket, BucketTarget>;

export const DEFAULT_PREFLOP_TARGETS: HeroPreflopTargets = {
  early: { vpip: 16, pfr: 13 },
  mid: { vpip: 23, pfr: 16 },
  late: { vpip: 34, pfr: 24 },
  blinds: { vpip: 36, pfr: 12 },
};

const STORAGE_KEY = 'limit_poker_preflop_targets_v1';

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

export function loadHeroPreflopTargets(): HeroPreflopTargets {
  if (typeof window === 'undefined' || !window.localStorage) {
    return { ...DEFAULT_PREFLOP_TARGETS };
  }
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return { ...DEFAULT_PREFLOP_TARGETS };
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return { ...DEFAULT_PREFLOP_TARGETS };
    const obj = parsed as Record<string, unknown>;
    const buckets: PositionBucket[] = ['early', 'mid', 'late', 'blinds'];
    const result: HeroPreflopTargets = { ...DEFAULT_PREFLOP_TARGETS };
    for (const b of buckets) {
      const entry = obj[b];
      if (entry && typeof entry === 'object') {
        const rec = entry as Record<string, unknown>;
        const vpip = typeof rec.vpip === 'number' && Number.isFinite(rec.vpip)
          ? Math.round(clamp(rec.vpip, 5, 75))
          : DEFAULT_PREFLOP_TARGETS[b].vpip;
        const pfr = typeof rec.pfr === 'number' && Number.isFinite(rec.pfr)
          ? Math.round(clamp(rec.pfr, 2, vpip))
          : Math.min(vpip, DEFAULT_PREFLOP_TARGETS[b].pfr);
        result[b] = { vpip, pfr };
      }
    }
    return result;
  } catch {
    return { ...DEFAULT_PREFLOP_TARGETS };
  }
}

export function saveHeroPreflopTargets(targets: HeroPreflopTargets): void {
  if (typeof window === 'undefined' || !window.localStorage) return;
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(targets));
  } catch {
    // Ignore quota/privacy storage errors
  }
}

function rankToChar(r: Rank): string {
  return RANK_CHARS[14 - r];
}

function computeHandAttributes(
  highRank: Rank,
  lowRank: Rank,
  suited: boolean,
  isPair: boolean
): { shortHandedScore: number; multiWayScore: number; dominationRisk: number } {
  if (isPair) {
    // Pairs: AA=100 down to 22=40 short-handed; high multi-way set-mining value; low domination risk
    const pairTableSH: Record<number, number> = {
      14: 100, 13: 97, 12: 94, 11: 90, 10: 85, 9: 79, 8: 73,
      7: 67, 6: 61, 5: 55, 4: 49, 3: 43, 2: 39,
    };
    const pairTableMW: Record<number, number> = {
      14: 100, 13: 96, 12: 92, 11: 88, 10: 84, 9: 80, 8: 76,
      7: 73, 6: 70, 5: 67, 4: 64, 3: 60, 2: 57,
    };
    const pairDom: Record<number, number> = {
      14: 0, 13: 3, 12: 6, 11: 12, 10: 15, 9: 16, 8: 15,
      7: 13, 6: 11, 5: 10, 4: 9, 3: 8, 2: 8,
    };
    return {
      shortHandedScore: pairTableSH[highRank],
      multiWayScore: pairTableMW[highRank],
      dominationRisk: pairDom[highRank],
    };
  }

  const gap = highRank - lowRank - 1;
  const bothBroadway = highRank >= 10 && lowRank >= 10;

  // High-card baseline (0..100)
  const highVal: Record<number, number> = {
    14: 46, 13: 37, 12: 31, 11: 26, 10: 22, 9: 18, 8: 15,
    7: 12, 6: 10, 5: 8, 4: 6, 3: 4, 2: 2,
  };
  const lowVal: Record<number, number> = {
    13: 34, 12: 29, 11: 25, 10: 21, 9: 16, 8: 13, 7: 10,
    6: 8, 5: 7, 4: 5, 3: 3, 2: 1,
  };

  let sh = highVal[highRank] + lowVal[lowRank];
  if (suited) sh += 9.5;
  if (bothBroadway) sh += 6.5;

  // Gap penalties / connectedness for short-handed play
  if (gap === 0 && lowRank >= 5) sh += 5.5;
  else if (gap === 0) sh += 3.0;
  else if (gap === 1 && lowRank >= 5) sh += 2.5;
  else if (gap === 2 && lowRank >= 6) sh += 0.5;
  else if (gap >= 4 && highRank < 14) sh -= 4.5;

  // Wheel ace connectedness (A5, A4, A3, A2)
  if (highRank === 14 && lowRank <= 5) sh += 2.0;

  sh = clamp(Math.round(sh * 10) / 10, 4, 96);

  // Multi-way Limit Hold'em equity score (heavily rewards suitedness, nut-flush potential, connectedness)
  let mw = (highVal[highRank] * 0.62) + (lowVal[lowRank] * 0.68);
  if (suited) {
    mw += 23.0;
    if (highRank === 14) mw += 14.0;      // Nut flush draw gold (A2s-A9s)
    else if (highRank === 13) mw += 7.5;  // Second-nut flush potential (K2s-K9s)
    else if (highRank === 12) mw += 3.5;

    // Suited connectors & 1-gappers explode in multi-way Limit pots (e.g., 76s, 87s, 98s, J9s, T8s)
    if (gap === 0 && lowRank >= 4) mw += 16.0;
    else if (gap === 0) mw += 10.0;
    else if (gap === 1 && lowRank >= 4) mw += 11.5;
    else if (gap === 2 && lowRank >= 5) mw += 6.0;
    if (highRank === 14 && lowRank <= 5) mw += 4.5; // Wheel straight + nut flush!
  } else {
    // Offsuit hands suffer much more in multi-way Limit pots unless big broadways
    if (bothBroadway) mw += 7.0;
    else if (gap === 0 && lowRank >= 7) mw += 5.0;
    else if (gap >= 3) mw -= 6.0;
    if (highRank === 14 && lowRank <= 9) mw -= 7.0; // Offsuit rag aces play terribly multi-way
  }
  if (bothBroadway && suited) mw += 10.0;

  mw = clamp(Math.round(mw * 10) / 10, 3, 95);

  // Domination risk (reverse implied odds vs tight raising ranges)
  let dom: number;
  if (highRank === 14) {
    if (lowRank === 13) dom = 4;
    else if (lowRank === 12) dom = suited ? 12 : 22;
    else if (lowRank === 11) dom = suited ? 22 : 48;
    else if (lowRank === 10) dom = suited ? 30 : 66;
    else dom = suited ? 32 : 84; // A9o-A2o heavily dominated vs EP raise!
  } else if (highRank === 13) {
    if (lowRank === 12) dom = suited ? 20 : 38;
    else if (lowRank === 11) dom = suited ? 32 : 68;
    else if (lowRank === 10) dom = suited ? 38 : 78;
    else dom = suited ? 45 : 88;
  } else if (highRank === 12) {
    if (lowRank === 11) dom = suited ? 30 : 66;
    else if (lowRank === 10) dom = suited ? 36 : 80;
    else dom = suited ? 48 : 88;
  } else if (highRank === 11) {
    if (lowRank === 10) dom = suited ? 24 : 62;
    else if (lowRank === 9) dom = suited ? 30 : 78;
    else dom = suited ? 44 : 84;
  } else if (suited && gap <= 1 && lowRank >= 4) {
    // Suited connectors have very low domination risk (rarely making dominated top pair)
    dom = 14;
  } else if (suited && gap === 2) {
    dom = 24;
  } else {
    dom = suited ? 38 : 70;
  }

  return {
    shortHandedScore: sh,
    multiWayScore: mw,
    dominationRisk: clamp(dom, 0, 95),
  };
}

function buildCanonicalHands(): CanonicalHand[] {
  const hands: CanonicalHand[] = [];
  for (let row = 0; row < 13; row++) {
    for (let col = 0; col < 13; col++) {
      const rRow = RANK_ORDER[row];
      const rCol = RANK_ORDER[col];
      const isPair = row === col;
      const suited = row < col;
      const highRank = (rRow >= rCol ? rRow : rCol) as Rank;
      const lowRank = (rRow >= rCol ? rCol : rRow) as Rank;

      const key = isPair
        ? `${rankToChar(highRank)}${rankToChar(lowRank)}`
        : `${rankToChar(highRank)}${rankToChar(lowRank)}${suited ? 's' : 'o'}`;

      const combos = isPair ? 6 : suited ? 4 : 12;
      const attrs = computeHandAttributes(highRank, lowRank, suited, isPair);

      const representativeCards: [Card, Card] = isPair
        ? [{ rank: highRank, suit: 'S' as Suit }, { rank: lowRank, suit: 'H' as Suit }]
        : suited
          ? [{ rank: highRank, suit: 'S' as Suit }, { rank: lowRank, suit: 'S' as Suit }]
          : [{ rank: highRank, suit: 'S' as Suit }, { rank: lowRank, suit: 'H' as Suit }];

      hands.push({
        index: row * 13 + col,
        key,
        row,
        col,
        highRank,
        lowRank,
        suited,
        isPair,
        combos,
        ...attrs,
        representativeCards,
      });
    }
  }
  return hands;
}

export const CANONICAL_HANDS: CanonicalHand[] = buildCanonicalHands();

const HAND_BY_KEY = new Map<string, CanonicalHand>(
  CANONICAL_HANDS.map(h => [h.key, h])
);

export function getCanonicalHandKey(cards: Card[]): string {
  if (cards.length < 2) return '';
  const r1 = Math.max(cards[0].rank, cards[1].rank) as Rank;
  const r2 = Math.min(cards[0].rank, cards[1].rank) as Rank;
  if (r1 === r2) return `${rankToChar(r1)}${rankToChar(r2)}`;
  const suited = cards[0].suit === cards[1].suit;
  return `${rankToChar(r1)}${rankToChar(r2)}${suited ? 's' : 'o'}`;
}

export function getCanonicalHand(cards: Card[]): CanonicalHand | undefined {
  return HAND_BY_KEY.get(getCanonicalHandKey(cards));
}

export function getCanonicalHandByKey(key: string): CanonicalHand | undefined {
  return HAND_BY_KEY.get(key);
}

// Precompute base unopened percentiles (0..100, combo-weighted across 1,326 combos)
const BASE_UNOPENED_PERCENTILE = (() => {
  const scored = CANONICAL_HANDS.map(h => ({
    key: h.key,
    combos: h.combos,
    score: h.shortHandedScore * 0.80 + h.multiWayScore * 0.20,
  })).sort((a, b) => b.score - a.score);

  const map = new Map<string, number>();
  let cumCombos = 0;
  for (const item of scored) {
    cumCombos += item.combos;
    map.set(item.key, (cumCombos / 1326) * 100);
  }
  return map;
})();

export interface PreflopSpotParams {
  heroCards: Card[];
  position: PositionName;
  positionBucket: PositionBucket;
  numLimpers: number;
  numRaises: number;
  raiserPosition: PositionName | null;
  potSize: number;
  toCall: number;
  alreadyInvested: number;
  heroTargets: HeroPreflopTargets;
}

export type PreflopVerdict = 'In Range' | 'Borderline' | 'Too Loose';
export type PreflopRecommendedAction = 'Raise' | 'Call' | 'Check' | 'Fold';

export interface PreflopGridCell {
  key: string;
  row: number;
  col: number;
  action: 'raise' | 'call' | 'borderline' | 'fold';
  percentile: number;
  isHero: boolean;
}

export interface PreflopSpotReport {
  handKey: string;
  spotLabel: string;
  basePercentile: number;
  contextPercentile: number;
  percentileDelta: number; // negative = improved in this spot (e.g. 28% -> 14% = -14%)
  bucketTargetVpip: number;
  bucketTargetPfr: number;
  effectiveTargetVpip: number;
  effectiveTargetPfr: number;
  verdict: PreflopVerdict;
  recommendedAction: PreflopRecommendedAction;
  reasonTags: string[];
  grid: PreflopGridCell[][]; // 13x13
}

function isEarlyPosition(pos: PositionName | null): boolean {
  return pos === 'UTG' || pos === 'UTG+1';
}

function isLatePosition(pos: PositionName | null): boolean {
  return pos === 'CO' || pos === 'BTN';
}

/**
 * Dynamically evaluates all 169 starting hands for the exact live preflop spot (<1ms)
 * and builds Hero's spot report + dynamic 13x13 grid.
 */
export function evaluatePreflopSpot(params: PreflopSpotParams): PreflopSpotReport {
  const {
    heroCards,
    position,
    positionBucket,
    numLimpers,
    numRaises,
    raiserPosition,
    potSize,
    toCall,
    alreadyInvested,
    heroTargets,
  } = params;

  const heroHand = getCanonicalHand(heroCards) ?? CANONICAL_HANDS[0];
  const basePercentile = BASE_UNOPENED_PERCENTILE.get(heroHand.key) ?? 50;
  const bucketTarget = heroTargets[positionBucket];

  // Dynamic attribute weights based on live table context
  const potOdds = toCall > 0 ? potSize / toCall : 10;
  const multiWayPot = numLimpers >= 1 || (potOdds >= 5.0 && numRaises <= 1);

  let multiWayWeight = 0.20;
  if (numLimpers >= 1) {
    multiWayWeight = clamp(0.24 + numLimpers * 0.14, 0.24, 0.68);
  } else if (numRaises === 1 && potOdds >= 5.5) {
    multiWayWeight = 0.45;
  } else if (position === 'BB' && toCall <= 4) {
    multiWayWeight = 0.38;
  }

  // Domination penalty weight when facing raises
  let domWeight = 0.04;
  if (numRaises === 1) {
    if (isEarlyPosition(raiserPosition)) domWeight = 0.34;
    else if (isLatePosition(raiserPosition)) domWeight = 0.14;
    else domWeight = 0.24;
  } else if (numRaises >= 2) {
    domWeight = 0.42;
  }

  const shortWeight = 1 - multiWayWeight;

  // Score and rank all 169 hands for this exact context
  const ranked = CANONICAL_HANDS.map(h => {
    const contextScore =
      h.shortHandedScore * shortWeight +
      h.multiWayScore * multiWayWeight -
      h.dominationRisk * domWeight;
    return { hand: h, contextScore };
  }).sort((a, b) => b.contextScore - a.contextScore);

  const percentileByIndex = new Float64Array(169);
  let cumCombos = 0;
  for (const item of ranked) {
    cumCombos += item.hand.combos;
    percentileByIndex[item.hand.index] = (cumCombos / 1326) * 100;
  }

  const contextPercentile = percentileByIndex[heroHand.index];
  const percentileDelta = contextPercentile - basePercentile;

  // Adjust Hero's bucket target VPIP / PFR for facing-action / pot-odds context
  let effectiveTargetVpip = bucketTarget.vpip;
  let effectiveTargetPfr = bucketTarget.pfr;

  if (numRaises === 0) {
    if (numLimpers > 0) {
      // Over-limping / isolating limpers: wider VPIP in multi-way Limit pots, selective value/iso raises
      effectiveTargetVpip = clamp(bucketTarget.vpip + Math.min(4, numLimpers) * 3.0, 10, 62);
      effectiveTargetPfr = clamp(bucketTarget.pfr * 0.85, 6, effectiveTargetVpip);
    }
    if (position === 'SB' && toCall === 2) {
      // Completing SB for half a small bet ($2) in Limit gets huge odds
      effectiveTargetVpip = clamp(effectiveTargetVpip + 10 + numLimpers * 3, 25, 68);
    }
  } else if (numRaises === 1) {
    // Facing a single open raise
    const coldCallFactor = isEarlyPosition(raiserPosition)
      ? 0.50
      : isLatePosition(raiserPosition)
        ? 0.78
        : 0.64;
    const threeBetFactor = isEarlyPosition(raiserPosition)
      ? 0.38
      : isLatePosition(raiserPosition)
        ? 0.65
        : 0.50;

    effectiveTargetVpip = bucketTarget.vpip * coldCallFactor;
    effectiveTargetPfr = bucketTarget.pfr * threeBetFactor;

    // Defending blinds or closing action with money already in / huge multi-way pot odds
    if (alreadyInvested >= 4 && toCall <= 4) {
      // BB defending 1 more small bet ($4) gets great Limit pot odds!
      const oddsBoost = clamp((potOdds - 3.0) * 6.5, 4, 28);
      effectiveTargetVpip = clamp(effectiveTargetVpip + oddsBoost, 18, 65);
    } else if (alreadyInvested >= 2 && potOdds >= 4.5) {
      effectiveTargetVpip = clamp(effectiveTargetVpip + (potOdds - 3.5) * 4.0, 14, 52);
    } else if (potOdds >= 5.5) {
      // Multi-way cold-call with callers already in
      effectiveTargetVpip = clamp(effectiveTargetVpip + 6, 12, 36);
    }
  } else {
    // Facing a 3-bet or cap (2+ raises)
    effectiveTargetVpip = bucketTarget.vpip * 0.34;
    effectiveTargetPfr = Math.min(6.5, bucketTarget.pfr * 0.30);
    if (alreadyInvested >= 8 && toCall <= 4 && potOdds >= 6.0) {
      // Already have 2 bets in and getting huge odds to call 1 more bet
      effectiveTargetVpip = clamp(effectiveTargetVpip + 14, 12, 34);
    }
  }

  effectiveTargetVpip = Math.round(clamp(effectiveTargetVpip, 5, 75) * 10) / 10;
  effectiveTargetPfr = Math.round(clamp(effectiveTargetPfr, 2.5, effectiveTargetVpip) * 10) / 10;

  // Determine verdict & recommended action
  let verdict: PreflopVerdict;
  let recommendedAction: PreflopRecommendedAction;
  const borderlineMargin = 4.5;

  if (toCall === 0) {
    verdict = 'In Range';
    recommendedAction = contextPercentile <= effectiveTargetPfr ? 'Raise' : 'Check';
  } else if (contextPercentile <= effectiveTargetPfr) {
    verdict = 'In Range';
    recommendedAction = 'Raise';
  } else if (contextPercentile <= effectiveTargetVpip) {
    verdict = 'In Range';
    recommendedAction = 'Call';
  } else if (contextPercentile <= effectiveTargetVpip + borderlineMargin) {
    verdict = 'Borderline';
    recommendedAction = 'Call';
  } else {
    verdict = 'Too Loose';
    recommendedAction = 'Fold';
  }

  // Spot label
  let spotLabel = `${position} · Unopened`;
  if (numRaises === 0 && numLimpers > 0) {
    spotLabel = `${position} · ${numLimpers} Limper${numLimpers > 1 ? 's' : ''}`;
  } else if (numRaises === 1) {
    spotLabel = `${position} · Facing ${raiserPosition ?? 'EP'} Raise${numLimpers > 0 ? ` + ${numLimpers} Call` : ''}`;
  } else if (numRaises >= 2) {
    spotLabel = `${position} · Facing ${numRaises === 2 ? '3-Bet' : numRaises === 3 ? '4-Bet' : 'Cap'}`;
  }

  // Concise explanation tags
  const reasonTags: string[] = [];
  if (toCall === 0) {
    reasonTags.push('Free BB option');
  }
  if (multiWayPot && percentileDelta <= -4) {
    reasonTags.push(
      `Multi-way boost (${numLimpers > 0 ? `+${numLimpers} limper${numLimpers > 1 ? 's' : ''}` : 'multi-way pot'})`
    );
  } else if (multiWayPot && percentileDelta >= 5) {
    reasonTags.push('Offsuit multi-way downgrade');
  }
  if (numRaises >= 1 && heroHand.dominationRisk >= 55) {
    reasonTags.push(`Domination risk vs ${raiserPosition ?? 'raise'}`);
  }
  if (toCall > 0 && potOdds >= 5.0) {
    reasonTags.push(`Great pot odds (${potOdds.toFixed(1)}:1)`);
  } else if (toCall >= 8 && potOdds < 3.0) {
    reasonTags.push(`Cold-calling 2 bets (${potOdds.toFixed(1)}:1)`);
  }
  if (heroHand.isPair && heroHand.highRank <= 8 && multiWayPot) {
    reasonTags.push('Set-mining equity');
  }
  if (heroHand.suited && heroHand.highRank === 14 && multiWayPot) {
    reasonTags.push('Nut flush potential');
  }

  // Build 13x13 dynamic grid
  const grid: PreflopGridCell[][] = [];
  for (let r = 0; r < 13; r++) {
    const rowArr: PreflopGridCell[] = [];
    for (let c = 0; c < 13; c++) {
      const idx = r * 13 + c;
      const h = CANONICAL_HANDS[idx];
      const pct = percentileByIndex[idx];
      let action: PreflopGridCell['action'] = 'fold';
      if (pct <= effectiveTargetPfr) action = 'raise';
      else if (pct <= effectiveTargetVpip || toCall === 0) action = 'call';
      else if (pct <= effectiveTargetVpip + borderlineMargin) action = 'borderline';

      rowArr.push({
        key: h.key,
        row: r,
        col: c,
        action,
        percentile: pct,
        isHero: h.key === heroHand.key,
      });
    }
    grid.push(rowArr);
  }

  return {
    handKey: heroHand.key,
    spotLabel,
    basePercentile,
    contextPercentile,
    percentileDelta,
    bucketTargetVpip: bucketTarget.vpip,
    bucketTargetPfr: bucketTarget.pfr,
    effectiveTargetVpip,
    effectiveTargetPfr,
    verdict,
    recommendedAction,
    reasonTags: reasonTags.slice(0, 3),
    grid,
  };
}
