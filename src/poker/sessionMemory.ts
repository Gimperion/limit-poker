import type { Card } from './deck';
import type { GameState, Player, PositionBucket, PositionName } from './gameEngine';
import { getSeatPosition, getPositionBucket } from './gameEngine';

export interface ShowdownSummary {
  handCount: number;
  position: PositionName;
  holeCards: Card[];
  handName: string;
  preflopLine: string;
  wasAggressor: boolean;
  won: boolean;
}

export interface PlayerSessionStats {
  playerId: number;
  playerName?: string;
  handsDealt: number;
  vpipCount: number;
  pfrCount: number;
  threeBetCount: number;
  postFlopBetsRaises: number;
  postFlopCalls: number;
  facedBetCount: number;
  foldedToBetCount: number;
  sawFlopCount: number;
  wentToShowdownCount: number;
  wonAtShowdownCount: number;
  recentShowdowns: ShowdownSummary[];
}

export interface BucketStats {
  handsDealt: number;
  vpipCount: number;
  pfrCount: number;
}

export interface HeroSessionStats {
  handsPlayed: number;
  handsWon: number;
  flopsSeen: number;
  totalRake: number;
  vpipCount: number;
  pfrCount: number;
  byBucket: Record<PositionBucket, BucketStats>;
}

export interface SessionMemory {
  byPlayer: Record<number, PlayerSessionStats>;
  hero: HeroSessionStats;
  lastRecordedHandCount: number;
}

export interface PlayerObservedRates {
  sampleSize: number;
  vpip: number;       // 0..1
  pfr: number;        // 0..1
  threeBet: number;   // 0..1
  af: number;         // aggression factor (bets+raises) / max(1, calls)
  foldToBet: number;  // 0..1
  wtsd: number;       // 0..1 (went to showdown given saw flop)
}

function createEmptyPlayerStats(playerId: number, playerName?: string): PlayerSessionStats {
  return {
    playerId,
    playerName,
    handsDealt: 0,
    vpipCount: 0,
    pfrCount: 0,
    threeBetCount: 0,
    postFlopBetsRaises: 0,
    postFlopCalls: 0,
    facedBetCount: 0,
    foldedToBetCount: 0,
    sawFlopCount: 0,
    wentToShowdownCount: 0,
    wonAtShowdownCount: 0,
    recentShowdowns: [],
  };
}

/**
 * Resets per-seat observed stats whenever a busted AI player is replaced by a new
 * player in that seat, so opponents start with a clean slate against newcomers.
 */
export function syncSessionMemoryForTable(
  memory: SessionMemory,
  players: Player[]
): SessionMemory {
  let changed = false;
  const nextByPlayer: Record<number, PlayerSessionStats> = { ...memory.byPlayer };

  for (const p of players) {
    const existing = nextByPlayer[p.id];
    if (!existing) {
      nextByPlayer[p.id] = createEmptyPlayerStats(p.id, p.name);
      changed = true;
    } else if (existing.playerName && existing.playerName !== p.name) {
      nextByPlayer[p.id] = createEmptyPlayerStats(p.id, p.name);
      changed = true;
    } else if (!existing.playerName) {
      nextByPlayer[p.id] = { ...existing, playerName: p.name };
      changed = true;
    }
  }

  return changed ? { ...memory, byPlayer: nextByPlayer } : memory;
}

export function createEmptySessionMemory(playerIds: number[] = [0, 1, 2, 3, 4, 5, 6, 7]): SessionMemory {
  const byPlayer: Record<number, PlayerSessionStats> = {};
  for (const id of playerIds) {
    byPlayer[id] = createEmptyPlayerStats(id);
  }
  return {
    byPlayer,
    hero: {
      handsPlayed: 0,
      handsWon: 0,
      flopsSeen: 0,
      totalRake: 0,
      vpipCount: 0,
      pfrCount: 0,
      byBucket: {
        early: { handsDealt: 0, vpipCount: 0, pfrCount: 0 },
        mid: { handsDealt: 0, vpipCount: 0, pfrCount: 0 },
        late: { handsDealt: 0, vpipCount: 0, pfrCount: 0 },
        blinds: { handsDealt: 0, vpipCount: 0, pfrCount: 0 },
      },
    },
    lastRecordedHandCount: 0,
  };
}

/**
 * Records a completed hand into SessionMemory immutably.
 * Safe to call repeatedly for the same handCount (idempotent).
 */
export function recordCompletedHand(memory: SessionMemory, state: GameState): SessionMemory {
  if (state.currentStreet !== 'complete' || state.handCount <= memory.lastRecordedHandCount) {
    return memory;
  }

  const nextByPlayer: Record<number, PlayerSessionStats> = { ...memory.byPlayer };
  const sawFlopSet = new Set(state.sawFlopPlayerIds);
  const winnerSet = new Set(state.winners);

  // Group events by seatIndex for O(N) processing
  const preflopEventsBySeat = new Map<number, typeof state.actionLog>();
  const postflopEventsBySeat = new Map<number, typeof state.actionLog>();

  for (const ev of state.actionLog) {
    const map = ev.street === 'preflop' ? preflopEventsBySeat : postflopEventsBySeat;
    let list = map.get(ev.seatIndex);
    if (!list) {
      list = [];
      map.set(ev.seatIndex, list);
    }
    list.push(ev);
  }

  let heroVpip = false;
  let heroPfr = false;
  const heroPos = getSeatPosition(0, state.btnIndex);
  const heroBucket = getPositionBucket(heroPos);

  for (const p of state.players) {
    const existing = nextByPlayer[p.id];
    const prev =
      existing && (!existing.playerName || existing.playerName === p.name)
        ? existing
        : createEmptyPlayerStats(p.id, p.name);
    const preEvents = preflopEventsBySeat.get(p.id) ?? [];
    const postEvents = postflopEventsBySeat.get(p.id) ?? [];

    // VPIP: voluntarily put money in preflop (call or raise, excluding posted blinds and free checks)
    const didVpip = preEvents.some(e => e.action === 'call' || e.action === 'raise');
    const didPfr = preEvents.some(e => e.action === 'raise');
    const didThreeBet = preEvents.some(e => e.action === 'raise' && e.raisesCountBefore >= 1);

    if (p.id === 0) {
      heroVpip = didVpip;
      heroPfr = didPfr;
    }

    let postBetsRaises = 0;
    let postCalls = 0;
    let facedBet = 0;
    let foldedToBet = 0;

    for (const ev of postEvents) {
      if (ev.action === 'bet' || ev.action === 'raise') {
        postBetsRaises++;
      } else if (ev.action === 'call') {
        postCalls++;
      }
      if (ev.facingToCall > 0) {
        facedBet++;
        if (ev.action === 'fold') {
          foldedToBet++;
        }
      }
    }

    const sawFlop = sawFlopSet.has(p.id);
    const wentToShowdown = state.reachedShowdown && p.isActive && Boolean(p.handEvaluation);
    const wonAtShowdown = wentToShowdown && winnerSet.has(p.id);

    let recentShowdowns = prev.recentShowdowns;
    if (wentToShowdown && p.handEvaluation && p.holeCards.length === 2) {
      const preActions = preEvents
        .filter(e => e.action !== 'sb' && e.action !== 'bb')
        .map(e => e.action)
        .join(' → ') || 'blind';
      const summary: ShowdownSummary = {
        handCount: state.handCount,
        position: getSeatPosition(p.id, state.btnIndex),
        holeCards: [...p.holeCards],
        handName: p.handEvaluation.name,
        preflopLine: preActions,
        wasAggressor: state.preflopAggressorId === p.id,
        won: wonAtShowdown,
      };
      recentShowdowns = [...prev.recentShowdowns, summary].slice(-10);
    }

    nextByPlayer[p.id] = {
      ...prev,
      playerName: p.name,
      handsDealt: prev.handsDealt + 1,
      vpipCount: prev.vpipCount + (didVpip ? 1 : 0),
      pfrCount: prev.pfrCount + (didPfr ? 1 : 0),
      threeBetCount: prev.threeBetCount + (didThreeBet ? 1 : 0),
      postFlopBetsRaises: prev.postFlopBetsRaises + postBetsRaises,
      postFlopCalls: prev.postFlopCalls + postCalls,
      facedBetCount: prev.facedBetCount + facedBet,
      foldedToBetCount: prev.foldedToBetCount + foldedToBet,
      sawFlopCount: prev.sawFlopCount + (sawFlop ? 1 : 0),
      wentToShowdownCount: prev.wentToShowdownCount + (wentToShowdown ? 1 : 0),
      wonAtShowdownCount: prev.wonAtShowdownCount + (wonAtShowdown ? 1 : 0),
      recentShowdowns,
    };
  }

  const prevHero = memory.hero;
  const prevBucket = prevHero.byBucket[heroBucket];
  const heroSawFlop = sawFlopSet.has(0);

  const nextHero: HeroSessionStats = {
    handsPlayed: prevHero.handsPlayed + 1,
    handsWon: prevHero.handsWon + (winnerSet.has(0) ? 1 : 0),
    flopsSeen: prevHero.flopsSeen + (heroSawFlop ? 1 : 0),
    totalRake: prevHero.totalRake + state.rake,
    vpipCount: prevHero.vpipCount + (heroVpip ? 1 : 0),
    pfrCount: prevHero.pfrCount + (heroPfr ? 1 : 0),
    byBucket: {
      ...prevHero.byBucket,
      [heroBucket]: {
        handsDealt: prevBucket.handsDealt + 1,
        vpipCount: prevBucket.vpipCount + (heroVpip ? 1 : 0),
        pfrCount: prevBucket.pfrCount + (heroPfr ? 1 : 0),
      },
    },
  };

  return {
    byPlayer: nextByPlayer,
    hero: nextHero,
    lastRecordedHandCount: state.handCount,
  };
}

export function getPlayerObservedRates(stats: PlayerSessionStats | undefined): PlayerObservedRates {
  if (!stats || stats.handsDealt === 0) {
    return {
      sampleSize: 0,
      vpip: 0.3,
      pfr: 0.12,
      threeBet: 0.03,
      af: 1.0,
      foldToBet: 0.4,
      wtsd: 0.35,
    };
  }
  const n = stats.handsDealt;
  return {
    sampleSize: n,
    vpip: stats.vpipCount / n,
    pfr: stats.pfrCount / n,
    threeBet: stats.threeBetCount / n,
    af: stats.postFlopBetsRaises / Math.max(1, stats.postFlopCalls),
    foldToBet: stats.facedBetCount > 0 ? stats.foldedToBetCount / stats.facedBetCount : 0.4,
    wtsd: stats.sawFlopCount > 0 ? stats.wentToShowdownCount / stats.sawFlopCount : 0.35,
  };
}
