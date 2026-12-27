import type { Card } from './deck';
import { cardToString } from './deck';
import type { ActionEvent, BettingStreet, GameState, PositionBucket, PositionName } from './gameEngine';
import { getSeatPosition, getPositionBucket } from './gameEngine';
import { evaluate7CardHand, compareScores } from './evaluator';
import type { HeroPreflopTargets } from './preflopModel';
import { evaluatePreflopSpot } from './preflopModel';
import type { OpponentRangeEstimate } from './rangeEstimator';
import { calculateRangeWeightedEquity, calculatePotOddsAndOuts } from './equity';
import type { HeroSessionStats, PlayerSessionStats } from './sessionMemory';

export type LeakCategory =
  | 'loose-preflop'
  | 'tight-preflop'
  | 'passive-preflop'
  | 'neg-ev-call'
  | 'tight-postflop-fold'
  | 'missed-river-value';

export const LEAK_LABELS: Record<LeakCategory, string> = {
  'loose-preflop': 'Too Loose Preflop',
  'tight-preflop': 'Tight Preflop Fold',
  'passive-preflop': 'Open-Limped Raising Hand',
  'neg-ev-call': '-EV Postflop Call',
  'tight-postflop-fold': 'Folded +EV Spot',
  'missed-river-value': 'Missed River Value',
};

export interface DecisionFlag {
  street: BettingStreet;
  category: LeakCategory;
  severity: 'notable' | 'major';
  heroAction: 'fold' | 'check' | 'call' | 'bet' | 'raise';
  headline: string;
  detail: string;
  potBefore: number;
  toCall: number;
  boardAtDecision: Card[];
}

export interface OpponentRangeSnapshot {
  seatIndex: number;
  playerName: string;
  position: PositionName;
  chips: number;
  hasActedPreflop: boolean;
  preflopLine: string;
  percentOfHands: number;
  estimatedCombos: number;
  shorthandSummary: string;
}

export interface HeroDecisionSnapshot {
  turnIndex: number; // 1-based Hero decision counter in this hand
  street: BettingStreet;
  heroPosition: PositionName;
  heroCards: Card[];
  communityCards: Card[];
  potBefore: number;
  toCall: number;
  currentBet: number;
  raisesCount: number;
  betUnit: 4 | 8;
  betUnitLabel: 'SB' | 'BB';
  actionEventsDelta: ActionEvent[];
  actionLogIndexAtDecision: number;
  heroAction: 'fold' | 'check' | 'call' | 'bet' | 'raise';
  heroAmountAdded: number;
  activeOpponents: OpponentRangeSnapshot[];
  preflopMath?: {
    handKey: string;
    spotLabel: string;
    basePercentile: number;
    contextPercentile: number;
    effectiveTargetVpip: number;
    effectiveTargetPfr: number;
    verdict: string;
    recommendedAction: string;
    reasonTags: string[];
  };
  postflopMath?: {
    equity: number;
    winPct: number;
    tiePct: number;
    potInBets: number;
    potOddsRatio: number;
    requiredEquity: number;
    evEdge: number;
    madeLabel: string;
    drawLabels: string[];
    boardTextureBadges: string[];
    cleanOuts: number;
    dirtyOuts: number;
    nextCardHitPct: number;
    byRiverHitPct: number;
  };
  flag: DecisionFlag | null;
}

export interface ShowdownPlayerRecord {
  seatIndex: number;
  playerName: string;
  position: PositionName;
  holeCards: Card[];
  handName: string;
  isWinner: boolean;
}

export interface RabbitHuntPlayerRecord {
  seatIndex: number;
  playerName: string;
  position: PositionName;
  holeCards: Card[];
  handNameOnFullBoard: string;
  foldedOnStreet: BettingStreet | null;
  voluntarilyEnteredPot: boolean;
  sawFlop: boolean;
  activeAtHeroLastDecision: boolean;
  isActualWinner: boolean;
  vsHeroOnFullBoard: 'beats' | 'ties' | 'loses';
}

export interface RabbitHuntData {
  endedEarly: boolean;
  heroFoldedEarly: boolean;
  actualBoardCount: number;
  undealtBoardCards: Card[];
  fullBoard: Card[];
  heroFinalHandName: string;
  villainHands: RabbitHuntPlayerRecord[];
  keyVillainSeats: number[];
  hypotheticalWinnerSeats: number[];
}

export interface HeroImageSnapshot {
  handsBeforeHand: number;
  vpipPct: number | null;
  pfrPct: number | null;
  aggressionFactor: number | null;
  postFlopBetsRaises: number;
  postFlopCalls: number;
}

export function buildHeroImageSnapshot(heroPlayerStats: PlayerSessionStats | undefined): HeroImageSnapshot {
  if (!heroPlayerStats || heroPlayerStats.handsDealt === 0) {
    return {
      handsBeforeHand: 0,
      vpipPct: null,
      pfrPct: null,
      aggressionFactor: null,
      postFlopBetsRaises: 0,
      postFlopCalls: 0,
    };
  }
  const n = heroPlayerStats.handsDealt;
  const br = heroPlayerStats.postFlopBetsRaises;
  const calls = heroPlayerStats.postFlopCalls;
  const af = br + calls > 0 ? br / Math.max(1, calls) : null;

  return {
    handsBeforeHand: n,
    vpipPct: (heroPlayerStats.vpipCount / n) * 100,
    pfrPct: (heroPlayerStats.pfrCount / n) * 100,
    aggressionFactor: af,
    postFlopBetsRaises: br,
    postFlopCalls: calls,
  };
}

export interface PendingHandReview {
  handCount: number;
  heroStartChips: number;
  heroImageBeforeHand: HeroImageSnapshot;
  decisionsEvaluated: number;
  flags: DecisionFlag[];
  decisionSnapshots: HeroDecisionSnapshot[];
  lastActionLogIndex: number;
  bookmarked: boolean;
}

export interface ReviewedHand {
  handCount: number;
  heroPosition: PositionName;
  heroBucket: PositionBucket;
  heroCards: Card[];
  heroImageBeforeHand: HeroImageSnapshot;
  finalBoard: Card[];
  finalPot: number;
  rake: number;
  heroInvested: number;
  heroNet: number;
  heroWon: boolean;
  reachedShowdown: boolean;
  heroHandName?: string;
  winnerSummaries: string[];
  showdownHands: ShowdownPlayerRecord[];
  rabbitHunt?: RabbitHuntData;
  decisionsEvaluated: number;
  flags: DecisionFlag[];
  decisionSnapshots: HeroDecisionSnapshot[];
  remainingActionEvents: ActionEvent[];
  isBigPot: boolean;
  isBookmarked: boolean;
  actionSummary: string[];
}

export interface SessionReviewState {
  totalDecisionsEvaluated: number;
  totalLeaksFlagged: number;
  leakCounts: Record<LeakCategory, number>;
  preflopLeaksByBucket: Record<PositionBucket, number>;
  notableHands: ReviewedHand[];
  lastCompletedHand: ReviewedHand | null;
  pending: PendingHandReview | null;
}

const MAX_NOTABLE_HANDS = 60;

export function createEmptySessionReview(): SessionReviewState {
  return {
    totalDecisionsEvaluated: 0,
    totalLeaksFlagged: 0,
    leakCounts: {
      'loose-preflop': 0,
      'tight-preflop': 0,
      'passive-preflop': 0,
      'neg-ev-call': 0,
      'tight-postflop-fold': 0,
      'missed-river-value': 0,
    },
    preflopLeaksByBucket: {
      early: 0,
      mid: 0,
      late: 0,
      blinds: 0,
    },
    notableHands: [],
    lastCompletedHand: null,
    pending: null,
  };
}

export function startPendingHandReview(
  prev: SessionReviewState,
  handCount: number,
  heroStartChips: number,
  heroImageBeforeHand: HeroImageSnapshot = buildHeroImageSnapshot(undefined)
): SessionReviewState {
  return {
    ...prev,
    pending: {
      handCount,
      heroStartChips,
      heroImageBeforeHand,
      decisionsEvaluated: 0,
      flags: [],
      decisionSnapshots: [],
      lastActionLogIndex: 0,
      bookmarked: false,
    },
  };
}

function buildActiveOpponentSnapshots(
  state: GameState,
  opponentRanges: Record<number, OpponentRangeEstimate>
): OpponentRangeSnapshot[] {
  const result: OpponentRangeSnapshot[] = [];
  for (const p of state.players) {
    if (p.isHero || !p.isActive) continue;
    const est = opponentRanges[p.id];
    const position = getSeatPosition(p.id, state.btnIndex);
    result.push({
      seatIndex: p.id,
      playerName: p.name.split(' ')[0],
      position,
      chips: p.chips,
      hasActedPreflop: Boolean(est?.hasActed),
      preflopLine: est?.preflopLine ?? `Yet to act (${position})`,
      percentOfHands: est?.percentOfHands ?? 100,
      estimatedCombos: est?.estimatedCombos ?? 1326,
      shorthandSummary: est?.shorthandSummary ?? 'Unfiltered (100%)',
    });
  }
  return result;
}

/**
 * Captures a complete, spoiler-free snapshot of a manual Hero decision (including
 * preflop targets / postflop range-weighted equity / estimated opponent ranges)
 * and detects any leak flag in a single pass.
 */
export function captureHeroDecisionSnapshot(params: {
  state: GameState;
  action: 'fold' | 'call' | 'raise';
  heroTargets: HeroPreflopTargets;
  opponentRanges: Record<number, OpponentRangeEstimate>;
  turnIndex: number;
  lastActionLogIndex: number;
}): HeroDecisionSnapshot | null {
  const { state, action, heroTargets, opponentRanges, turnIndex, lastActionLogIndex } = params;
  const hero = state.players[0];
  if (!hero || !hero.isActive || hero.holeCards.length !== 2) return null;
  if (state.currentStreet === 'showdown' || state.currentStreet === 'complete') return null;

  const street = state.currentStreet;
  const isSmallBetStreet = street === 'preflop' || street === 'flop';
  const betUnit: 4 | 8 = isSmallBetStreet ? 4 : 8;
  const betUnitLabel: 'SB' | 'BB' = isSmallBetStreet ? 'SB' : 'BB';
  const toCall = Math.max(0, state.currentBet - hero.currentStreetBet);
  const heroAction: HeroDecisionSnapshot['heroAction'] =
    action === 'fold'
      ? 'fold'
      : action === 'call'
        ? (toCall === 0 ? 'check' : 'call')
        : (state.currentBet === 0 ? 'bet' : 'raise');

  let heroAmountAdded = 0;
  if (action === 'call') {
    heroAmountAdded = Math.min(hero.chips, toCall);
  } else if (action === 'raise') {
    const raiseTotal = state.currentBet === 0 ? betUnit : state.currentBet + betUnit;
    heroAmountAdded = Math.min(hero.chips, Math.max(0, raiseTotal - hero.currentStreetBet));
  }

  const heroPos = getSeatPosition(0, state.btnIndex);
  const heroBucket = getPositionBucket(heroPos);
  const activeOpponents = buildActiveOpponentSnapshots(state, opponentRanges);
  const actionEventsDelta = state.actionLog.slice(lastActionLogIndex);

  let flag: DecisionFlag | null = null;
  let preflopMath: HeroDecisionSnapshot['preflopMath'];
  let postflopMath: HeroDecisionSnapshot['postflopMath'];

  // =========================================================================
  // PREFLOP EVALUATION
  // =========================================================================
  if (street === 'preflop') {
    const entered = new Set<number>();
    const raised = new Set<number>();
    let lastRaiserPos: PositionName | null = null;
    let numRaises = 0;

    for (const ev of state.actionLog) {
      if (ev.street !== 'preflop') continue;
      if (ev.action === 'raise' || ev.action === 'bet') {
        numRaises++;
        if (ev.seatIndex !== 0) {
          entered.add(ev.seatIndex);
          raised.add(ev.seatIndex);
          lastRaiserPos = ev.position;
        }
      } else if (ev.action === 'call' && ev.seatIndex !== 0) {
        entered.add(ev.seatIndex);
      }
    }

    let numLimpers = 0;
    for (const seat of entered) {
      if (!raised.has(seat)) numLimpers++;
    }

    const report = evaluatePreflopSpot({
      heroCards: hero.holeCards,
      position: heroPos,
      positionBucket: heroBucket,
      numLimpers,
      numRaises,
      raiserPosition: lastRaiserPos,
      potSize: state.pot,
      toCall,
      alreadyInvested: hero.currentStreetBet,
      heroTargets,
    });

    preflopMath = {
      handKey: report.handKey,
      spotLabel: report.spotLabel,
      basePercentile: report.basePercentile,
      contextPercentile: report.contextPercentile,
      effectiveTargetVpip: report.effectiveTargetVpip,
      effectiveTargetPfr: report.effectiveTargetPfr,
      verdict: report.verdict,
      recommendedAction: report.recommendedAction,
      reasonTags: [...report.reasonTags],
    };

    if ((action === 'call' || action === 'raise') && toCall > 0 && report.verdict === 'Too Loose') {
      const overBy = report.contextPercentile - report.effectiveTargetVpip;
      const isMajor = overBy >= 14 || (numRaises >= 1 && toCall >= 8);
      const verb = action === 'raise' ? 'Raised' : 'Called';
      const tags = report.reasonTags.length > 0 ? ` · ${report.reasonTags.join(', ')}` : '';
      flag = {
        street: 'preflop',
        category: 'loose-preflop',
        severity: isMajor ? 'major' : 'notable',
        heroAction,
        headline: `${verb} ${report.handKey} too loose (${report.spotLabel})`,
        detail: `Top ${report.contextPercentile.toFixed(1)}% vs ≤${report.effectiveTargetVpip}% play target${tags}`,
        potBefore: state.pot,
        toCall,
        boardAtDecision: [],
      };
    } else if (action === 'fold' && toCall > 0 && report.contextPercentile <= report.effectiveTargetVpip - 6.0) {
      const isMajor = report.contextPercentile <= report.effectiveTargetPfr;
      flag = {
        street: 'preflop',
        category: 'tight-preflop',
        severity: isMajor ? 'major' : 'notable',
        heroAction,
        headline: `Folded ${report.handKey} inside range (${report.spotLabel})`,
        detail: `Top ${report.contextPercentile.toFixed(1)}% vs ≤${report.effectiveTargetVpip}% play target (lean: ${report.recommendedAction})`,
        potBefore: state.pot,
        toCall,
        boardAtDecision: [],
      };
    } else if (
      action === 'call' &&
      toCall > 0 &&
      numRaises === 0 &&
      numLimpers === 0 &&
      heroPos !== 'SB' &&
      report.contextPercentile <= report.effectiveTargetPfr - 4.0
    ) {
      flag = {
        street: 'preflop',
        category: 'passive-preflop',
        severity: 'notable',
        heroAction,
        headline: `Open-limped ${report.handKey} from ${heroPos}`,
        detail: `Top ${report.contextPercentile.toFixed(1)}% sits well inside your ≤${report.effectiveTargetPfr}% PFR band`,
        potBefore: state.pot,
        toCall,
        boardAtDecision: [],
      };
    }
  } else if (state.communityCards.length >= 3) {
    // =========================================================================
    // POST-FLOP EVALUATION (Flop, Turn, River)
    // =========================================================================
    const activeRanges = state.players
      .filter(p => !p.isHero && p.isActive)
      .map(p => opponentRanges[p.id])
      .filter((r): r is OpponentRangeEstimate => Boolean(r));

    if (activeRanges.length > 0) {
      const eq = calculateRangeWeightedEquity(hero.holeCards, state.communityCards, activeRanges, 1000);
      const report = calculatePotOddsAndOuts(
        hero.holeCards,
        state.communityCards,
        state.pot,
        toCall,
        street,
        eq.equity
      );

      postflopMath = {
        equity: eq.equity,
        winPct: eq.winPct,
        tiePct: eq.tiePct,
        potInBets: report.potInBets,
        potOddsRatio: report.potOddsRatio,
        requiredEquity: report.requiredEquity,
        evEdge: report.evEdge,
        madeLabel: report.analysis.madeLabel,
        drawLabels: [...report.analysis.draws.drawLabels],
        boardTextureBadges: [...report.analysis.boardTexture.badges],
        cleanOuts: report.cleanOuts,
        dirtyOuts: report.dirtyOuts,
        nextCardHitPct: report.nextCardHitPct,
        byRiverHitPct: report.byRiverHitPct,
      };

      const streetCap = street.charAt(0).toUpperCase() + street.slice(1);

      if (action === 'call' && toCall > 0 && report.evEdge <= -6.0) {
        const isMajor = report.evEdge <= -12.0;
        flag = {
          street,
          category: 'neg-ev-call',
          severity: isMajor ? 'major' : 'notable',
          heroAction,
          headline: `Called $${toCall} on ${streetCap} (${report.evEdge.toFixed(1)}% edge)`,
          detail: `${eq.equity.toFixed(1)}% est. equity vs ${report.requiredEquity.toFixed(1)}% needed (${report.potOddsRatio.toFixed(1)}:1 odds) · ${report.analysis.madeLabel}`,
          potBefore: state.pot,
          toCall,
          boardAtDecision: [...state.communityCards],
        };
      } else if (action === 'fold' && toCall > 0 && report.evEdge >= 6.0) {
        const isMajor = report.evEdge >= 12.0;
        const drawSuffix =
          report.analysis.draws.drawLabels.length > 0
            ? ` + ${report.analysis.draws.drawLabels[0]}`
            : '';
        flag = {
          street,
          category: 'tight-postflop-fold',
          severity: isMajor ? 'major' : 'notable',
          heroAction,
          headline: `Folded +EV ${streetCap} spot (+${report.evEdge.toFixed(1)}% edge)`,
          detail: `${eq.equity.toFixed(1)}% est. equity vs ${report.requiredEquity.toFixed(1)}% needed (${report.potOddsRatio.toFixed(1)}:1) · ${report.analysis.madeLabel}${drawSuffix}`,
          potBefore: state.pot,
          toCall,
          boardAtDecision: [...state.communityCards],
        };
      } else if (street === 'river' && action === 'call' && state.raisesCount < 4 && eq.equity >= 80.0) {
        flag = {
          street: 'river',
          category: 'missed-river-value',
          severity: 'notable',
          heroAction,
          headline: `${toCall === 0 ? 'Checked back' : 'Flat-called'} River with ${eq.equity.toFixed(0)}% equity`,
          detail: `${report.analysis.madeLabel} vs ${activeRanges.length} opponent range${activeRanges.length === 1 ? '' : 's'} — strong value bet/raise spot`,
          potBefore: state.pot,
          toCall,
          boardAtDecision: [...state.communityCards],
        };
      }
    }
  }

  return {
    turnIndex,
    street,
    heroPosition: heroPos,
    heroCards: [...hero.holeCards],
    communityCards: [...state.communityCards],
    potBefore: state.pot,
    toCall,
    currentBet: state.currentBet,
    raisesCount: state.raisesCount,
    betUnit,
    betUnitLabel,
    actionEventsDelta,
    actionLogIndexAtDecision: state.actionLog.length,
    heroAction,
    heroAmountAdded,
    activeOpponents,
    preflopMath,
    postflopMath,
    flag,
  };
}

/**
 * Convenience wrapper returning only the DecisionFlag for a Hero decision.
 */
export function evaluateHeroDecision(params: {
  state: GameState;
  action: 'fold' | 'call' | 'raise';
  heroTargets: HeroPreflopTargets;
  opponentRanges: Record<number, OpponentRangeEstimate>;
}): DecisionFlag | null {
  const snap = captureHeroDecisionSnapshot({
    ...params,
    turnIndex: 1,
    lastActionLogIndex: 0,
  });
  return snap?.flag ?? null;
}

export function recordHeroDecisionSnapshot(
  prev: SessionReviewState,
  state: GameState,
  snapshot: HeroDecisionSnapshot | null,
  actionLogLengthAfterHeroAction: number
): SessionReviewState {
  const pending: PendingHandReview =
    prev.pending && prev.pending.handCount === state.handCount
      ? prev.pending
      : {
          handCount: state.handCount,
          heroStartChips: state.players[0].chips + state.players[0].totalHandBet,
          heroImageBeforeHand: buildHeroImageSnapshot(undefined),
          decisionsEvaluated: 0,
          flags: [],
          decisionSnapshots: [],
          lastActionLogIndex: 0,
          bookmarked: false,
        };

  return {
    ...prev,
    pending: {
      ...pending,
      decisionsEvaluated: pending.decisionsEvaluated + 1,
      flags: snapshot?.flag ? [...pending.flags, snapshot.flag] : pending.flags,
      decisionSnapshots: snapshot
        ? [...pending.decisionSnapshots, snapshot]
        : pending.decisionSnapshots,
      lastActionLogIndex: actionLogLengthAfterHeroAction,
    },
  };
}

function buildCompactActionSummary(state: GameState): string[] {
  const streets: BettingStreet[] = ['preflop', 'flop', 'turn', 'river'];
  const lines: string[] = [];

  for (const st of streets) {
    const evs = state.actionLog.filter(
      e => e.street === st && e.action !== 'sb' && e.action !== 'bb' && e.action !== 'fold'
    );
    if (evs.length === 0) continue;

    const actionsText = evs
      .map(e => {
        const who = e.seatIndex === 0 ? `Hero(${e.position})` : `${e.playerName.split(' ')[0]}(${e.position})`;
        if (e.action === 'check') return `${who} chk`;
        if (e.action === 'call') return `${who} call $${e.amount}`;
        if (e.action === 'bet') return `${who} bet $${e.amount}`;
        const targetBet = e.currentBetBefore - e.facingToCall + e.amount;
        return `${who} raise $${targetBet}`;
      })
      .join(' → ');

    let prefix = 'Pre';
    if (st === 'flop' && state.communityCards.length >= 3) {
      prefix = `Flop [${state.communityCards.slice(0, 3).map(cardToString).join(' ')}]`;
    } else if (st === 'turn' && state.communityCards.length >= 4) {
      prefix = `Turn [${cardToString(state.communityCards[3])}]`;
    } else if (st === 'river' && state.communityCards.length >= 5) {
      prefix = `River [${cardToString(state.communityCards[4])}]`;
    }

    lines.push(`${prefix}: ${actionsText}`);
  }

  if (state.winnerDescriptions.length > 0) {
    lines.push(`Result: ${state.winnerDescriptions.join(' | ')}`);
  }
  return lines;
}

/**
 * Rabbit-chases the remaining undealt streets to the river (following standard
 * burn-and-deal order from the remaining deck without mutating GameState) and
 * evaluates Hero + all villains on the full 5-card board so the Final Wrap-Up
 * review turn can walk through "what-if" scenarios whenever a hand ends early.
 */
function buildRabbitHuntData(
  completedState: GameState,
  decisionSnapshots: HeroDecisionSnapshot[]
): RabbitHuntData | undefined {
  const hero = completedState.players[0];
  if (!hero || hero.holeCards.length !== 2) return undefined;

  const actualBoardCount = completedState.communityCards.length;
  const fullBoard: Card[] = [...completedState.communityCards];
  const remainingDeck: Card[] = [...completedState.deck];

  // Mirror gameEngine.advanceStreet burn-and-deal order
  if (fullBoard.length === 0 && remainingDeck.length >= 4) {
    remainingDeck.pop(); // burn
    fullBoard.push(remainingDeck.pop()!, remainingDeck.pop()!, remainingDeck.pop()!);
  }
  if (fullBoard.length === 3 && remainingDeck.length >= 2) {
    remainingDeck.pop(); // burn
    fullBoard.push(remainingDeck.pop()!);
  }
  if (fullBoard.length === 4 && remainingDeck.length >= 2) {
    remainingDeck.pop(); // burn
    fullBoard.push(remainingDeck.pop()!);
  }
  // Safety fallback if deck state was non-standard
  while (fullBoard.length < 5 && remainingDeck.length > 0) {
    fullBoard.push(remainingDeck.pop()!);
  }

  if (fullBoard.length < 5) return undefined;

  const undealtBoardCards = fullBoard.slice(actualBoardCount);
  const heroEval = evaluate7CardHand(hero.holeCards, fullBoard);
  const winnerSet = new Set(completedState.winners);
  const sawFlopSet = new Set(completedState.sawFlopPlayerIds);
  const lastSnap =
    decisionSnapshots.length > 0
      ? decisionSnapshots[decisionSnapshots.length - 1]
      : null;
  const activeAtLastSnapSet = new Set<number>(
    lastSnap ? lastSnap.activeOpponents.map(o => o.seatIndex) : []
  );

  // Track fold street and voluntary pot entry per seat from actionLog
  const foldedStreetBySeat = new Map<number, BettingStreet>();
  const voluntaryPotSeats = new Set<number>();
  for (const ev of completedState.actionLog) {
    if (ev.action === 'fold') {
      foldedStreetBySeat.set(ev.seatIndex, ev.street);
    } else if (ev.action === 'call' || ev.action === 'bet' || ev.action === 'raise') {
      voluntaryPotSeats.add(ev.seatIndex);
    }
  }

  const villainEvals = new Map<number, number[]>();
  const villainHands: RabbitHuntPlayerRecord[] = [];

  for (const p of completedState.players) {
    if (p.isHero || p.holeCards.length !== 2) continue;
    const vEval = evaluate7CardHand(p.holeCards, fullBoard);
    villainEvals.set(p.id, vEval.score);

    const cmp = compareScores(vEval.score, heroEval.score);
    const vsHeroOnFullBoard: 'beats' | 'ties' | 'loses' =
      cmp > 0 ? 'beats' : cmp < 0 ? 'loses' : 'ties';

    villainHands.push({
      seatIndex: p.id,
      playerName: p.name.split(' ')[0],
      position: getSeatPosition(p.id, completedState.btnIndex),
      holeCards: [...p.holeCards],
      handNameOnFullBoard: vEval.name,
      foldedOnStreet: p.isActive ? null : (foldedStreetBySeat.get(p.id) ?? 'preflop'),
      voluntarilyEnteredPot: voluntaryPotSeats.has(p.id),
      sawFlop: sawFlopSet.has(p.id),
      activeAtHeroLastDecision: lastSnap ? activeAtLastSnapSet.has(p.id) : p.isActive,
      isActualWinner: winnerSet.has(p.id),
      vsHeroOnFullBoard,
    });
  }

  // Select key villains relevant for "what-if" review (actual winner, flop/pot contenders, or postflop opponents at Hero's last turn)
  let keyVillainSeats = villainHands
    .filter(
      v =>
        v.isActualWinner ||
        v.sawFlop ||
        v.voluntarilyEnteredPot ||
        (lastSnap !== null && lastSnap.street !== 'preflop' && v.activeAtHeroLastDecision)
    )
    .map(v => v.seatIndex);

  // Fallback for uncontested preflop steals (Hero opens and blinds fold): include players who posted blinds
  if (keyVillainSeats.length === 0) {
    keyVillainSeats = villainHands
      .filter(v => completedState.players[v.seatIndex].totalHandBet > 0)
      .map(v => v.seatIndex);
  }
  if (keyVillainSeats.length === 0) {
    keyVillainSeats = villainHands
      .filter(v => v.activeAtHeroLastDecision)
      .map(v => v.seatIndex);
  }

  // Determine hypothetical showdown winner(s) among Hero + keyVillainSeats on fullBoard
  const contenders: { seatIndex: number; score: number[] }[] = [
    { seatIndex: 0, score: heroEval.score },
  ];
  for (const seat of keyVillainSeats) {
    const sc = villainEvals.get(seat);
    if (sc) contenders.push({ seatIndex: seat, score: sc });
  }

  let bestScore = contenders[0].score;
  let hypotheticalWinnerSeats = [contenders[0].seatIndex];
  for (let i = 1; i < contenders.length; i++) {
    const cmp = compareScores(contenders[i].score, bestScore);
    if (cmp > 0) {
      bestScore = contenders[i].score;
      hypotheticalWinnerSeats = [contenders[i].seatIndex];
    } else if (cmp === 0) {
      hypotheticalWinnerSeats.push(contenders[i].seatIndex);
    }
  }

  return {
    endedEarly: !completedState.reachedShowdown || actualBoardCount < 5,
    heroFoldedEarly: !hero.isActive,
    actualBoardCount,
    undealtBoardCards,
    fullBoard,
    heroFinalHandName: heroEval.name,
    villainHands,
    keyVillainSeats,
    hypotheticalWinnerSeats,
  };
}

/**
 * Finalizes the current hand into SessionReviewState when `currentStreet === 'complete'`.
 * Idempotent for the same handCount.
 */
export function finalizeHandReview(
  prev: SessionReviewState,
  completedState: GameState
): SessionReviewState {
  if (completedState.currentStreet !== 'complete' || completedState.handCount === 0) {
    return prev;
  }
  if (prev.lastCompletedHand && prev.lastCompletedHand.handCount === completedState.handCount) {
    return prev;
  }

  const hero = completedState.players[0];
  const heroPos = getSeatPosition(0, completedState.btnIndex);
  const heroBucket = getPositionBucket(heroPos);
  const pending =
    prev.pending && prev.pending.handCount === completedState.handCount
      ? prev.pending
      : null;

  const heroWon = completedState.winners.includes(0);
  const heroNet = pending
    ? Math.round((hero.chips - pending.heroStartChips) * 100) / 100
    : heroWon
      ? Math.round((completedState.pot - completedState.rake - hero.totalHandBet) * 100) / 100
      : -hero.totalHandBet;

  const flags = pending?.flags ?? [];
  const decisionsEvaluated = pending?.decisionsEvaluated ?? 0;
  const decisionSnapshots = pending?.decisionSnapshots ?? [];
  const lastLogIdx = pending?.lastActionLogIndex ?? 0;
  const remainingActionEvents = completedState.actionLog.slice(lastLogIdx);
  const isBookmarked = pending?.bookmarked ?? false;
  const isBigPot =
    Math.abs(heroNet) >= 24 ||
    (completedState.pot >= 44 && hero.totalHandBet >= 16);

  const winnerSet = new Set(completedState.winners);
  const winnerSummaries = completedState.winners.map((wIdx, i) => {
    const wp = completedState.players[wIdx];
    const desc = completedState.winnerDescriptions[i] ?? '';
    const who = wIdx === 0 ? 'Hero' : wp.name.split(' ')[0];
    return desc ? `${who} (${desc})` : who;
  });

  const showdownHands: ShowdownPlayerRecord[] = completedState.reachedShowdown
    ? completedState.players
        .filter(p => p.isActive && p.showCards && p.holeCards.length === 2 && p.handEvaluation)
        .map(p => ({
          seatIndex: p.id,
          playerName: p.isHero ? 'Hero' : p.name.split(' ')[0],
          position: getSeatPosition(p.id, completedState.btnIndex),
          holeCards: [...p.holeCards],
          handName: p.handEvaluation!.name,
          isWinner: winnerSet.has(p.id),
        }))
    : [];

  const rabbitHunt = buildRabbitHuntData(completedState, decisionSnapshots);

  const reviewed: ReviewedHand = {
    handCount: completedState.handCount,
    heroPosition: heroPos,
    heroBucket,
    heroCards: [...hero.holeCards],
    heroImageBeforeHand: pending?.heroImageBeforeHand ?? buildHeroImageSnapshot(undefined),
    finalBoard: [...completedState.communityCards],
    finalPot: completedState.pot,
    rake: completedState.rake,
    heroInvested: hero.totalHandBet,
    heroNet,
    heroWon,
    reachedShowdown: completedState.reachedShowdown,
    heroHandName: hero.handEvaluation?.name,
    winnerSummaries,
    showdownHands,
    rabbitHunt,
    decisionsEvaluated,
    flags,
    decisionSnapshots,
    remainingActionEvents,
    isBigPot,
    isBookmarked,
    actionSummary: buildCompactActionSummary(completedState),
  };

  const nextLeakCounts = { ...prev.leakCounts };
  const nextPreflopByBucket = { ...prev.preflopLeaksByBucket };
  for (const f of flags) {
    nextLeakCounts[f.category] = (nextLeakCounts[f.category] ?? 0) + 1;
    if (f.street === 'preflop') {
      nextPreflopByBucket[heroBucket] = (nextPreflopByBucket[heroBucket] ?? 0) + 1;
    }
  }

  const isNotable = flags.length > 0 || isBigPot || isBookmarked;
  const nextNotable = isNotable
    ? [reviewed, ...prev.notableHands].slice(0, MAX_NOTABLE_HANDS)
    : prev.notableHands;

  return {
    totalDecisionsEvaluated: prev.totalDecisionsEvaluated + decisionsEvaluated,
    totalLeaksFlagged: prev.totalLeaksFlagged + flags.length,
    leakCounts: nextLeakCounts,
    preflopLeaksByBucket: nextPreflopByBucket,
    notableHands: nextNotable,
    lastCompletedHand: reviewed,
    pending: null,
  };
}

/**
 * Toggles manual bookmark on either the active hand, a hand already in `notableHands`,
 * or `lastCompletedHand` (promoting it into `notableHands` if not already there).
 */
export function toggleHandBookmark(
  prev: SessionReviewState,
  handCount: number
): SessionReviewState {
  if (prev.pending && prev.pending.handCount === handCount) {
    return {
      ...prev,
      pending: {
        ...prev.pending,
        bookmarked: !prev.pending.bookmarked,
      },
    };
  }

  const existingIdx = prev.notableHands.findIndex(h => h.handCount === handCount);
  if (existingIdx !== -1) {
    const existing = prev.notableHands[existingIdx];
    const toggled: ReviewedHand = { ...existing, isBookmarked: !existing.isBookmarked };
    const nextNotable = [...prev.notableHands];
    if (toggled.isBookmarked || toggled.flags.length > 0 || toggled.isBigPot) {
      nextNotable[existingIdx] = toggled;
    } else {
      nextNotable.splice(existingIdx, 1);
    }
    return {
      ...prev,
      notableHands: nextNotable,
      lastCompletedHand:
        prev.lastCompletedHand?.handCount === handCount ? toggled : prev.lastCompletedHand,
    };
  }

  if (prev.lastCompletedHand && prev.lastCompletedHand.handCount === handCount) {
    const promoted: ReviewedHand = { ...prev.lastCompletedHand, isBookmarked: true };
    return {
      ...prev,
      notableHands: [promoted, ...prev.notableHands].slice(0, MAX_NOTABLE_HANDS),
      lastCompletedHand: promoted,
    };
  }

  return prev;
}

export interface VpipDriftAlert {
  bucket: PositionBucket;
  label: string;
  actualVpip: number;
  targetVpip: number;
  handsDealt: number;
  direction: 'loose' | 'tight';
}

const BUCKET_NAMES: Record<PositionBucket, string> = {
  early: 'Early (UTG/UTG+1)',
  mid: 'Mid (MP1/MP2)',
  late: 'Late (CO/BTN)',
  blinds: 'Blinds (SB/BB)',
};

export function getPositionalVpipDriftAlerts(
  heroStats: HeroSessionStats,
  heroTargets: HeroPreflopTargets
): VpipDriftAlert[] {
  const alerts: VpipDriftAlert[] = [];
  const buckets: PositionBucket[] = ['early', 'mid', 'late', 'blinds'];
  for (const b of buckets) {
    const s = heroStats.byBucket[b];
    if (s.handsDealt < 8) continue;
    const actual = (s.vpipCount / s.handsDealt) * 100;
    const target = heroTargets[b].vpip;
    const diff = actual - target;
    if (Math.abs(diff) > 8) {
      alerts.push({
        bucket: b,
        label: BUCKET_NAMES[b],
        actualVpip: actual,
        targetVpip: target,
        handsDealt: s.handsDealt,
        direction: diff > 0 ? 'loose' : 'tight',
      });
    }
  }
  return alerts;
}
