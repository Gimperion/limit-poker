/** Pure aggregation for the Analysis dashboard. No React, no I/O. */
import type { Card } from './deck';
import type { PositionName } from './gameEngine';

/** Fixed-limit big bet ($8 in $4/$8). "BB/100" means big bets per 100 hands. */
export const BIG_BET = 8;

/** Preflop action order, blinds last. */
export const POSITION_ORDER: PositionName[] = [
  'UTG',
  'UTG+1',
  'MP1',
  'MP2',
  'CO',
  'BTN',
  'SB',
  'BB',
];

export const MATRIX_RANKS = ['A', 'K', 'Q', 'J', 'T', '9', '8', '7', '6', '5', '4', '3', '2'];

export interface AnalysisHand {
  id: number;
  sessionId: string;
  handNumber: number;
  playedAt: string;
  position: PositionName;
  handKey: string;
  cards: Card[];
  board: Card[];
  net: number;
  rakePaid: number;
  isAuto: boolean;
  won: boolean;
  vpip: boolean;
  pfr: boolean;
  threeBetChance: boolean;
  threeBet: boolean;
  sawFlop: boolean;
  showdown: boolean;
  betsRaises: number;
  calls: number;
}

/** `null` means there was no opportunity, which is different from 0%. */
export interface LineStats {
  hands: number;
  net: number;
  avgNet: number;
  bbPer100: number;
  rakePaid: number;
  vpip: number;
  pfr: number;
  threeBet: number | null;
  sawFlop: number;
  wwsf: number | null;
  wtsd: number | null;
  wsd: number | null;
  af: number | null;
}

export interface StatsRow {
  key: string;
  label: string;
  stats: LineStats;
}

const pct = (part: number, whole: number): number | null =>
  whole > 0 ? (part / whole) * 100 : null;

const toCents = (n: number) => Math.round(n * 100) / 100;

export function computeStats(hands: AnalysisHand[]): LineStats {
  let net = 0;
  let rakePaid = 0;
  let vpip = 0;
  let pfr = 0;
  let threeBetChances = 0;
  let threeBets = 0;
  let sawFlop = 0;
  let wonWithFlop = 0;
  let showdownsAfterFlop = 0;
  let showdowns = 0;
  let showdownsWon = 0;
  let betsRaises = 0;
  let calls = 0;

  for (const h of hands) {
    net += h.net;
    rakePaid += h.rakePaid;
    if (h.vpip) vpip++;
    if (h.pfr) pfr++;
    if (h.threeBetChance) threeBetChances++;
    if (h.threeBet) threeBets++;
    if (h.sawFlop) {
      sawFlop++;
      if (h.won) wonWithFlop++;
      if (h.showdown) showdownsAfterFlop++;
    }
    if (h.showdown) {
      showdowns++;
      if (h.won) showdownsWon++;
    }
    betsRaises += h.betsRaises;
    calls += h.calls;
  }

  const n = hands.length;
  return {
    hands: n,
    net: toCents(net),
    avgNet: n > 0 ? toCents(net / n) : 0,
    bbPer100: n > 0 ? (net / BIG_BET / n) * 100 : 0,
    rakePaid: toCents(rakePaid),
    vpip: pct(vpip, n) ?? 0,
    pfr: pct(pfr, n) ?? 0,
    threeBet: pct(threeBets, threeBetChances),
    sawFlop: pct(sawFlop, n) ?? 0,
    wwsf: pct(wonWithFlop, sawFlop),
    wtsd: pct(showdownsAfterFlop, sawFlop),
    wsd: pct(showdownsWon, showdowns),
    af: calls > 0 ? betsRaises / calls : null,
  };
}

export function groupBy<K extends string>(
  hands: AnalysisHand[],
  keyOf: (h: AnalysisHand) => K
): Map<K, AnalysisHand[]> {
  const groups = new Map<K, AnalysisHand[]>();
  for (const h of hands) {
    const key = keyOf(h);
    const group = groups.get(key);
    if (group) group.push(h);
    else groups.set(key, [h]);
  }
  return groups;
}

export function positionRows(hands: AnalysisHand[]): StatsRow[] {
  const groups = groupBy(hands, h => h.position);
  return POSITION_ORDER.map(pos => ({
    key: pos,
    label: pos,
    stats: computeStats(groups.get(pos) ?? []),
  }));
}

export function handTypeRows(hands: AnalysisHand[]): StatsRow[] {
  return Array.from(groupBy(hands, h => h.handKey), ([key, group]) => ({
    key,
    label: key,
    stats: computeStats(group),
  }));
}

/** Grid cell → hand key: pairs on the diagonal, suited above it, offsuit below. */
export function matrixKey(row: number, col: number): string {
  if (row === col) return `${MATRIX_RANKS[row]}${MATRIX_RANKS[col]}`;
  const hi = MATRIX_RANKS[Math.min(row, col)];
  const lo = MATRIX_RANKS[Math.max(row, col)];
  return `${hi}${lo}${col > row ? 's' : 'o'}`;
}

export interface ProfitPoint {
  total: number;
  showdown: number;
  nonShowdown: number;
}

/** Running totals, starting from an all-zero point before the first hand. */
export function profitSeries(hands: AnalysisHand[]): ProfitPoint[] {
  let showdown = 0;
  let nonShowdown = 0;
  const points: ProfitPoint[] = [{ total: 0, showdown: 0, nonShowdown: 0 }];
  for (const h of hands) {
    if (h.showdown) showdown += h.net;
    else nonShowdown += h.net;
    points.push({
      total: toCents(showdown + nonShowdown),
      showdown: toCents(showdown),
      nonShowdown: toCents(nonShowdown),
    });
  }
  return points;
}

export function formatMoney(val: number): string {
  const rounded = toCents(val);
  const abs = Math.abs(rounded);
  const body = abs % 1 === 0 ? abs.toFixed(0) : abs.toFixed(2);
  if (rounded > 0) return `+$${body}`;
  if (rounded < 0) return `-$${body}`;
  return '$0';
}

export function signClass(val: number): 'plus' | 'minus' | '' {
  return val > 0 ? 'plus' : val < 0 ? 'minus' : '';
}
