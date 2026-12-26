import type { Card, Suit } from './deck';
import { encodeCard, evaluate7CardFastEncoded } from './evaluator';
import { analyzePostFlopHand } from './handAnalysis';
import type { PostFlopHandAnalysis } from './handAnalysis';
import { CANONICAL_HANDS } from './preflopModel';
import type { OpponentRangeEstimate } from './rangeEstimator';

export interface EquityResult {
  equity: number;      // 0..100 (win% + fractional tie%)
  winPct: number;      // 0..100
  tiePct: number;      // 0..100
  trialsRun: number;
  elapsedMs: number;
}

export interface PotOddsAndOutsReport {
  pot: number;
  toCall: number;
  potInBets: number;
  potUnitLabel: 'SB' | 'BB';
  potOddsRatio: number;       // e.g. 6.5 (for 6.5:1), Infinity when toCall === 0
  requiredEquity: number;     // 0..100
  evEdge: number;             // estEquity - requiredEquity
  callVerdict: 'Free Check' | '+EV Call' | 'Marginal' | '-EV Call';
  cleanOuts: number;
  dirtyOuts: number;
  totalOuts: number;
  effectiveOuts: number;
  nextCardHitPct: number;
  byRiverHitPct: number;
  analysis: PostFlopHandAnalysis;
}

// Map 0..51 deck index to encoded card integer `(suitIdx << 4) | rank`
const SUITS: Suit[] = ['H', 'D', 'C', 'S'];
const DECK_ENCODED = new Uint8Array(52);
for (let s = 0; s < 4; s++) {
  for (let r = 2; r <= 14; r++) {
    DECK_ENCODED[s * 13 + (r - 2)] = (s << 4) | r;
  }
}

function cardToDeckIdx(card: Card): number {
  const s = SUITS.indexOf(card.suit);
  return s * 13 + (card.rank - 2);
}

interface WeightedComboPool {
  c1: Uint8Array;
  c2: Uint8Array;
  cumWeights: Float64Array;
  totalWeight: number;
  length: number;
}

/**
 * Expands a 169-hand OpponentRangeEstimate into concrete live 2-card combos
 * (excluding dead Hero + board cards) with a CDF for O(log N) weighted sampling.
 */
function buildComboPool(
  range: OpponentRangeEstimate,
  deadMask: Uint8Array
): WeightedComboPool {
  const c1List: number[] = [];
  const c2List: number[] = [];
  const wList: number[] = [];

  let totalWeight = 0;

  for (let i = 0; i < 169; i++) {
    const weight = range.handLikelihoods[i];
    if (weight <= 1e-6) continue;

    const h = CANONICAL_HANDS[i];
    const rHi = h.highRank - 2;
    const rLo = h.lowRank - 2;

    if (h.isPair) {
      for (let s1 = 0; s1 < 4; s1++) {
        const idx1 = s1 * 13 + rHi;
        if (deadMask[idx1]) continue;
        for (let s2 = s1 + 1; s2 < 4; s2++) {
          const idx2 = s2 * 13 + rLo;
          if (deadMask[idx2]) continue;
          c1List.push(idx1);
          c2List.push(idx2);
          totalWeight += weight;
          wList.push(totalWeight);
        }
      }
    } else if (h.suited) {
      for (let s = 0; s < 4; s++) {
        const idx1 = s * 13 + rHi;
        const idx2 = s * 13 + rLo;
        if (deadMask[idx1] || deadMask[idx2]) continue;
        c1List.push(idx1);
        c2List.push(idx2);
        totalWeight += weight;
        wList.push(totalWeight);
      }
    } else {
      for (let s1 = 0; s1 < 4; s1++) {
        const idx1 = s1 * 13 + rHi;
        if (deadMask[idx1]) continue;
        for (let s2 = 0; s2 < 4; s2++) {
          if (s1 === s2) continue;
          const idx2 = s2 * 13 + rLo;
          if (deadMask[idx2]) continue;
          c1List.push(idx1);
          c2List.push(idx2);
          totalWeight += weight;
          wList.push(totalWeight);
        }
      }
    }
  }

  return {
    c1: Uint8Array.from(c1List),
    c2: Uint8Array.from(c2List),
    cumWeights: Float64Array.from(wList),
    totalWeight,
    length: c1List.length,
  };
}

function samplePoolIndex(pool: WeightedComboPool): number {
  const target = Math.random() * pool.totalWeight;
  let lo = 0;
  let hi = pool.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (pool.cumWeights[mid] < target) {
      lo = mid + 1;
    } else {
      hi = mid;
    }
  }
  return lo;
}

/**
 * Fast range-weighted Monte Carlo equity engine.
 * Samples non-colliding hole cards for each active opponent according to their
 * preflop range weights, deals remaining community cards, and evaluates with
 * `evaluate7CardFastEncoded` (<10ms for 1,500 trials).
 */
export function calculateRangeWeightedEquity(
  heroCards: Card[],
  communityCards: Card[],
  activeOpponentRanges: OpponentRangeEstimate[],
  trials: number = 1500
): EquityResult {
  const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();

  if (heroCards.length !== 2 || activeOpponentRanges.length === 0) {
    return { equity: 100, winPct: 100, tiePct: 0, trialsRun: 0, elapsedMs: 0 };
  }

  const baseDead = new Uint8Array(52);
  const heroEnc0 = encodeCard(heroCards[0]);
  const heroEnc1 = encodeCard(heroCards[1]);
  baseDead[cardToDeckIdx(heroCards[0])] = 1;
  baseDead[cardToDeckIdx(heroCards[1])] = 1;

  const boardEnc = new Uint8Array(5);
  const boardLen = communityCards.length;
  for (let i = 0; i < boardLen; i++) {
    boardEnc[i] = encodeCard(communityCards[i]);
    baseDead[cardToDeckIdx(communityCards[i])] = 1;
  }

  // Remaining live deck indices for uniform fallback & dealing remaining board cards
  const liveDeck: number[] = [];
  for (let i = 0; i < 52; i++) {
    if (!baseDead[i]) liveDeck.push(i);
  }
  const liveLen = liveDeck.length;

  const pools = activeOpponentRanges.map(r => buildComboPool(r, baseDead));
  const numOpps = pools.length;
  const oppCard0 = new Uint8Array(numOpps);
  const oppCard1 = new Uint8Array(numOpps);
  const usedInTrial = new Uint8Array(52);

  let equitySum = 0;
  let wins = 0;
  let ties = 0;
  let validTrials = 0;

  const cardsNeededForBoard = 5 - boardLen;

  for (let t = 0; t < trials; t++) {
    usedInTrial.set(baseDead);
    let ok = true;

    // 1. Sample non-colliding hole cards for each opponent
    for (let o = 0; o < numOpps; o++) {
      const pool = pools[o];
      let picked = false;

      if (pool.length > 0 && pool.totalWeight > 0) {
        for (let attempt = 0; attempt < 12; attempt++) {
          const idx = samplePoolIndex(pool);
          const c1 = pool.c1[idx];
          const c2 = pool.c2[idx];
          if (!usedInTrial[c1] && !usedInTrial[c2]) {
            usedInTrial[c1] = 1;
            usedInTrial[c2] = 1;
            oppCard0[o] = DECK_ENCODED[c1];
            oppCard1[o] = DECK_ENCODED[c2];
            picked = true;
            break;
          }
        }
      }

      // Graceful fallback to uniform live cards if opponent's narrow range collided
      if (!picked) {
        let u1 = -1;
        let u2 = -1;
        for (let attempt = 0; attempt < 30; attempt++) {
          const candidate = liveDeck[Math.floor(Math.random() * liveLen)];
          if (!usedInTrial[candidate]) {
            if (u1 === -1) {
              u1 = candidate;
              usedInTrial[u1] = 1;
            } else {
              u2 = candidate;
              usedInTrial[u2] = 1;
              picked = true;
              break;
            }
          }
        }
        if (picked) {
          oppCard0[o] = DECK_ENCODED[u1];
          oppCard1[o] = DECK_ENCODED[u2];
        } else {
          ok = false;
          break;
        }
      }
    }

    if (!ok) continue;

    // 2. Deal remaining board cards (0, 1, or 2 cards)
    let b3 = boardLen > 3 ? boardEnc[3] : 0;
    let b4 = boardLen > 4 ? boardEnc[4] : 0;

    if (cardsNeededForBoard === 2) {
      let idx3 = -1;
      let idx4 = -1;
      while (idx3 === -1) {
        const c = liveDeck[Math.floor(Math.random() * liveLen)];
        if (!usedInTrial[c]) {
          idx3 = c;
          usedInTrial[c] = 1;
        }
      }
      while (idx4 === -1) {
        const c = liveDeck[Math.floor(Math.random() * liveLen)];
        if (!usedInTrial[c]) {
          idx4 = c;
          usedInTrial[c] = 1;
        }
      }
      b3 = DECK_ENCODED[idx3];
      b4 = DECK_ENCODED[idx4];
    } else if (cardsNeededForBoard === 1) {
      let idx4 = -1;
      while (idx4 === -1) {
        const c = liveDeck[Math.floor(Math.random() * liveLen)];
        if (!usedInTrial[c]) {
          idx4 = c;
          usedInTrial[c] = 1;
        }
      }
      b4 = DECK_ENCODED[idx4];
    }

    const b0 = boardEnc[0];
    const b1 = boardEnc[1];
    const b2 = boardEnc[2];

    // 3. Evaluate Hero vs all opponents
    const heroScore = evaluate7CardFastEncoded(heroEnc0, heroEnc1, b0, b1, b2, b3, b4);

    let beaten = false;
    let tieCount = 0;

    for (let o = 0; o < numOpps; o++) {
      const oppScore = evaluate7CardFastEncoded(oppCard0[o], oppCard1[o], b0, b1, b2, b3, b4);
      if (oppScore > heroScore) {
        beaten = true;
        break;
      } else if (oppScore === heroScore) {
        tieCount++;
      }
    }

    validTrials++;
    if (!beaten) {
      if (tieCount === 0) {
        wins++;
        equitySum += 1;
      } else {
        ties++;
        equitySum += 1 / (tieCount + 1);
      }
    }
  }

  const t1 = typeof performance !== 'undefined' ? performance.now() : Date.now();
  if (validTrials === 0) {
    return { equity: 0, winPct: 0, tiePct: 0, trialsRun: 0, elapsedMs: t1 - t0 };
  }

  return {
    equity: (equitySum / validTrials) * 100,
    winPct: (wins / validTrials) * 100,
    tiePct: (ties / validTrials) * 100,
    trialsRun: validTrials,
    elapsedMs: Math.round((t1 - t0) * 10) / 10,
  };
}

/**
 * Computes exact Limit Hold'em pot odds, required equity, EV edge, and clean/dirty outs breakdown.
 */
export function calculatePotOddsAndOuts(
  heroCards: Card[],
  communityCards: Card[],
  pot: number,
  toCall: number,
  street: 'flop' | 'turn' | 'river',
  estEquity: number
): PotOddsAndOutsReport {
  const analysis = analyzePostFlopHand(heroCards, communityCards);
  const betUnit = street === 'flop' ? 4 : 8;
  const potUnitLabel: 'SB' | 'BB' = street === 'flop' ? 'SB' : 'BB';
  const potInBets = pot / betUnit;

  const potOddsRatio = toCall > 0 ? pot / toCall : Infinity;
  const requiredEquity = toCall > 0 ? (toCall / (pot + toCall)) * 100 : 0;
  const evEdge = estEquity - requiredEquity;

  let callVerdict: PotOddsAndOutsReport['callVerdict'];
  if (toCall === 0) {
    callVerdict = 'Free Check';
  } else if (evEdge >= 3.0) {
    callVerdict = '+EV Call';
  } else if (evEdge >= -3.0) {
    callVerdict = 'Marginal';
  } else {
    callVerdict = '-EV Call';
  }

  const { cleanOuts, dirtyOuts, totalOuts } = analysis.draws;
  const effectiveOuts = cleanOuts + dirtyOuts * 0.5;

  let nextCardHitPct = 0;
  let byRiverHitPct = 0;

  if (street === 'flop' && effectiveOuts > 0) {
    const unseen = 47;
    nextCardHitPct = Math.min(100, (effectiveOuts / unseen) * 100);
    const missTurn = Math.max(0, (unseen - effectiveOuts) / unseen);
    const missRiver = Math.max(0, (unseen - 1 - effectiveOuts) / (unseen - 1));
    byRiverHitPct = Math.min(100, (1 - missTurn * missRiver) * 100);
  } else if (street === 'turn' && effectiveOuts > 0) {
    const unseen = 46;
    nextCardHitPct = Math.min(100, (effectiveOuts / unseen) * 100);
    byRiverHitPct = nextCardHitPct;
  }

  return {
    pot,
    toCall,
    potInBets,
    potUnitLabel,
    potOddsRatio,
    requiredEquity,
    evEdge,
    callVerdict,
    cleanOuts,
    dirtyOuts,
    totalOuts,
    effectiveOuts,
    nextCardHitPct,
    byRiverHitPct,
    analysis,
  };
}
