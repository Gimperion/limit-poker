import type { Card } from './deck';
import { cardToString } from './deck';
import type { ActionEvent, GameState, PositionName } from './gameEngine';
import { getSeatPosition } from './gameEngine';
import type { AnalysisHand } from './analysis';
import type { DecisionFlag, LeakCategory, ReviewedHand } from './handReview';
import { getHandReviewKey } from './llmReview';
import { getCanonicalHandKey } from './preflopModel';

export interface StoredPlayerSnapshot {
  seatIndex: number;
  name: string;
  position: PositionName;
  style: string;
  isHero: boolean;
  endingChips: number;
  totalHandBet: number;
  holeCards: Card[];
  isActive: boolean;
  isWinner: boolean;
  handName: string | null;
  streetBets: {
    preflop: number;
    flop: number;
    turn: number;
    river: number;
  };
  streetActions: {
    preflop: string[];
    flop: string[];
    turn: string[];
    river: string[];
  };
}

export interface PersistHandPayload {
  sessionId: string;
  handNumber: number;
  playedAt: string;
  reviewKey: string;
  heroPosition: PositionName;
  heroBucket: ReviewedHand['heroBucket'];
  heroCards: string;
  heroHandKey: string;
  finalBoard: string;
  finalStreet: 'preflop' | 'flop' | 'turn' | 'river' | 'showdown';
  finalPot: number;
  rake: number;
  heroInvested: number;
  heroNet: number;
  heroWon: boolean;
  heroVpip: boolean;
  heroPfr: boolean;
  heroSawFlop: boolean;
  reachedShowdown: boolean;
  heroHandName: string;
  isBigPot: boolean;
  isBookmarked: boolean;
  isAutoHero: boolean;
  decisionsEvaluated: number;
  leaksCount: number;
  hasMajorLeak: boolean;
  leakCategories: LeakCategory[];
  reviewedHand: ReviewedHand;
  players: StoredPlayerSnapshot[];
  actionLog: ActionEvent[];
  handLogLines: string[];
}

export type HandDbFilter =
  | 'all'
  | 'leaks'
  | 'big-pots'
  | 'bookmarked'
  | 'showdown'
  | 'won'
  | 'lost'
  | 'ai-reviewed'
  | 'manual';

export type HandDbSort =
  | 'newest'
  | 'oldest'
  | 'biggest-pot'
  | 'biggest-win'
  | 'biggest-loss';

export interface HandDbSummary {
  id: number;
  handUuid: string;
  sessionId: string;
  handNumber: number;
  playedAt: string;
  reviewKey: string;
  heroPosition: PositionName;
  heroBucket: ReviewedHand['heroBucket'];
  heroCards: string;
  heroCardsRaw: Card[];
  heroHandKey: string;
  finalBoard: string;
  finalBoardRaw: Card[];
  finalStreet: string;
  finalPot: number;
  rake: number;
  heroInvested: number;
  heroNet: number;
  heroWon: boolean;
  heroVpip: boolean;
  heroPfr: boolean;
  heroSawFlop: boolean;
  reachedShowdown: boolean;
  heroHandName: string;
  isBigPot: boolean;
  isBookmarked: boolean;
  isAutoHero: boolean;
  decisionsEvaluated: number;
  leaksCount: number;
  hasMajorLeak: boolean;
  leakCategories: LeakCategory[];
  hasNotes: boolean;
  notesPreview: string;
  tags: string[];
  hasAiReview: boolean;
  decisionSnapshotsCount: number;
}

export interface HandDbDetail extends HandDbSummary {
  notes: string;
  schemaVersion: number;
  reviewedHand: ReviewedHand;
  players: StoredPlayerSnapshot[];
  actionLog: ActionEvent[];
  handLogLines: string[];
}

export interface HandDbSessionSummary {
  id: string;
  startedAt: string;
  updatedAt: string;
  stakes: string;
  handCount: number;
  totalNet: number;
  leaksCount: number;
}

export interface HandDbFilteredStats {
  handsCount: number;
  totalNet: number;
  bbPer100: number;
  vpipPct: number;
  pfrPct: number;
  sawFlopPct: number;
  showdownPct: number;
  winPct: number;
  totalRake: number;
  totalLeaks: number;
  avgPot: number;
}

export interface HandDbListResponse {
  hands: HandDbSummary[];
  totalFiltered: number;
  totalAllHands: number;
  totalSessions: number;
  page: number;
  pageSize: number;
  totalPages: number;
  stats: HandDbFilteredStats;
  sessions: HandDbSessionSummary[];
}

export interface HandDbListParams {
  sessionId?: string;
  position?: string;
  filter?: HandDbFilter;
  search?: string;
  sortBy?: HandDbSort;
  page?: number;
  pageSize?: number;
}

export function createSessionId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `sess_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
  }
  return `sess_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

function extractCurrentHandLogLines(gameState: GameState): string[] {
  const marker = `=== Hand #${gameState.handCount} ===`;
  for (let i = gameState.handHistory.length - 1; i >= 0; i--) {
    if (gameState.handHistory[i] === marker) {
      return gameState.handHistory.slice(i);
    }
  }
  return [];
}

export function buildPersistHandPayload(params: {
  sessionId: string;
  gameState: GameState;
  reviewedHand: ReviewedHand;
  isAutoHero: boolean;
}): PersistHandPayload {
  const { sessionId, gameState, reviewedHand, isAutoHero } = params;
  const heroPreEvents = gameState.actionLog.filter(
    ev => ev.street === 'preflop' && ev.seatIndex === 0
  );
  const heroVpip = heroPreEvents.some(ev => ev.action === 'call' || ev.action === 'raise');
  const heroPfr = heroPreEvents.some(ev => ev.action === 'raise');
  const heroSawFlop = gameState.sawFlopPlayerIds.includes(0);

  const finalStreet: PersistHandPayload['finalStreet'] = reviewedHand.reachedShowdown
    ? 'showdown'
    : reviewedHand.finalBoard.length >= 5
      ? 'river'
      : reviewedHand.finalBoard.length === 4
        ? 'turn'
        : reviewedHand.finalBoard.length === 3
          ? 'flop'
          : 'preflop';

  const winnerSet = new Set(gameState.winners);
  const players: StoredPlayerSnapshot[] = gameState.players.map(p => ({
    seatIndex: p.id,
    name: p.name,
    position: getSeatPosition(p.id, gameState.btnIndex),
    style: p.style,
    isHero: p.isHero,
    endingChips: p.chips,
    totalHandBet: p.totalHandBet,
    holeCards: [...p.holeCards],
    isActive: p.isActive,
    isWinner: winnerSet.has(p.id),
    handName: p.handEvaluation?.name ?? null,
    streetBets: { ...p.streetBets },
    streetActions: {
      preflop: [...p.streetActions.preflop],
      flop: [...p.streetActions.flop],
      turn: [...p.streetActions.turn],
      river: [...p.streetActions.river],
    },
  }));

  const leakCategories = Array.from(new Set(reviewedHand.flags.map(f => f.category)));

  return {
    sessionId,
    handNumber: reviewedHand.handCount,
    playedAt: new Date().toISOString(),
    reviewKey: getHandReviewKey(reviewedHand),
    heroPosition: reviewedHand.heroPosition,
    heroBucket: reviewedHand.heroBucket,
    heroCards: reviewedHand.heroCards.map(cardToString).join(' '),
    heroHandKey: getCanonicalHandKey(reviewedHand.heroCards),
    finalBoard: reviewedHand.finalBoard.map(cardToString).join(' '),
    finalStreet,
    finalPot: reviewedHand.finalPot,
    rake: reviewedHand.rake,
    heroInvested: reviewedHand.heroInvested,
    heroNet: reviewedHand.heroNet,
    heroWon: reviewedHand.heroWon,
    heroVpip,
    heroPfr,
    heroSawFlop,
    reachedShowdown: reviewedHand.reachedShowdown,
    heroHandName: reviewedHand.heroHandName ?? '',
    isBigPot: reviewedHand.isBigPot,
    isBookmarked: reviewedHand.isBookmarked,
    isAutoHero,
    decisionsEvaluated: reviewedHand.decisionsEvaluated,
    leaksCount: reviewedHand.flags.length,
    hasMajorLeak: reviewedHand.flags.some(f => f.severity === 'major'),
    leakCategories,
    reviewedHand,
    players,
    actionLog: [...gameState.actionLog],
    handLogLines: extractCurrentHandLogLines(gameState),
  };
}

export async function saveHandToDb(
  payload: PersistHandPayload
): Promise<{ id: number; totalAllHands: number } | null> {
  try {
    const res = await fetch('/api/hands', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      console.error(`[handHistoryDb] Failed to save hand #${payload.handNumber} (${res.status}):`, errText);
      return null;
    }
    const data = (await res.json()) as { id?: number; totalAllHands?: number };
    if (typeof data.id === 'number' && typeof data.totalAllHands === 'number') {
      return { id: data.id, totalAllHands: data.totalAllHands };
    }
    return null;
  } catch {
    return null;
  }
}

export async function fetchHandsFromDb(
  params: HandDbListParams = {}
): Promise<HandDbListResponse | null> {
  try {
    const qs = new URLSearchParams();
    if (params.sessionId && params.sessionId !== 'all') qs.set('sessionId', params.sessionId);
    if (params.position && params.position !== 'all') qs.set('position', params.position);
    if (params.filter && params.filter !== 'all') qs.set('filter', params.filter);
    if (params.search && params.search.trim()) qs.set('search', params.search.trim());
    if (params.sortBy) qs.set('sortBy', params.sortBy);
    if (params.page) qs.set('page', String(params.page));
    if (params.pageSize) qs.set('pageSize', String(params.pageSize));

    const queryStr = qs.toString();
    const res = await fetch(`/api/hands${queryStr ? `?${queryStr}` : ''}`, {
      method: 'GET',
      cache: 'no-store',
    });
    if (!res.ok) return null;
    return (await res.json()) as HandDbListResponse;
  } catch {
    return null;
  }
}

export async function fetchAnalysisHands(): Promise<AnalysisHand[] | null> {
  try {
    const res = await fetch('/api/hands/analysis', { method: 'GET', cache: 'no-store' });
    if (!res.ok) return null;
    const data = (await res.json()) as { hands?: AnalysisHand[] };
    return Array.isArray(data.hands) ? data.hands : null;
  } catch {
    return null;
  }
}

export async function fetchHandDetailFromDb(id: number): Promise<HandDbDetail | null> {
  try {
    const res = await fetch(`/api/hands/detail?id=${encodeURIComponent(String(id))}`, {
      method: 'GET',
      cache: 'no-store',
    });
    if (!res.ok) return null;
    const data = (await res.json()) as { hand?: HandDbDetail };
    return data.hand ?? null;
  } catch {
    return null;
  }
}

export async function setHandBookmarkInDb(params: {
  id?: number;
  sessionId?: string;
  handNumber?: number;
  isBookmarked?: boolean;
}): Promise<{ id: number; isBookmarked: boolean } | null> {
  try {
    const res = await fetch('/api/hands/bookmark', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(params),
    });
    if (!res.ok) return null;
    const data = (await res.json()) as { id?: number; isBookmarked?: boolean };
    if (typeof data.id === 'number' && typeof data.isBookmarked === 'boolean') {
      return { id: data.id, isBookmarked: data.isBookmarked };
    }
    return null;
  } catch {
    return null;
  }
}

export async function updateHandNotesInDb(params: {
  id: number;
  notes: string;
  tags?: string[];
}): Promise<{ id: number; notes: string; tags: string[] } | null> {
  try {
    const res = await fetch('/api/hands/notes', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(params),
    });
    if (!res.ok) return null;
    const data = (await res.json()) as { id?: number; notes?: string; tags?: string[] };
    if (typeof data.id === 'number' && typeof data.notes === 'string') {
      return { id: data.id, notes: data.notes, tags: Array.isArray(data.tags) ? data.tags : [] };
    }
    return null;
  } catch {
    return null;
  }
}

export async function updateHandLeaksInDb(params: {
  id?: number;
  reviewKey?: string;
  flags: DecisionFlag[];
}): Promise<{
  updatedCount: number;
  leaksCount: number;
  hasMajorLeak: boolean;
  leakCategories: LeakCategory[];
} | null> {
  try {
    const res = await fetch('/api/hands/leaks', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(params),
    });
    if (!res.ok) return null;
    const data = (await res.json()) as {
      updatedCount?: number;
      leaksCount?: number;
      hasMajorLeak?: boolean;
      leakCategories?: LeakCategory[];
    };
    return {
      updatedCount: typeof data.updatedCount === 'number' ? data.updatedCount : 0,
      leaksCount: typeof data.leaksCount === 'number' ? data.leaksCount : 0,
      hasMajorLeak: Boolean(data.hasMajorLeak),
      leakCategories: Array.isArray(data.leakCategories) ? data.leakCategories : [],
    };
  } catch {
    return null;
  }
}

export async function deleteHandFromDb(
  id: number
): Promise<{ deleted: boolean; totalAllHands: number } | null> {
  try {
    const res = await fetch('/api/hands/delete', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id }),
    });
    if (!res.ok) return null;
    const data = (await res.json()) as { deleted?: boolean; totalAllHands?: number };
    return {
      deleted: Boolean(data.deleted),
      totalAllHands: typeof data.totalAllHands === 'number' ? data.totalAllHands : 0,
    };
  } catch {
    return null;
  }
}

export async function exportHandsFromDb(
  params: Omit<HandDbListParams, 'page' | 'pageSize'> = {}
): Promise<{ exportedAt: string; count: number; hands: HandDbDetail[] } | null> {
  try {
    const qs = new URLSearchParams();
    if (params.sessionId && params.sessionId !== 'all') qs.set('sessionId', params.sessionId);
    if (params.position && params.position !== 'all') qs.set('position', params.position);
    if (params.filter && params.filter !== 'all') qs.set('filter', params.filter);
    if (params.search && params.search.trim()) qs.set('search', params.search.trim());
    if (params.sortBy) qs.set('sortBy', params.sortBy);

    const queryStr = qs.toString();
    const res = await fetch(`/api/hands/export${queryStr ? `?${queryStr}` : ''}`, {
      method: 'GET',
      cache: 'no-store',
    });
    if (!res.ok) return null;
    return (await res.json()) as { exportedAt: string; count: number; hands: HandDbDetail[] };
  } catch {
    return null;
  }
}
