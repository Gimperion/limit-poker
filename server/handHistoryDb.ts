import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import type { SQLInputValue } from 'node:sqlite';

const DATA_DIR = path.resolve(process.cwd(), 'data');
const DB_PATH = path.resolve(DATA_DIR, 'hand-history.sqlite');
const REVIEWS_DIR = path.resolve(DATA_DIR, 'llm-reviews');
const REVIEW_KEY_RE = /^[a-zA-Z0-9_+-]{3,120}$/;

const VALID_POSITIONS = new Set(['BTN', 'SB', 'BB', 'UTG', 'UTG+1', 'MP1', 'MP2', 'CO']);
const VALID_BUCKETS = new Set(['early', 'mid', 'late', 'blinds']);
const VALID_STREETS = new Set(['preflop', 'flop', 'turn', 'river', 'showdown']);
const VALID_BETTING_STREETS = new Set(['preflop', 'flop', 'turn', 'river']);
const VALID_LEAK_CATEGORIES = new Set([
  'loose-preflop',
  'tight-preflop',
  'passive-preflop',
  'neg-ev-call',
  'tight-postflop-fold',
  'poor-postflop-bet-raise',
  'neg-ev-bluff',
  'passive-postflop',
  'missed-river-value',
]);
const VALID_HERO_ACTIONS = new Set(['fold', 'check', 'call', 'bet', 'raise']);
const VALID_FILTERS = new Set([
  'all',
  'leaks',
  'big-pots',
  'bookmarked',
  'showdown',
  'won',
  'lost',
  'ai-reviewed',
  'manual',
]);
const VALID_SORTS = new Set(['newest', 'oldest', 'biggest-pot', 'biggest-win', 'biggest-loss']);

const RANK_LABELS: Record<number, string> = {
  14: 'A',
  13: 'K',
  12: 'Q',
  11: 'J',
  10: 'T',
  9: '9',
  8: '8',
  7: '7',
  6: '6',
  5: '5',
  4: '4',
  3: '3',
  2: '2',
};

const SUIT_SYMBOLS: Record<string, string> = {
  S: '♠',
  H: '♥',
  D: '♦',
  C: '♣',
};

interface CardLike {
  rank: number;
  suit: string;
}

export interface SaveHandInput {
  handUuid?: string;
  sessionId: string;
  handNumber: number;
  playedAt?: string;
  reviewKey: string;
  heroPosition: string;
  heroBucket: string;
  heroCards: string;
  heroHandKey: string;
  finalBoard: string;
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
  leakCategories: string[];
  reviewedHand: Record<string, unknown>;
  players: unknown[];
  actionLog: unknown[];
  handLogLines: string[];
}

export interface ListHandsQuery {
  sessionId?: string;
  position?: string;
  filter?: string;
  search?: string;
  sortBy?: string;
  page?: number;
  pageSize?: number;
}

export interface HandSummaryRow {
  id: number;
  handUuid: string;
  sessionId: string;
  handNumber: number;
  playedAt: string;
  reviewKey: string;
  heroPosition: string;
  heroBucket: string;
  heroCards: string;
  heroCardsRaw: CardLike[];
  heroHandKey: string;
  finalBoard: string;
  finalBoardRaw: CardLike[];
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
  leakCategories: string[];
  hasNotes: boolean;
  notesPreview: string;
  tags: string[];
  hasAiReview: boolean;
  decisionSnapshotsCount: number;
}

export interface HandDetailRecord extends HandSummaryRow {
  notes: string;
  schemaVersion: number;
  reviewedHand: Record<string, unknown>;
  players: unknown[];
  actionLog: unknown[];
  handLogLines: string[];
}

export interface SessionSummaryRow {
  id: string;
  startedAt: string;
  updatedAt: string;
  stakes: string;
  handCount: number;
  totalNet: number;
  leaksCount: number;
}

export interface FilteredStatsSummary {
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

let dbInstance: DatabaseSync | null = null;

function formatCardLike(c: CardLike): string {
  const rank = c.rank === 10 ? '10' : (RANK_LABELS[c.rank] ?? String(c.rank));
  const suit = SUIT_SYMBOLS[c.suit] ?? c.suit;
  return `${rank}${suit}`;
}

function computeCanonicalKeyFromCards(cards: CardLike[]): string {
  if (!Array.isArray(cards) || cards.length !== 2) return '';
  const [a, b] = cards;
  const hi = a.rank >= b.rank ? a : b;
  const lo = a.rank >= b.rank ? b : a;
  const r1 = RANK_LABELS[hi.rank] ?? String(hi.rank);
  const r2 = RANK_LABELS[lo.rank] ?? String(lo.rank);
  if (hi.rank === lo.rank) return `${r1}${r2}`;
  return `${r1}${r2}${hi.suit === lo.suit ? 's' : 'o'}`;
}

function safeJsonParse<T>(raw: unknown, fallback: T): T {
  if (typeof raw !== 'string') return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function getAiReviewKeySet(): Set<string> {
  const keys = new Set<string>();
  try {
    if (!fs.existsSync(REVIEWS_DIR)) return keys;
    const entries = fs.readdirSync(REVIEWS_DIR);
    for (const file of entries) {
      if (!file.endsWith('.json')) continue;
      const key = file.slice(0, -5);
      if (REVIEW_KEY_RE.test(key)) {
        keys.add(key);
      }
    }
  } catch {
    // Ignore read errors if directory not yet created
  }
  return keys;
}

/**
 * Opens (or returns the singleton) local SQLite hand history database.
 * TODO(security): Local single-user SQLite file bound only to 127.0.0.1 Vite BFF;
 * no network exposure, auth, or mTLS needed until/unless deployed remotely.
 */
export function getHandHistoryDb(): DatabaseSync {
  if (dbInstance) return dbInstance;

  fs.mkdirSync(DATA_DIR, { recursive: true });
  const db = new DatabaseSync(DB_PATH);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;
    PRAGMA busy_timeout = 5000;

    CREATE TABLE IF NOT EXISTS schema_migrations (
      name TEXT PRIMARY KEY,
      applied_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS sessions (
      id TEXT PRIMARY KEY,
      started_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      stakes TEXT NOT NULL DEFAULT '$4/$8 FLHE',
      notes TEXT NOT NULL DEFAULT ''
    );

    CREATE TABLE IF NOT EXISTS hands (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      hand_uuid TEXT UNIQUE NOT NULL,
      session_id TEXT NOT NULL REFERENCES sessions(id),
      hand_number INTEGER NOT NULL,
      played_at TEXT NOT NULL,
      review_key TEXT NOT NULL,
      hero_position TEXT NOT NULL,
      hero_bucket TEXT NOT NULL,
      hero_cards TEXT NOT NULL,
      hero_hand_key TEXT NOT NULL,
      final_board TEXT NOT NULL DEFAULT '',
      final_street TEXT NOT NULL,
      final_pot REAL NOT NULL DEFAULT 0,
      rake REAL NOT NULL DEFAULT 0,
      hero_invested REAL NOT NULL DEFAULT 0,
      hero_net REAL NOT NULL DEFAULT 0,
      hero_won INTEGER NOT NULL DEFAULT 0,
      hero_vpip INTEGER NOT NULL DEFAULT 0,
      hero_pfr INTEGER NOT NULL DEFAULT 0,
      hero_saw_flop INTEGER NOT NULL DEFAULT 0,
      reached_showdown INTEGER NOT NULL DEFAULT 0,
      hero_hand_name TEXT NOT NULL DEFAULT '',
      is_big_pot INTEGER NOT NULL DEFAULT 0,
      is_bookmarked INTEGER NOT NULL DEFAULT 0,
      is_auto_hero INTEGER NOT NULL DEFAULT 0,
      decisions_evaluated INTEGER NOT NULL DEFAULT 0,
      leaks_count INTEGER NOT NULL DEFAULT 0,
      has_major_leak INTEGER NOT NULL DEFAULT 0,
      leak_categories_json TEXT NOT NULL DEFAULT '[]',
      notes TEXT NOT NULL DEFAULT '',
      tags_json TEXT NOT NULL DEFAULT '[]',
      schema_version INTEGER NOT NULL DEFAULT 1,
      reviewed_hand_json TEXT NOT NULL,
      players_json TEXT NOT NULL DEFAULT '[]',
      action_log_json TEXT NOT NULL DEFAULT '[]',
      hand_log_lines_json TEXT NOT NULL DEFAULT '[]',
      UNIQUE(session_id, hand_number)
    );

    CREATE INDEX IF NOT EXISTS idx_hands_played_at ON hands(played_at DESC);
    CREATE INDEX IF NOT EXISTS idx_hands_session_id ON hands(session_id);
    CREATE INDEX IF NOT EXISTS idx_hands_review_key ON hands(review_key);
    CREATE INDEX IF NOT EXISTS idx_hands_hero_position ON hands(hero_position);
    CREATE INDEX IF NOT EXISTS idx_hands_hero_bucket ON hands(hero_bucket);
    CREATE INDEX IF NOT EXISTS idx_hands_hero_hand_key ON hands(hero_hand_key);
    CREATE INDEX IF NOT EXISTS idx_hands_is_bookmarked ON hands(is_bookmarked);
    CREATE INDEX IF NOT EXISTS idx_hands_is_big_pot ON hands(is_big_pot);
    CREATE INDEX IF NOT EXISTS idx_hands_leaks_count ON hands(leaks_count);
  `);

  dbInstance = db;
  runOneTimeLegacyReviewImport(db);
  return db;
}

/**
 * One-time idempotent migration that imports any pre-existing saved AI review files
 * from `data/llm-reviews/*.json` into a `legacy-ai-reviews` session so prior reviewed
 * hands immediately appear in the Hand History Database.
 */
function runOneTimeLegacyReviewImport(db: DatabaseSync): void {
  const migrationName = 'import_existing_llm_reviews_v1';
  const existing = db
    .prepare('SELECT name FROM schema_migrations WHERE name = ?')
    .get(migrationName) as { name?: string } | undefined;
  if (existing?.name) return;

  try {
    if (fs.existsSync(REVIEWS_DIR)) {
      const files = fs
        .readdirSync(REVIEWS_DIR)
        .filter(f => f.endsWith('.json') && REVIEW_KEY_RE.test(f.slice(0, -5)));

      if (files.length > 0) {
        const legacySessionId = 'legacy-ai-reviews';
        const nowIso = new Date().toISOString();
        db.prepare(
          `INSERT OR IGNORE INTO sessions (id, started_at, updated_at, stakes, notes)
           VALUES (?, ?, ?, '$4/$8 FLHE', 'Imported from earlier AI review archive')`
        ).run(legacySessionId, nowIso, nowIso);

        let fallbackSeq = 1;
        for (const file of files) {
          const safeName = path.basename(file);
          const fullPath = path.resolve(REVIEWS_DIR, safeName);
          if (!fullPath.startsWith(REVIEWS_DIR + path.sep)) continue;
          try {
            const raw = fs.readFileSync(fullPath, 'utf-8');
            const parsed = JSON.parse(raw) as Record<string, unknown>;
            const hand = parsed.hand as Record<string, unknown> | undefined;
            const reviewKey = typeof parsed.reviewKey === 'string' ? parsed.reviewKey : '';
            if (!hand || !reviewKey) continue;

            const heroCardsArr = Array.isArray(hand.heroCards) ? (hand.heroCards as CardLike[]) : [];
            const finalBoardArr = Array.isArray(hand.finalBoard) ? (hand.finalBoard as CardLike[]) : [];
            const flagsArr = Array.isArray(hand.flags) ? (hand.flags as Record<string, unknown>[]) : [];
            const decisionSnaps = Array.isArray(hand.decisionSnapshots)
              ? (hand.decisionSnapshots as Record<string, unknown>[])
              : [];

            const leakCategories = Array.from(
              new Set(
                flagsArr
                  .map(f => (typeof f.category === 'string' ? f.category : ''))
                  .filter(Boolean)
              )
            );
            const hasMajor = flagsArr.some(f => f.severity === 'major');
            const reachedShowdown = Boolean(hand.reachedShowdown);
            const finalStreet = reachedShowdown
              ? 'showdown'
              : finalBoardArr.length >= 5
                ? 'river'
                : finalBoardArr.length === 4
                  ? 'turn'
                  : finalBoardArr.length === 3
                    ? 'flop'
                    : 'preflop';

            const handNum =
              typeof hand.handCount === 'number' && Number.isFinite(hand.handCount) && hand.handCount > 0
                ? Math.trunc(hand.handCount)
                : fallbackSeq++;
            const playedAt =
              typeof parsed.savedAtIso === 'string' && parsed.savedAtIso
                ? parsed.savedAtIso
                : typeof parsed.updatedAt === 'number' && Number.isFinite(parsed.updatedAt)
                  ? new Date(parsed.updatedAt).toISOString()
                  : nowIso;

            const preflopSnaps = decisionSnaps.filter(s => s.street === 'preflop');
            const heroVpip = preflopSnaps.some(
              s => s.heroAction === 'call' || s.heroAction === 'raise' || s.heroAction === 'bet'
            );
            const heroPfr = preflopSnaps.some(s => s.heroAction === 'raise' || s.heroAction === 'bet');
            const heroSawFlop =
              finalBoardArr.length >= 3 &&
              (decisionSnaps.some(s => s.street !== 'preflop') ||
                (hand.rabbitHunt &&
                  typeof hand.rabbitHunt === 'object' &&
                  !(hand.rabbitHunt as Record<string, unknown>).heroFoldedEarly));

            const actionLog: unknown[] = [];
            for (const snap of decisionSnaps) {
              if (Array.isArray(snap.actionEventsDelta)) {
                actionLog.push(...snap.actionEventsDelta);
              }
            }
            if (Array.isArray(hand.remainingActionEvents)) {
              actionLog.push(...hand.remainingActionEvents);
            }

            const handLogLines = Array.isArray(hand.actionSummary)
              ? (hand.actionSummary as unknown[]).filter((l): l is string => typeof l === 'string')
              : [];

            db.prepare(
              `INSERT OR IGNORE INTO hands (
                hand_uuid, session_id, hand_number, played_at, review_key,
                hero_position, hero_bucket, hero_cards, hero_hand_key,
                final_board, final_street, final_pot, rake, hero_invested, hero_net,
                hero_won, hero_vpip, hero_pfr, hero_saw_flop, reached_showdown,
                hero_hand_name, is_big_pot, is_bookmarked, is_auto_hero,
                decisions_evaluated, leaks_count, has_major_leak, leak_categories_json,
                notes, tags_json, schema_version,
                reviewed_hand_json, players_json, action_log_json, hand_log_lines_json
              ) VALUES (
                ?, ?, ?, ?, ?,
                ?, ?, ?, ?,
                ?, ?, ?, ?, ?, ?,
                ?, ?, ?, ?, ?,
                ?, ?, ?, ?,
                ?, ?, ?, ?,
                '', '["imported"]', 1,
                ?, '[]', ?, ?
              )`
            ).run(
              crypto.randomUUID(),
              legacySessionId,
              handNum,
              playedAt,
              reviewKey,
              typeof hand.heroPosition === 'string' ? hand.heroPosition : 'MP1',
              typeof hand.heroBucket === 'string' ? hand.heroBucket : 'mid',
              heroCardsArr.map(formatCardLike).join(' '),
              computeCanonicalKeyFromCards(heroCardsArr),
              finalBoardArr.map(formatCardLike).join(' '),
              finalStreet,
              typeof hand.finalPot === 'number' ? hand.finalPot : 0,
              typeof hand.rake === 'number' ? hand.rake : 0,
              typeof hand.heroInvested === 'number' ? hand.heroInvested : 0,
              typeof hand.heroNet === 'number' ? hand.heroNet : 0,
              hand.heroWon ? 1 : 0,
              heroVpip ? 1 : 0,
              heroPfr ? 1 : 0,
              heroSawFlop ? 1 : 0,
              reachedShowdown ? 1 : 0,
              typeof hand.heroHandName === 'string' ? hand.heroHandName : '',
              hand.isBigPot ? 1 : 0,
              hand.isBookmarked ? 1 : 0,
              0,
              typeof hand.decisionsEvaluated === 'number' ? Math.trunc(hand.decisionsEvaluated) : decisionSnaps.length,
              flagsArr.length,
              hasMajor ? 1 : 0,
              JSON.stringify(leakCategories),
              JSON.stringify(hand),
              JSON.stringify(actionLog),
              JSON.stringify(handLogLines)
            );
          } catch {
            // Skip malformed legacy review files cleanly
          }
        }
      }
    }
  } finally {
    db.prepare('INSERT OR IGNORE INTO schema_migrations (name, applied_at) VALUES (?, ?)').run(
      migrationName,
      new Date().toISOString()
    );
  }
}

export function saveHandRecord(input: SaveHandInput): {
  id: number;
  handUuid: string;
  totalAllHands: number;
} {
  const db = getHandHistoryDb();
  const playedAt = input.playedAt && !Number.isNaN(Date.parse(input.playedAt))
    ? input.playedAt
    : new Date().toISOString();
  const handUuid = input.handUuid || crypto.randomUUID();
  const heroPosition = VALID_POSITIONS.has(input.heroPosition) ? input.heroPosition : 'MP1';
  const heroBucket = VALID_BUCKETS.has(input.heroBucket) ? input.heroBucket : 'mid';
  const finalStreet = VALID_STREETS.has(input.finalStreet) ? input.finalStreet : 'preflop';

  db.prepare(
    `INSERT INTO sessions (id, started_at, updated_at, stakes, notes)
     VALUES (?, ?, ?, '$4/$8 FLHE', '')
     ON CONFLICT(id) DO UPDATE SET updated_at = excluded.updated_at`
  ).run(input.sessionId, playedAt, playedAt);

  db.prepare(
    `INSERT INTO hands (
      hand_uuid, session_id, hand_number, played_at, review_key,
      hero_position, hero_bucket, hero_cards, hero_hand_key,
      final_board, final_street, final_pot, rake, hero_invested, hero_net,
      hero_won, hero_vpip, hero_pfr, hero_saw_flop, reached_showdown,
      hero_hand_name, is_big_pot, is_bookmarked, is_auto_hero,
      decisions_evaluated, leaks_count, has_major_leak, leak_categories_json,
      notes, tags_json, schema_version,
      reviewed_hand_json, players_json, action_log_json, hand_log_lines_json
    ) VALUES (
      ?, ?, ?, ?, ?,
      ?, ?, ?, ?,
      ?, ?, ?, ?, ?, ?,
      ?, ?, ?, ?, ?,
      ?, ?, ?, ?,
      ?, ?, ?, ?,
      '', '[]', 1,
      ?, ?, ?, ?
    )
    ON CONFLICT(session_id, hand_number) DO UPDATE SET
      is_bookmarked = excluded.is_bookmarked,
      reviewed_hand_json = excluded.reviewed_hand_json`
  ).run(
    handUuid,
    input.sessionId,
    Math.trunc(input.handNumber),
    playedAt,
    input.reviewKey,
    heroPosition,
    heroBucket,
    input.heroCards.slice(0, 32),
    input.heroHandKey.slice(0, 12),
    input.finalBoard.slice(0, 64),
    finalStreet,
    Number.isFinite(input.finalPot) ? input.finalPot : 0,
    Number.isFinite(input.rake) ? input.rake : 0,
    Number.isFinite(input.heroInvested) ? input.heroInvested : 0,
    Number.isFinite(input.heroNet) ? input.heroNet : 0,
    input.heroWon ? 1 : 0,
    input.heroVpip ? 1 : 0,
    input.heroPfr ? 1 : 0,
    input.heroSawFlop ? 1 : 0,
    input.reachedShowdown ? 1 : 0,
    input.heroHandName.slice(0, 80),
    input.isBigPot ? 1 : 0,
    input.isBookmarked ? 1 : 0,
    input.isAutoHero ? 1 : 0,
    Math.max(0, Math.trunc(input.decisionsEvaluated)),
    Math.max(0, Math.trunc(input.leaksCount)),
    input.hasMajorLeak ? 1 : 0,
    JSON.stringify(input.leakCategories.slice(0, 20)),
    JSON.stringify(input.reviewedHand),
    JSON.stringify(input.players),
    JSON.stringify(input.actionLog),
    JSON.stringify(input.handLogLines)
  );

  const row = db
    .prepare('SELECT id, hand_uuid FROM hands WHERE session_id = ? AND hand_number = ?')
    .get(input.sessionId, Math.trunc(input.handNumber)) as { id: number; hand_uuid: string };

  const countRow = db.prepare('SELECT COUNT(*) AS cnt FROM hands').get() as { cnt: number };

  return {
    id: Number(row.id),
    handUuid: row.hand_uuid,
    totalAllHands: Number(countRow.cnt),
  };
}

function buildWhereClause(
  query: ListHandsQuery,
  aiReviewKeys: Set<string>
): { whereSql: string; params: SQLInputValue[]; impossible: boolean } {
  const clauses: string[] = [];
  const params: SQLInputValue[] = [];

  if (query.sessionId && query.sessionId !== 'all') {
    clauses.push('session_id = ?');
    params.push(query.sessionId.slice(0, 80));
  }

  if (query.position && query.position !== 'all') {
    if (VALID_POSITIONS.has(query.position)) {
      clauses.push('hero_position = ?');
      params.push(query.position);
    } else if (VALID_BUCKETS.has(query.position)) {
      clauses.push('hero_bucket = ?');
      params.push(query.position);
    }
  }

  const filter = query.filter && VALID_FILTERS.has(query.filter) ? query.filter : 'all';
  switch (filter) {
    case 'leaks':
      clauses.push('leaks_count > 0');
      break;
    case 'big-pots':
      clauses.push('is_big_pot = 1');
      break;
    case 'bookmarked':
      clauses.push('is_bookmarked = 1');
      break;
    case 'showdown':
      clauses.push('reached_showdown = 1');
      break;
    case 'won':
      clauses.push('hero_net > 0');
      break;
    case 'lost':
      clauses.push('hero_net < 0');
      break;
    case 'manual':
      clauses.push('is_auto_hero = 0');
      break;
    case 'ai-reviewed': {
      const keys = Array.from(aiReviewKeys);
      if (keys.length === 0) {
        return { whereSql: 'WHERE 1 = 0', params: [], impossible: true };
      }
      const placeholders = keys.map(() => '?').join(', ');
      clauses.push(`review_key IN (${placeholders})`);
      params.push(...keys);
      break;
    }
    default:
      break;
  }

  const search = typeof query.search === 'string' ? query.search.trim().slice(0, 80) : '';
  if (search) {
    const like = `%${search.toLowerCase()}%`;
    clauses.push(
      `(LOWER(hero_hand_key) LIKE ? OR LOWER(hero_cards) LIKE ? OR LOWER(final_board) LIKE ? OR LOWER(hero_hand_name) LIKE ? OR LOWER(notes) LIKE ? OR LOWER(tags_json) LIKE ? OR LOWER(leak_categories_json) LIKE ? OR CAST(hand_number AS TEXT) LIKE ?)`
    );
    params.push(like, like, like, like, like, like, like, like);
  }

  const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
  return { whereSql, params, impossible: false };
}

function getOrderBySql(sortBy?: string): string {
  const safeSort = sortBy && VALID_SORTS.has(sortBy) ? sortBy : 'newest';
  switch (safeSort) {
    case 'oldest':
      return 'ORDER BY played_at ASC, id ASC';
    case 'biggest-pot':
      return 'ORDER BY final_pot DESC, played_at DESC';
    case 'biggest-win':
      return 'ORDER BY hero_net DESC, played_at DESC';
    case 'biggest-loss':
      return 'ORDER BY hero_net ASC, played_at DESC';
    case 'newest':
    default:
      return 'ORDER BY played_at DESC, id DESC';
  }
}

function mapRawRowToSummary(
  row: Record<string, unknown>,
  aiReviewKeys: Set<string>
): HandSummaryRow {
  const reviewedHand = safeJsonParse<Record<string, unknown>>(row.reviewed_hand_json, {});
  const heroCardsRaw = Array.isArray(reviewedHand.heroCards)
    ? (reviewedHand.heroCards as CardLike[])
    : [];
  const finalBoardRaw = Array.isArray(reviewedHand.finalBoard)
    ? (reviewedHand.finalBoard as CardLike[])
    : [];
  const decisionSnapshots = Array.isArray(reviewedHand.decisionSnapshots)
    ? reviewedHand.decisionSnapshots
    : [];
  const notesStr = typeof row.notes === 'string' ? row.notes : '';
  const reviewKey = String(row.review_key ?? '');

  return {
    id: Number(row.id),
    handUuid: String(row.hand_uuid ?? ''),
    sessionId: String(row.session_id ?? ''),
    handNumber: Number(row.hand_number ?? 0),
    playedAt: String(row.played_at ?? ''),
    reviewKey,
    heroPosition: String(row.hero_position ?? ''),
    heroBucket: String(row.hero_bucket ?? ''),
    heroCards: String(row.hero_cards ?? ''),
    heroCardsRaw,
    heroHandKey: String(row.hero_hand_key ?? ''),
    finalBoard: String(row.final_board ?? ''),
    finalBoardRaw,
    finalStreet: String(row.final_street ?? 'preflop'),
    finalPot: Number(row.final_pot ?? 0),
    rake: Number(row.rake ?? 0),
    heroInvested: Number(row.hero_invested ?? 0),
    heroNet: Number(row.hero_net ?? 0),
    heroWon: Boolean(row.hero_won),
    heroVpip: Boolean(row.hero_vpip),
    heroPfr: Boolean(row.hero_pfr),
    heroSawFlop: Boolean(row.hero_saw_flop),
    reachedShowdown: Boolean(row.reached_showdown),
    heroHandName: String(row.hero_hand_name ?? ''),
    isBigPot: Boolean(row.is_big_pot),
    isBookmarked: Boolean(row.is_bookmarked),
    isAutoHero: Boolean(row.is_auto_hero),
    decisionsEvaluated: Number(row.decisions_evaluated ?? 0),
    leaksCount: Number(row.leaks_count ?? 0),
    hasMajorLeak: Boolean(row.has_major_leak),
    leakCategories: safeJsonParse<string[]>(row.leak_categories_json, []),
    hasNotes: notesStr.trim().length > 0,
    notesPreview: notesStr.trim().slice(0, 90),
    tags: safeJsonParse<string[]>(row.tags_json, []),
    hasAiReview: aiReviewKeys.has(reviewKey),
    decisionSnapshotsCount: decisionSnapshots.length,
  };
}

export function listHands(query: ListHandsQuery): {
  hands: HandSummaryRow[];
  totalFiltered: number;
  totalAllHands: number;
  totalSessions: number;
  page: number;
  pageSize: number;
  totalPages: number;
  stats: FilteredStatsSummary;
  sessions: SessionSummaryRow[];
} {
  const db = getHandHistoryDb();
  const aiReviewKeys = getAiReviewKeySet();

  const pageSize = Math.min(100, Math.max(1, Math.trunc(query.pageSize ?? 40)));
  const requestedPage = Math.max(1, Math.trunc(query.page ?? 1));

  const totalsRow = db
    .prepare('SELECT COUNT(*) AS cnt, COUNT(DISTINCT session_id) AS sess_cnt FROM hands')
    .get() as { cnt: number; sess_cnt: number };
  const totalAllHands = Number(totalsRow.cnt ?? 0);
  const totalSessions = Number(totalsRow.sess_cnt ?? 0);

  const sessionRows = db
    .prepare(
      `SELECT
         s.id,
         s.started_at,
         s.updated_at,
         s.stakes,
         COUNT(h.id) AS hand_count,
         COALESCE(SUM(h.hero_net), 0) AS total_net,
         COALESCE(SUM(h.leaks_count), 0) AS leaks_count
       FROM sessions s
       INNER JOIN hands h ON h.session_id = s.id
       GROUP BY s.id
       ORDER BY MAX(h.played_at) DESC`
    )
    .all() as Record<string, unknown>[];

  const sessions: SessionSummaryRow[] = sessionRows.map(r => ({
    id: String(r.id),
    startedAt: String(r.started_at),
    updatedAt: String(r.updated_at),
    stakes: String(r.stakes ?? '$4/$8 FLHE'),
    handCount: Number(r.hand_count ?? 0),
    totalNet: Number(r.total_net ?? 0),
    leaksCount: Number(r.leaks_count ?? 0),
  }));

  const { whereSql, params, impossible } = buildWhereClause(query, aiReviewKeys);
  if (impossible) {
    return {
      hands: [],
      totalFiltered: 0,
      totalAllHands,
      totalSessions,
      page: 1,
      pageSize,
      totalPages: 1,
      stats: {
        handsCount: 0,
        totalNet: 0,
        bbPer100: 0,
        vpipPct: 0,
        pfrPct: 0,
        sawFlopPct: 0,
        showdownPct: 0,
        winPct: 0,
        totalRake: 0,
        totalLeaks: 0,
        avgPot: 0,
      },
      sessions,
    };
  }

  const aggRow = db
    .prepare(
      `SELECT
         COUNT(*) AS hands_count,
         COALESCE(SUM(hero_net), 0) AS total_net,
         COALESCE(SUM(hero_vpip), 0) AS vpip_cnt,
         COALESCE(SUM(hero_pfr), 0) AS pfr_cnt,
         COALESCE(SUM(hero_saw_flop), 0) AS saw_flop_cnt,
         COALESCE(SUM(reached_showdown), 0) AS sd_cnt,
         COALESCE(SUM(hero_won), 0) AS won_cnt,
         COALESCE(SUM(rake), 0) AS total_rake,
         COALESCE(SUM(leaks_count), 0) AS total_leaks,
         COALESCE(AVG(final_pot), 0) AS avg_pot
       FROM hands ${whereSql}`
    )
    .get(...params) as Record<string, unknown>;

  const totalFiltered = Number(aggRow.hands_count ?? 0);
  const totalPages = Math.max(1, Math.ceil(totalFiltered / pageSize));
  const page = Math.min(requestedPage, totalPages);
  const offset = (page - 1) * pageSize;

  const orderBySql = getOrderBySql(query.sortBy);
  const rows = db
    .prepare(
      `SELECT
         id, hand_uuid, session_id, hand_number, played_at, review_key,
         hero_position, hero_bucket, hero_cards, hero_hand_key,
         final_board, final_street, final_pot, rake, hero_invested, hero_net,
         hero_won, hero_vpip, hero_pfr, hero_saw_flop, reached_showdown,
         hero_hand_name, is_big_pot, is_bookmarked, is_auto_hero,
         decisions_evaluated, leaks_count, has_major_leak, leak_categories_json,
         notes, tags_json, reviewed_hand_json
       FROM hands
       ${whereSql}
       ${orderBySql}
       LIMIT ? OFFSET ?`
    )
    .all(...params, pageSize, offset) as Record<string, unknown>[];

  const hands = rows.map(r => mapRawRowToSummary(r, aiReviewKeys));
  const totalNet = Number(aggRow.total_net ?? 0);
  // In $4/$8 Fixed-Limit Hold'em, 1 Big Bet (BB) = $8
  const bbPer100 = totalFiltered > 0 ? ((totalNet / 8) / totalFiltered) * 100 : 0;

  const stats: FilteredStatsSummary = {
    handsCount: totalFiltered,
    totalNet,
    bbPer100,
    vpipPct: totalFiltered > 0 ? (Number(aggRow.vpip_cnt ?? 0) / totalFiltered) * 100 : 0,
    pfrPct: totalFiltered > 0 ? (Number(aggRow.pfr_cnt ?? 0) / totalFiltered) * 100 : 0,
    sawFlopPct: totalFiltered > 0 ? (Number(aggRow.saw_flop_cnt ?? 0) / totalFiltered) * 100 : 0,
    showdownPct: totalFiltered > 0 ? (Number(aggRow.sd_cnt ?? 0) / totalFiltered) * 100 : 0,
    winPct: totalFiltered > 0 ? (Number(aggRow.won_cnt ?? 0) / totalFiltered) * 100 : 0,
    totalRake: Number(aggRow.total_rake ?? 0),
    totalLeaks: Number(aggRow.total_leaks ?? 0),
    avgPot: Number(aggRow.avg_pot ?? 0),
  };

  return {
    hands,
    totalFiltered,
    totalAllHands,
    totalSessions,
    page,
    pageSize,
    totalPages,
    stats,
    sessions,
  };
}

export function getHandById(id: number): HandDetailRecord | null {
  if (!Number.isInteger(id) || id <= 0) return null;
  const db = getHandHistoryDb();
  const row = db
    .prepare('SELECT * FROM hands WHERE id = ?')
    .get(id) as Record<string, unknown> | undefined;
  if (!row) return null;

  const aiReviewKeys = getAiReviewKeySet();
  const summary = mapRawRowToSummary(row, aiReviewKeys);
  return {
    ...summary,
    notes: String(row.notes ?? ''),
    schemaVersion: Number(row.schema_version ?? 1),
    reviewedHand: safeJsonParse<Record<string, unknown>>(row.reviewed_hand_json, {}),
    players: safeJsonParse<unknown[]>(row.players_json, []),
    actionLog: safeJsonParse<unknown[]>(row.action_log_json, []),
    handLogLines: safeJsonParse<string[]>(row.hand_log_lines_json, []),
  };
}

export function setHandBookmark(params: {
  id?: number;
  sessionId?: string;
  handNumber?: number;
  isBookmarked?: boolean;
}): { id: number; isBookmarked: boolean } | null {
  const db = getHandHistoryDb();
  let row: { id: number; is_bookmarked: number; reviewed_hand_json: string } | undefined;

  if (typeof params.id === 'number' && Number.isInteger(params.id) && params.id > 0) {
    row = db
      .prepare('SELECT id, is_bookmarked, reviewed_hand_json FROM hands WHERE id = ?')
      .get(params.id) as { id: number; is_bookmarked: number; reviewed_hand_json: string } | undefined;
  } else if (
    typeof params.sessionId === 'string' &&
    params.sessionId.trim() &&
    typeof params.handNumber === 'number' &&
    Number.isInteger(params.handNumber)
  ) {
    row = db
      .prepare('SELECT id, is_bookmarked, reviewed_hand_json FROM hands WHERE session_id = ? AND hand_number = ?')
      .get(params.sessionId.trim(), params.handNumber) as
      | { id: number; is_bookmarked: number; reviewed_hand_json: string }
      | undefined;
  }

  if (!row) return null;

  const nextVal =
    typeof params.isBookmarked === 'boolean'
      ? params.isBookmarked
      : !row.is_bookmarked;

  const reviewedHand = safeJsonParse<Record<string, unknown>>(row.reviewed_hand_json, {});
  reviewedHand.isBookmarked = nextVal;

  db.prepare('UPDATE hands SET is_bookmarked = ?, reviewed_hand_json = ? WHERE id = ?').run(
    nextVal ? 1 : 0,
    JSON.stringify(reviewedHand),
    row.id
  );

  return { id: Number(row.id), isBookmarked: nextVal };
}

export function updateHandNotes(params: {
  id: number;
  notes: string;
  tags?: string[];
}): { id: number; notes: string; tags: string[] } | null {
  if (!Number.isInteger(params.id) || params.id <= 0) return null;
  const db = getHandHistoryDb();
  const existing = db
    .prepare('SELECT id, tags_json FROM hands WHERE id = ?')
    .get(params.id) as { id: number; tags_json: string } | undefined;
  if (!existing) return null;

  const cleanNotes = params.notes.slice(0, 4000);
  const cleanTags = Array.isArray(params.tags)
    ? Array.from(
        new Set(
          params.tags
            .map(t => (typeof t === 'string' ? t.trim().slice(0, 32) : ''))
            .filter(Boolean)
        )
      ).slice(0, 12)
    : safeJsonParse<string[]>(existing.tags_json, []);

  db.prepare('UPDATE hands SET notes = ?, tags_json = ? WHERE id = ?').run(
    cleanNotes,
    JSON.stringify(cleanTags),
    params.id
  );

  return { id: params.id, notes: cleanNotes, tags: cleanTags };
}

export interface SanitizedLeakFlag {
  street: string;
  category: string;
  severity: 'notable' | 'major';
  heroAction: string;
  headline: string;
  detail: string;
  potBefore: number;
  toCall: number;
  boardAtDecision: CardLike[];
  source: 'llm';
}

/**
 * Updates LLM-classified leak flags on all SQLite hand rows matching `reviewKey`
 * (or a specific hand `id`), keeping summary columns (`leaks_count`, `has_major_leak`,
 * `leak_categories_json`) and `reviewed_hand_json.flags` strictly in sync.
 */
export function updateHandLeaks(params: {
  id?: number;
  reviewKey?: string;
  flags: unknown[];
}): {
  updatedCount: number;
  leaksCount: number;
  hasMajorLeak: boolean;
  leakCategories: string[];
} | null {
  const db = getHandHistoryDb();
  let rows: { id: number; reviewed_hand_json: string }[] = [];

  if (typeof params.id === 'number' && Number.isInteger(params.id) && params.id > 0) {
    const row = db
      .prepare('SELECT id, reviewed_hand_json FROM hands WHERE id = ?')
      .get(params.id) as { id: number; reviewed_hand_json: string } | undefined;
    if (row) rows = [row];
  } else if (typeof params.reviewKey === 'string' && REVIEW_KEY_RE.test(params.reviewKey.trim())) {
    rows = db
      .prepare('SELECT id, reviewed_hand_json FROM hands WHERE review_key = ?')
      .all(params.reviewKey.trim()) as { id: number; reviewed_hand_json: string }[];
  }

  if (rows.length === 0) return null;

  const cleanFlags: SanitizedLeakFlag[] = [];
  const seen = new Set<string>();
  const rawList = Array.isArray(params.flags) ? params.flags : [];

  for (const item of rawList) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const rec = item as Record<string, unknown>;
    const street = typeof rec.street === 'string' && VALID_BETTING_STREETS.has(rec.street) ? rec.street : null;
    const category = typeof rec.category === 'string' && VALID_LEAK_CATEGORIES.has(rec.category) ? rec.category : null;
    if (!street || !category) continue;

    const dedupeKey = `${street}:${category}`;
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);

    const severity: 'notable' | 'major' = rec.severity === 'major' ? 'major' : 'notable';
    const heroAction =
      typeof rec.heroAction === 'string' && VALID_HERO_ACTIONS.has(rec.heroAction)
        ? rec.heroAction
        : 'call';
    const headline = typeof rec.headline === 'string' ? rec.headline.trim().slice(0, 120) : category;
    const detail = typeof rec.detail === 'string' ? rec.detail.trim().slice(0, 300) : '';
    const potBefore = typeof rec.potBefore === 'number' && Number.isFinite(rec.potBefore) ? rec.potBefore : 0;
    const toCall = typeof rec.toCall === 'number' && Number.isFinite(rec.toCall) ? rec.toCall : 0;
    const boardAtDecision: CardLike[] = Array.isArray(rec.boardAtDecision)
      ? rec.boardAtDecision
          .filter(
            (c): c is CardLike =>
              Boolean(c) &&
              typeof c === 'object' &&
              typeof (c as CardLike).rank === 'number' &&
              typeof (c as CardLike).suit === 'string'
          )
          .slice(0, 5)
          .map(c => ({ rank: Math.trunc(c.rank), suit: c.suit.slice(0, 2) }))
      : [];

    cleanFlags.push({
      street,
      category,
      severity,
      heroAction,
      headline,
      detail,
      potBefore,
      toCall,
      boardAtDecision,
      source: 'llm',
    });

    if (cleanFlags.length >= 8) break;
  }

  const leaksCount = cleanFlags.length;
  const hasMajorLeak = cleanFlags.some(f => f.severity === 'major');
  const leakCategories = Array.from(new Set(cleanFlags.map(f => f.category)));

  const updateStmt = db.prepare(
    `UPDATE hands
     SET leaks_count = ?,
         has_major_leak = ?,
         leak_categories_json = ?,
         reviewed_hand_json = ?
     WHERE id = ?`
  );

  for (const row of rows) {
    const reviewedHand = safeJsonParse<Record<string, unknown>>(row.reviewed_hand_json, {});
    reviewedHand.flags = cleanFlags;
    updateStmt.run(
      leaksCount,
      hasMajorLeak ? 1 : 0,
      JSON.stringify(leakCategories),
      JSON.stringify(reviewedHand),
      row.id
    );
  }

  return {
    updatedCount: rows.length,
    leaksCount,
    hasMajorLeak,
    leakCategories,
  };
}

export function deleteHandById(id: number): { deleted: boolean; totalAllHands: number } {
  if (!Number.isInteger(id) || id <= 0) {
    const cnt = getHandCount();
    return { deleted: false, totalAllHands: cnt };
  }
  const db = getHandHistoryDb();
  const res = db.prepare('DELETE FROM hands WHERE id = ?').run(id);
  const totalAllHands = getHandCount();
  return { deleted: Number(res.changes ?? 0) > 0, totalAllHands };
}

export function getHandCount(): number {
  const db = getHandHistoryDb();
  const row = db.prepare('SELECT COUNT(*) AS cnt FROM hands').get() as { cnt: number };
  return Number(row.cnt ?? 0);
}

export function exportHands(query: ListHandsQuery): HandDetailRecord[] {
  const db = getHandHistoryDb();
  const aiReviewKeys = getAiReviewKeySet();
  const { whereSql, params, impossible } = buildWhereClause(query, aiReviewKeys);
  if (impossible) return [];

  const orderBySql = getOrderBySql(query.sortBy);
  const rows = db
    .prepare(`SELECT * FROM hands ${whereSql} ${orderBySql} LIMIT 5000`)
    .all(...params) as Record<string, unknown>[];

  return rows.map(row => {
    const summary = mapRawRowToSummary(row, aiReviewKeys);
    return {
      ...summary,
      notes: String(row.notes ?? ''),
      schemaVersion: Number(row.schema_version ?? 1),
      reviewedHand: safeJsonParse<Record<string, unknown>>(row.reviewed_hand_json, {}),
      players: safeJsonParse<unknown[]>(row.players_json, []),
      actionLog: safeJsonParse<unknown[]>(row.action_log_json, []),
      handLogLines: safeJsonParse<string[]>(row.hand_log_lines_json, []),
    };
  });
}

interface ActionEventLike {
  seatIndex?: number;
  street?: string;
  action?: string;
  raisesCountBefore?: number;
}

/**
 * One compact row per saved hand for the Analysis dashboard. Hero-level facts are
 * derived here so the client never has to download full replay payloads.
 */
export function listAnalysisHands() {
  const db = getHandHistoryDb();
  const rows = db
    .prepare(
      `SELECT
         id, session_id, hand_number, played_at, hero_position, hero_hand_key,
         hero_net, rake, hero_won, hero_vpip, hero_pfr, hero_saw_flop,
         reached_showdown, is_auto_hero, action_log_json,
         json_extract(players_json, '$[0].isActive') AS hero_active,
         json_extract(players_json, '$[0].streetActions') AS hero_actions_json,
         json_extract(reviewed_hand_json, '$.heroCards') AS hero_cards_json,
         json_extract(reviewed_hand_json, '$.finalBoard') AS board_json,
         json_extract(reviewed_hand_json, '$.showdownHands') AS showdown_json,
         json_array_length(reviewed_hand_json, '$.winnerSummaries') AS winner_count
       FROM hands
       ORDER BY played_at ASC, id ASC`
    )
    .all() as Record<string, unknown>[];

  return rows.map(row => {
    const heroEvents = safeJsonParse<ActionEventLike[]>(row.action_log_json, []).filter(
      ev => ev.seatIndex === 0 && ev.street === 'preflop'
    );
    // Facing exactly one raise preflop is a 3-bet opportunity.
    const threeBetSpots = heroEvents.filter(ev => ev.raisesCountBefore === 1);

    const actions = safeJsonParse<Record<string, string[]>>(row.hero_actions_json, {});
    const postflop = [...(actions.flop ?? []), ...(actions.turn ?? []), ...(actions.river ?? [])];

    // `reached_showdown` describes the table, so also require that Hero was still in.
    // Imported legacy hands have no player snapshots; fall back to the shown hands.
    const heroStillIn =
      row.hero_active === null || row.hero_active === undefined
        ? safeJsonParse<{ seatIndex?: number }[]>(row.showdown_json, []).some(h => h.seatIndex === 0)
        : Boolean(row.hero_active);

    const heroWon = Boolean(row.hero_won);
    const winnerCount = Math.max(1, Number(row.winner_count ?? 1));

    return {
      id: Number(row.id),
      sessionId: String(row.session_id),
      handNumber: Number(row.hand_number),
      playedAt: String(row.played_at),
      position: String(row.hero_position),
      handKey: String(row.hero_hand_key),
      cards: safeJsonParse<CardLike[]>(row.hero_cards_json, []),
      board: safeJsonParse<CardLike[]>(row.board_json, []),
      net: Number(row.hero_net ?? 0),
      rakePaid: heroWon ? Number(row.rake ?? 0) / winnerCount : 0,
      isAuto: Boolean(row.is_auto_hero),
      won: heroWon,
      vpip: Boolean(row.hero_vpip),
      pfr: Boolean(row.hero_pfr),
      threeBetChance: threeBetSpots.length > 0,
      threeBet: threeBetSpots.some(ev => ev.action === 'raise'),
      sawFlop: Boolean(row.hero_saw_flop),
      showdown: Boolean(row.reached_showdown) && heroStillIn,
      betsRaises: postflop.filter(a => a === 'bet' || a === 'raise').length,
      calls: postflop.filter(a => a === 'call').length,
    };
  });
}
