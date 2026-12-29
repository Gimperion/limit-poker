/**
 * Range-reading, EV-driven postflop decision engine for the bots.
 *
 * For every decision a bot:
 *   1. Starts from the preflop range it *believes* each live opponent holds.
 *   2. Narrows that range with every postflop action the opponent has taken,
 *      re-ranking all holdings on each new board (so scare cards matter).
 *   3. Simulates check/bet or fold/call/raise against those ranges, including who
 *      folds, who calls, and what the remaining streets are likely to cost or earn.
 *   4. Distorts the resulting EVs with its personality (stickiness, aggression,
 *      bluffing, misreads) and picks an action.
 *
 * Bots only ever use public information plus their own two cards.
 */
import type { Card } from './deck';
import { HandRankType, encodeCard, evaluate7CardFastEncoded } from './evaluator';
import type { ActionEvent, BettingStreet, Player } from './gameEngine';
import { analyzePostFlopHand } from './handAnalysis';
import { CANONICAL_HANDS } from './preflopModel';
import type { AIProfile } from './ai';

export type PostflopStreet = Exclude<BettingStreet, 'preflop'>;

/** How a bot perceives one opponent. Both traits run -1..1, with 0 = unknown/average. */
export interface OpponentRead {
  seatIndex: number;
  /** 169 preflop likelihoods, indexed like CANONICAL_HANDS. */
  preflopRange: Float64Array;
  aggression: number;
  looseness: number;
}

export interface PostflopSpot {
  profile: AIProfile;
  holeCards: Card[];
  communityCards: Card[];
  street: PostflopStreet;
  seatIndex: number;
  btnIndex: number;
  toCall: number;
  currentBet: number;
  raisesCount: number;
  potSize: number;
  betSize: number;
  players: Player[];
  actionLog: ActionEvent[];
  preflopAggressorId: number | null;
  /** 0 = plays own cards only, 1+ = fully trusts its reads. */
  awareness: number;
  /** 0..1 temporary tilt intensity (linearly decays over a full round). */
  tiltLevel?: number;
  opponents: OpponentRead[];
}

export interface PostflopEvaluation {
  /** EVs in big bets, relative to folding now. `passive` is check or call. */
  evPassive: number;
  evAggressive: number;
  /** Share of the pot won at showdown against everyone still in. */
  equity: number;
  /** Share of the pot won when the bet/raise gets called. */
  equityWhenCalled: number;
  /** Probability that a bet/raise wins the pot immediately. */
  foldEquity: number;
  /** Percentile (0..1) of the current made hand among all holdings on this board. */
  handPercentile: number;
  drawKind: DrawKind;
}

type DrawKind = 0 | 1 | 2; // none, gutshot, flush draw / open-ender

const BIG_BET = 8;
const MAX_RAISES = 4;
/** Big bets docked from calling a multi-way river bet with middle pair or worse. */
const MULTIWAY_RIVER_PENALTY = 0.25;
const TRIALS = 360;
const BUCKETS = 101;
/** Suit nibble 4 is out of range, so the evaluator treats this as "no card". */
const NO_CARD = 4 << 4;

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function sigmoid(x: number): number {
  return 1 / (1 + Math.exp(-x));
}

function gaussian(): number {
  return Math.sqrt(-2 * Math.log(1 - Math.random())) * Math.cos(2 * Math.PI * Math.random());
}

// ===========================================================================
// Static combo tables
// ===========================================================================

const COMBOS = 1326;
const CARD_ENC = new Uint8Array(52);
for (let i = 0; i < 52; i++) CARD_ENC[i] = (Math.floor(i / 13) << 4) | ((i % 13) + 2);

const COMBO_A = new Uint8Array(COMBOS);
const COMBO_B = new Uint8Array(COMBOS);
const COMBO_HAND = new Uint8Array(COMBOS);
{
  const handIndex = new Map(CANONICAL_HANDS.map(h => [`${h.highRank}-${h.lowRank}-${h.suited}`, h.index]));
  let n = 0;
  for (let a = 0; a < 52; a++) {
    for (let b = a + 1; b < 52; b++) {
      const ra = (a % 13) + 2;
      const rb = (b % 13) + 2;
      const suited = Math.floor(a / 13) === Math.floor(b / 13);
      COMBO_A[n] = a;
      COMBO_B[n] = b;
      COMBO_HAND[n] = handIndex.get(`${Math.max(ra, rb)}-${Math.min(ra, rb)}-${suited}`)!;
      n++;
    }
  }
}

function cardIndex(card: Card): number {
  const enc = encodeCard(card);
  return (enc >> 4) * 13 + (enc & 0xf) - 2;
}

/** Highest straight in a rank bitmask (bits 2..14), or 0. */
function straightHigh(mask: number): number {
  const m = mask & (1 << 14) ? mask | 2 : mask;
  const run = m & (m >> 1) & (m >> 2) & (m >> 3) & (m >> 4);
  return run === 0 ? 0 : 35 - Math.clz32(run);
}

// ===========================================================================
// Board table: how every possible holding ranks on this board
// ===========================================================================

interface BoardTable {
  percentile: Float32Array; // made-hand percentile, 0..1
  bucket: Uint8Array;       // 0..100 percentile including draw potential
  draw: Uint8Array;         // DrawKind
  live: Uint8Array;         // 0 when the combo collides with the board
}

const boardCache = new Map<string, BoardTable>();

function getBoardTable(board: number[]): BoardTable {
  const key = board.join(',');
  const cached = boardCache.get(key);
  if (cached) return cached;

  const enc = board.map(i => CARD_ENC[i]);
  const isRiver = board.length === 5;
  const isFlop = board.length === 3;
  const suitCount = [0, 0, 0, 0];
  let boardMask = 0;
  for (const c of enc) {
    suitCount[c >> 4]++;
    boardMask |= 1 << (c & 0xf);
  }

  const percentile = new Float32Array(COMBOS);
  const bucket = new Uint8Array(COMBOS);
  const draw = new Uint8Array(COMBOS);
  const live = new Uint8Array(COMBOS);
  const scores = new Int32Array(COMBOS);
  const order: number[] = [];

  for (let i = 0; i < COMBOS; i++) {
    if (board.includes(COMBO_A[i]) || board.includes(COMBO_B[i])) continue;
    live[i] = 1;
    scores[i] = evaluate7CardFastEncoded(
      CARD_ENC[COMBO_A[i]], CARD_ENC[COMBO_B[i]],
      enc[0], enc[1], enc[2], enc[3] ?? NO_CARD, enc[4] ?? NO_CARD
    );
    order.push(i);
  }
  order.sort((x, y) => scores[x] - scores[y]);

  for (let start = 0; start < order.length;) {
    let end = start;
    while (end < order.length && scores[order[end]] === scores[order[start]]) end++;
    const pct = (start + end) / 2 / order.length;
    for (let k = start; k < end; k++) percentile[order[k]] = pct;
    start = end;
  }

  for (const i of order) {
    let potential = 0;
    if (!isRiver) {
      const a = CARD_ENC[COMBO_A[i]];
      const b = CARD_ENC[COMBO_B[i]];
      const madeType = scores[i] >> 20;

      if (madeType < 6) {
        const sa = a >> 4;
        const sb = b >> 4;
        const flushA = suitCount[sa] + (sa === sb ? 2 : 1) === 4;
        const flushB = suitCount[sb] + (sa === sb ? 2 : 1) === 4;
        if (flushA || flushB) {
          const high = Math.max(flushA ? a & 0xf : 0, flushB ? b & 0xf : 0);
          const oneCard = sa !== sb;
          draw[i] = 2;
          potential = (isFlop ? 0.36 : 0.2) * (oneCard && high < 11 ? 0.6 : 1);
        }
      }
      if (madeType < 5) {
        const mask = boardMask | (1 << (a & 0xf)) | (1 << (b & 0xf));
        let outs = 0;
        for (let r = 2; r <= 14; r++) {
          const high = straightHigh(mask | (1 << r));
          if (high > 0 && high > straightHigh(boardMask | (1 << r))) outs++;
        }
        if (outs >= 2) {
          potential = Math.max(potential, isFlop ? 0.31 : 0.17) + (draw[i] === 2 ? 0.1 : 0);
          draw[i] = 2;
        } else if (outs === 1) {
          potential += isFlop ? 0.15 : 0.08;
          if (draw[i] === 0) draw[i] = 1;
        }
      }
    }
    bucket[i] = Math.round((percentile[i] + (1 - percentile[i]) * potential) * (BUCKETS - 1));
  }

  const table: BoardTable = { percentile, bucket, draw, live };
  if (boardCache.size >= 48) boardCache.clear();
  boardCache.set(key, table);
  return table;
}

// ===========================================================================
// Generic opponent action model
// ===========================================================================

interface ActionContext {
  street: PostflopStreet;
  facingToCall: number;
  potBefore: number;
  raisesBefore: number;
  activePlayers: number;
  isPreflopAggressor: boolean;
  aggression: number;
  looseness: number;
}

/** Probability tables indexed by [drawKind * BUCKETS + strength bucket]. */
interface ActionTable {
  aggressive: Float64Array;
  stay: Float64Array; // call-or-raise when facing a bet; always 1 when checked to
}

/**
 * How a typical low-stakes player acts with each strength of holding.
 * Used both to interpret past actions and to predict responses to our bets.
 */
function buildActionTable(ctx: ActionContext): ActionTable {
  const aggressive = new Float64Array(BUCKETS * 3);
  const stay = new Float64Array(BUCKETS * 3).fill(1);
  const { street, aggression, looseness } = ctx;
  const crowd = Math.max(0, ctx.activePlayers - 2);

  if (ctx.facingToCall <= 0) {
    const lead = ctx.isPreflopAggressor;
    const fit = street === 'flop'
      ? (lead ? { at: 0.52, spread: 0.12, air: 0.34 } : { at: 0.83, spread: 0.1, air: 0.05 })
      : street === 'turn'
        ? (lead ? { at: 0.68, spread: 0.13, air: 0.24 } : { at: 0.81, spread: 0.08, air: 0.08 })
        : (lead ? { at: 0.74, spread: 0.08, air: 0.24 } : { at: 0.82, spread: 0.07, air: 0.11 });
    const threshold = fit.at + Math.min(3, crowd) * 0.02 - aggression * 0.14;
    const air = clamp((fit.air * (1 + aggression * 0.8)) / (1 + crowd * 0.5), 0.01, 0.5);
    for (let d = 0; d < 3; d++) {
      const semiBluff = d === 2 ? (lead ? 0.65 : 0.28) + aggression * 0.15 : 0;
      for (let b = 0; b < BUCKETS; b++) {
        const value = sigmoid((b / 100 - threshold) / fit.spread);
        aggressive[d * BUCKETS + b] = clamp(Math.max(value * 0.92, air, semiBluff), 0.005, 0.95);
      }
    }
    return { aggressive, stay };
  }

  const odds = ctx.potBefore / ctx.facingToCall;
  const reRaises = Math.max(0, ctx.raisesBefore - 1);
  let callAt = street === 'flop' ? 0.5 : street === 'turn' ? 0.57 : 0.53;
  callAt += Math.min(3, crowd) * 0.02 + reRaises * 0.1;
  callAt -= clamp(Math.log2(Math.max(1, odds) / 6) * 0.07, -0.12, 0.14) + looseness * 0.16;
  let raiseAt = street === 'flop' ? 0.9 : street === 'turn' ? 0.925 : 0.95;
  raiseAt += Math.min(2, reRaises) * 0.015 - aggression * 0.05;

  const raiseSpread = street === 'flop' ? 0.05 : 0.04;

  for (let d = 0; d < 3; d++) {
    const drawCall = d === 2 ? (odds >= 4 ? 0.93 : 0.75) : d === 1 ? (odds >= 8 ? 0.6 : 0.2) : 0;
    const semiBluff = d === 2 ? 0.08 + Math.max(0, aggression) * 0.12 : 0;
    for (let b = 0; b < BUCKETS; b++) {
      const s = b / 100;
      const raise = clamp(Math.max(sigmoid((s - raiseAt) / raiseSpread) * 0.85, semiBluff), 0.004, 0.9);
      aggressive[d * BUCKETS + b] = raise;
      stay[d * BUCKETS + b] = clamp(Math.max(sigmoid((s - callAt) / 0.13), drawCall, raise), 0.02, 0.995);
    }
  }
  return { aggressive, stay };
}

// ===========================================================================
// Range tracking
// ===========================================================================

interface TrackedRange {
  weights: Float64Array;
  cumulative: Float64Array;
  total: number;
}

function trackRange(
  read: OpponentRead,
  spot: PostflopSpot,
  boardIdx: number[],
  dead: Uint8Array
): TrackedRange {
  const weights = new Float64Array(COMBOS);
  for (let i = 0; i < COMBOS; i++) {
    if (!dead[COMBO_A[i]] && !dead[COMBO_B[i]]) weights[i] = read.preflopRange[COMBO_HAND[i]];
  }

  // Unaware players barely update on betting; sharper ones mostly believe it, but nobody reads perfectly.
  const trust = clamp(0.2 + spot.awareness * 0.7, 0.1, 1);

  for (const ev of spot.actionLog) {
    if (ev.seatIndex !== read.seatIndex || ev.street === 'preflop') continue;
    const boardLen = ev.street === 'flop' ? 3 : ev.street === 'turn' ? 4 : 5;
    const table = getBoardTable(boardIdx.slice(0, boardLen));
    const probs = buildActionTable({
      street: ev.street,
      facingToCall: ev.facingToCall,
      potBefore: ev.potBefore,
      raisesBefore: ev.raisesCountBefore,
      activePlayers: ev.activePlayersBefore,
      isPreflopAggressor: spot.preflopAggressorId === read.seatIndex,
      aggression: read.aggression,
      looseness: read.looseness,
    });
    const wasAggressive = ev.action === 'bet' || ev.action === 'raise';
    // Everybody knows a raise means business, even players who ignore everything else.
    const weight = ev.action === 'raise' ? Math.max(trust, 0.75) : trust;
    const likelihood = new Float64Array(BUCKETS * 3);
    for (let k = 0; k < likelihood.length; k++) {
      const p = wasAggressive ? probs.aggressive[k] : probs.stay[k] - probs.aggressive[k];
      likelihood[k] = Math.pow(Math.max(0.004, p), weight);
    }
    for (let i = 0; i < COMBOS; i++) {
      if (weights[i] > 0) weights[i] *= likelihood[table.draw[i] * BUCKETS + table.bucket[i]];
    }
  }

  const cumulative = new Float64Array(COMBOS);
  let total = 0;
  for (let i = 0; i < COMBOS; i++) {
    total += weights[i];
    cumulative[i] = total;
  }
  return { weights, cumulative, total };
}

function sampleCombo(range: TrackedRange): number {
  const target = Math.random() * range.total;
  let lo = 0;
  let hi = COMBOS - 1;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (range.cumulative[mid] <= target) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

// ===========================================================================
// EV simulation
// ===========================================================================

function seatOrder(seat: number, btnIndex: number): number {
  return (seat - btnIndex + 7) % 8; // SB acts first (0) ... BTN acts last (7)
}

function isLastToAct(spot: PostflopSpot): boolean {
  const mine = seatOrder(spot.seatIndex, spot.btnIndex);
  return spot.opponents.every(o => seatOrder(o.seatIndex, spot.btnIndex) < mine);
}

/** Seat of whoever last bet or raised on `street`, or null if it was checked through. */
function lastAggressor(spot: PostflopSpot, street: PostflopStreet): number | null {
  for (let i = spot.actionLog.length - 1; i >= 0; i--) {
    const ev = spot.actionLog[i];
    if (ev.street === street && (ev.action === 'bet' || ev.action === 'raise')) return ev.seatIndex;
  }
  return null;
}

/** True when another player who can still bet has not acted on this street. */
function isYetToAct(spot: PostflopSpot, seat: number | null): boolean {
  if (seat === null || seat === spot.seatIndex) return false;
  const player = spot.players[seat];
  return player.isActive && !player.isAllIn && !player.hasActed;
}

/** What later streets tend to add when we win, cost when we lose, and how much equity we realize. */
function futureOutlook(bucket: number, draw: DrawKind, street: PostflopStreet, inPosition: boolean) {
  if (street === 'river') return { gain: 0, pay: 0, realize: 1 };
  const position = inPosition ? 0.06 : -0.06;
  if (bucket >= 86) return { gain: 0.55 + position, pay: 0.5, realize: 1 };
  if (draw === 2) return { gain: 0.5 + position, pay: street === 'flop' ? 0.32 : 0.08, realize: 0.97 };
  // Gutshots and marginal hands peel cheaply, then mostly fold when they miss.
  if (draw === 1) return { gain: 0.5 + position, pay: street === 'flop' ? 0.1 : 0.04, realize: 0.86 + position };
  const strength = clamp((bucket - 30) / 55, 0, 1);
  return {
    gain: 0.25 + 0.2 * strength + position,
    pay: 0.08 + 0.22 * strength,
    realize: (street === 'flop' ? 0.76 : 0.82) + 0.16 * strength + position * (1 - strength / 2),
  };
}

export function evaluatePostflopSpot(spot: PostflopSpot, trials = TRIALS): PostflopEvaluation {
  const boardIdx = spot.communityCards.map(cardIndex);
  const h0 = cardIndex(spot.holeCards[0]);
  const h1 = cardIndex(spot.holeCards[1]);
  const dead = new Uint8Array(52);
  dead[h0] = 1;
  dead[h1] = 1;
  for (const c of boardIdx) dead[c] = 1;

  const table = getBoardTable(boardIdx);
  let mine = 0;
  while (COMBO_A[mine] !== Math.min(h0, h1) || COMBO_B[mine] !== Math.max(h0, h1)) mine++;
  const myDraw = table.draw[mine] as DrawKind;
  const outlook = futureOutlook(table.bucket[mine], myDraw, spot.street, isLastToAct(spot));

  const { potSize: pot, toCall, betSize, currentBet } = spot;
  const activePlayers = spot.opponents.length + 1;
  const canRaise = spot.raisesCount < MAX_RAISES;

  const villains = spot.opponents.map(read => {
    const player = spot.players[read.seatIndex];
    const owes = Math.max(0, currentBet - player.currentStreetBet);
    const base = {
      street: spot.street,
      activePlayers,
      isPreflopAggressor: spot.preflopAggressorId === read.seatIndex,
      aggression: read.aggression,
      looseness: read.looseness,
    };
    return {
      range: trackRange(read, spot, boardIdx, dead),
      owes: player.isAllIn ? 0 : owes,
      allIn: player.isAllIn,
      toCurrentBet: buildActionTable({
        ...base, facingToCall: owes, potBefore: pot + toCall, raisesBefore: spot.raisesCount,
      }),
      toOurRaise: buildActionTable({
        ...base,
        facingToCall: owes + betSize,
        potBefore: pot + toCall + betSize,
        raisesBefore: spot.raisesCount + 1,
      }),
    };
  });

  const deck: number[] = [];
  for (let i = 0; i < 52; i++) if (!dead[i]) deck.push(i);
  const enc = boardIdx.map(i => CARD_ENC[i]);
  const missing = 5 - enc.length;
  const futureBets = spot.street === 'flop' ? 2 * BIG_BET : spot.street === 'turn' ? BIG_BET : 0;

  const n = villains.length;
  const held = new Int32Array(n);
  const score = new Int32Array(n);
  const used = new Uint8Array(52);
  let passiveSum = 0;
  let aggressiveSum = 0;
  let equitySum = 0;
  let calledCount = 0;
  let calledEquity = 0;
  let foldsAll = 0;
  let ran = 0;

  const settle = (inHand: number, best: number, ties: number, myScore: number, finalPot: number, cost: number) => {
    const share = inHand === 0 || myScore > best ? 1 : myScore === best ? 1 / (ties + 1) : 0;
    const later = inHand === 0
      ? 0
      : share > 0
        ? futureBets * outlook.gain * Math.min(1.6, inHand) * share
        : -futureBets * outlook.pay;
    return { share, ev: finalPot * share * (inHand === 0 ? 1 : outlook.realize) + later - cost };
  };

  for (let t = 0; t < trials; t++) {
    used.set(dead);
    let ok = true;
    for (let v = 0; v < n && ok; v++) {
      const range = villains[v].range;
      ok = false;
      for (let attempt = 0; attempt < 10 && range.total > 0; attempt++) {
        const c = sampleCombo(range);
        if (used[COMBO_A[c]] || used[COMBO_B[c]]) continue;
        used[COMBO_A[c]] = 1;
        used[COMBO_B[c]] = 1;
        held[v] = c;
        ok = true;
        break;
      }
    }
    if (!ok) continue;

    for (let k = 0; k < missing; k++) {
      let c: number;
      do c = deck[Math.floor(Math.random() * deck.length)]; while (used[c]);
      used[c] = 1;
      enc[3 + (2 - missing) + k] = CARD_ENC[c];
    }

    const myScore = evaluate7CardFastEncoded(CARD_ENC[h0], CARD_ENC[h1], enc[0], enc[1], enc[2], enc[3], enc[4]);
    for (let v = 0; v < n; v++) {
      score[v] = evaluate7CardFastEncoded(
        CARD_ENC[COMBO_A[held[v]]], CARD_ENC[COMBO_B[held[v]]], enc[0], enc[1], enc[2], enc[3], enc[4]
      );
    }

    // Line 1: check, or call the current bet.
    let inHand = 0;
    let best = -1;
    let ties = 0;
    let line = pot + toCall;
    let allBest = -1;
    for (let v = 0; v < n; v++) {
      const vil = villains[v];
      const k = table.draw[held[v]] * BUCKETS + table.bucket[held[v]];
      if (score[v] > allBest) allBest = score[v];
      if (vil.owes > 0 && Math.random() >= vil.toCurrentBet.stay[k]) continue;
      inHand++;
      line += vil.owes;
      if (score[v] > best) { best = score[v]; ties = 1; } else if (score[v] === best) ties++;
    }
    const passive = settle(inHand, best, ties, myScore, line, toCall);
    passiveSum += passive.ev;
    equitySum += myScore > allBest ? 1 : myScore === allBest ? 0.5 : 0;

    // Line 2: bet, or raise.
    if (canRaise) {
      inHand = 0;
      best = -1;
      ties = 0;
      let cost = toCall + betSize;
      line = pot + cost;
      let reRaised = false;
      for (let v = 0; v < n; v++) {
        const vil = villains[v];
        const k = table.draw[held[v]] * BUCKETS + table.bucket[held[v]];
        if (!vil.allIn) {
          const roll = Math.random();
          if (roll >= vil.toOurRaise.stay[k]) continue;
          if (roll < vil.toOurRaise.aggressive[k]) reRaised = true;
          line += vil.owes + betSize;
        }
        inHand++;
        if (score[v] > best) { best = score[v]; ties = 1; } else if (score[v] === best) ties++;
      }
      if (reRaised && spot.raisesCount + 1 < MAX_RAISES) {
        cost += betSize;
        line += betSize * (1 + inHand);
      }
      const aggressive = settle(inHand, best, ties, myScore, line, cost);
      aggressiveSum += aggressive.ev;
      if (inHand === 0) foldsAll++;
      else {
        calledCount++;
        calledEquity += aggressive.share;
      }
    }
    ran++;
  }

  const scale = Math.max(1, ran) * BIG_BET;
  return {
    evPassive: passiveSum / scale,
    evAggressive: canRaise && ran > 0 ? aggressiveSum / scale : -Infinity,
    equity: equitySum / Math.max(1, ran),
    equityWhenCalled: calledCount > 0 ? calledEquity / calledCount : 1,
    foldEquity: foldsAll / Math.max(1, ran),
    handPercentile: table.percentile[mine],
    drawKind: myDraw,
  };
}

// ===========================================================================
// Personality
// ===========================================================================

interface Temperament {
  /** Big bets of imaginary value added to calling: positive = sticky, negative = scared. */
  callBias: number;
  /** How often a profitable-looking pure bluff is actually fired heads-up. */
  bluffFrequency: number;
  /** Reluctance (in big bets) to lead into the preflop raiser. */
  checkToRaiser: number;
  slowplay: number;
}

const TEMPERAMENTS: Record<AIProfile['style'], Temperament> = {
  TAG: { callBias: 0.05, bluffFrequency: 0.36, checkToRaiser: 0.8, slowplay: 0.25 },
  LAG: { callBias: 0.15, bluffFrequency: 0.55, checkToRaiser: 0.15, slowplay: 0.1 },
  STANDARD: { callBias: 0.3, bluffFrequency: 0.15, checkToRaiser: 0.7, slowplay: 0.25 },
  NIT: { callBias: -0.1, bluffFrequency: 0.07, checkToRaiser: 0.8, slowplay: 0.15 },
  LP: { callBias: 0.5, bluffFrequency: 0.04, checkToRaiser: 0.4, slowplay: 0.3 },
  TP: { callBias: -0.10, bluffFrequency: 0.03, checkToRaiser: 0.9, slowplay: 0.3 },
};

/** Middle pair or worse, counting only what the hole cards add to the board. */
function isWeakShowdownHand(holeCards: Card[], communityCards: Card[]): boolean {
  const { handEval, madeCategory, madeLabel } = analyzePostFlopHand(holeCards, communityCards);
  if (handEval.type > HandRankType.ThreeOfAKind) return false;
  switch (madeCategory) {
    case 'second-pair':
    case 'bottom-pair':
    case 'underpair':
    case 'board-pair-only':
    case 'high-card':
      return true;
    case 'two-pair-board-paired':
      // One pair of our own below the top board card.
      return madeLabel === 'Two Pair (Paired Board)' || madeLabel === 'Low Two Pair (Paired Board)';
    default:
      return false;
  }
}

export function decidePostflop(spot: PostflopSpot): 'fold' | 'call' | 'raise' {
  const ev = evaluatePostflopSpot(spot);
  const { profile, toCall, street, opponents } = spot;
  const tilt = clamp(spot.tiltLevel ?? 0, 0, 1);
  const baseMood = TEMPERAMENTS[profile.style];
  const mood: Temperament = tilt > 0
    ? {
        callBias: baseMood.callBias + tilt * 0.30,
        bluffFrequency: clamp(baseMood.bluffFrequency + tilt * 0.35, 0, 0.85),
        checkToRaiser: baseMood.checkToRaiser * (1 - tilt * 0.65),
        slowplay: baseMood.slowplay * (1 - tilt * 0.70),
      }
    : baseMood;
  const effectiveAggression = clamp(profile.postFlopAggression + tilt * 0.30, 0, 0.98);
  const effectiveRandomness = profile.randomnessFactor + tilt * 0.35;
  const effectiveAwareness = spot.awareness * (1 - tilt * 0.45);
  const streetScale = street === 'flop' ? 0.55 : 1;
  const isAggressor = spot.preflopAggressorId === spot.seatIndex;
  const raiserStillToAct = isYetToAct(spot, spot.preflopAggressorId);

  let passive = ev.evPassive;
  // Passive players shy away from close bets, but even they notice when they are way ahead.
  let nerve = (effectiveAggression - 0.7) * 1.1 * streetScale;
  if (nerve < 0) nerve *= clamp((0.95 - ev.equityWhenCalled) / 0.45, 0.25, 1);
  let aggressive = ev.evAggressive + nerve;
  // Sticky players still need something to look you up with on the river.
  const hopeless = street === 'river' && ev.handPercentile < 0.4;
  // Live players rarely overcall a multi-way river bet with a thin hand, however good the price:
  // someone usually has it. Stickier styles keep a little of their curiosity.
  const thinMultiwayCall = street === 'river' && toCall > 0 && opponents.length >= 2 &&
    ev.handPercentile < 0.9 && isWeakShowdownHand(spot.holeCards, spot.communityCards);
  if (thinMultiwayCall) {
    passive += Math.min(0, mood.callBias) + Math.max(0, mood.callBias) * 0.25 - MULTIWAY_RIVER_PENALTY;
  } else if (toCall > 0 && !(hopeless && mood.callBias > 0)) {
    passive += mood.callBias * streetScale;
  }

  if (toCall === 0 && street === 'flop') {
    if (isAggressor) aggressive += opponents.length <= 2 ? 0.2 : 0.08;
    else if (raiserStillToAct) aggressive -= mood.checkToRaiser;
  }
  // Raising opens us up to a re-raise and folds out worse hands, so close raises are just calls,
  // and a raising war is only for hands near the top of the deck.
  const isCheckRaiseSpot =
    toCall > 0 && spot.players[spot.seatIndex].streetActions[street].includes('check');
  if (toCall > 0) {
    aggressive -= 0.25 * streetScale;
    if (isCheckRaiseSpot) {
      // Live low-stakes players usually check-call after checking unless they have a clear edge.
      const crReluctance = 0.12 + (1 - effectiveAggression) * 0.18;
      aggressive -= crReluctance * streetScale;
    }
    if (ev.handPercentile < 0.97) aggressive -= 0.5 * (spot.raisesCount - 1);
  }

  // Bluffs are rationed: fold equity makes many look profitable, but a player who
  // fires all of them gets called down. Draws are bet far more freely than air.
  const isBluff = ev.equityWhenCalled < 1 / (opponents.length + 1.6) && ev.handPercentile < 0.8;
  if (isBluff) {
    let frequency = ev.drawKind === 2
      ? 0.25 + effectiveAggression * 0.65
      : mood.bluffFrequency / Math.pow(2, opponents.length - 1);
    if (toCall > 0) {
      frequency *= ev.drawKind === 2
        ? (isCheckRaiseSpot ? 0.35 : 0.5)
        : (isCheckRaiseSpot ? 0.14 : 0.2);
    } else if (isAggressor && street === 'flop') {
      frequency *= 2;
    }
    if (Math.random() >= frequency) aggressive = -Infinity;
  }

  // Whoever bet the flop will often bet again, so a draw or bluff does better checking to them than
  // leading into them on the turn. How much each style respects that varies.
  if (toCall === 0 && street === 'turn' && ev.handPercentile < 0.8 && (ev.drawKind === 2 || isBluff)) {
    if (isYetToAct(spot, lastAggressor(spot, 'flop'))) aggressive -= 0.15 + 0.3 * mood.checkToRaiser;
  }

  // Occasionally wait for the big-bet street with a monster on the flop.
  if (street === 'flop' && ev.handPercentile > 0.985 && Math.random() < mood.slowplay) aggressive = -Infinity;

  // Imperfect judgment: weaker, wilder players misjudge spots by more. Nobody misreads a monster much.
  const clarity = ev.handPercentile > 0.97 ? 0.35 : 1;
  const misread = clarity * effectiveRandomness * 0.22 * (1.3 - 0.6 * Math.min(1, effectiveAwareness)) * streetScale;
  passive += gaussian() * misread;
  aggressive += gaussian() * misread;

  // Even a maniac knows a hand that cannot beat a bluff is not a call.
  if (street === 'river' && toCall > 0 && ev.handPercentile < 0.2) passive = -Infinity;

  const temperature = (0.07 + 0.06 * effectiveRandomness) * streetScale;
  const foldValue = toCall === 0 || (ev.handPercentile > 0.97 && ev.evPassive > 0) ? -Infinity : 0;
  const top = Math.max(foldValue, passive, aggressive);
  const wFold = Math.exp((foldValue - top) / temperature);
  const wPassive = Math.exp((passive - top) / temperature);
  const wAggressive = Math.exp((aggressive - top) / temperature);

  const roll = Math.random() * (wFold + wPassive + wAggressive);
  if (roll < wAggressive) return 'raise';
  if (roll < wAggressive + wPassive) return 'call';
  return 'fold';
}
