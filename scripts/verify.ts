import type { Card } from '../src/poker/deck.ts';
import { createDeck, shuffleDeck } from '../src/poker/deck.ts';
import { evaluate7CardHand, evaluate7CardFast, compareScores } from '../src/poker/evaluator.ts';
import { analyzePostFlopHand } from '../src/poker/handAnalysis.ts';
import {
  STARTING_CHIPS,
  createInitialState,
  startHand,
  fastForwardHand,
  getSeatPosition,
} from '../src/poker/gameEngine.ts';
import {
  createEmptySessionMemory,
  recordCompletedHand,
  getPlayerObservedRates,
  syncSessionMemoryForTable,
} from '../src/poker/sessionMemory.ts';
import { AI_NAMES, AI_PROFILES, getPreflopActionProbabilities, getRandomAIProfile } from '../src/poker/ai.ts';
import type { AIProfile } from '../src/poker/ai.ts';
import { decidePostflop, evaluatePostflopSpot } from '../src/poker/postflopAI.ts';
import type { PostflopSpot } from '../src/poker/postflopAI.ts';
import {
  evaluatePreflopSpot,
  DEFAULT_PREFLOP_TARGETS,
} from '../src/poker/preflopModel.ts';
import { estimateOpponentPreflopRange } from '../src/poker/rangeEstimator.ts';
import { calculateRangeWeightedEquity } from '../src/poker/equity.ts';
import {
  createEmptySessionReview,
  buildHeroImageSnapshot,
  startPendingHandReview,
  captureHeroDecisionSnapshot,
  recordHeroDecisionSnapshot,
  evaluateHeroDecision,
  finalizeHandReview,
  toggleHandBookmark,
  applyHandLeaksToSessionReview,
} from '../src/poker/handReview.ts';
import {
  buildHandReviewSystemPrompt,
  buildDecisionTurnPrompt,
  buildFinalWrapUpPrompt,
  extractLLMLeakFlags,
  stripLeakTagsBlock,
  mergeDecisionFlags,
} from '../src/poker/llmReview.ts';
import { estimateAllOpponentRanges } from '../src/poker/rangeEstimator.ts';
import { DEFAULT_SIM_SETTINGS, sanitizeSimSettings } from '../src/poker/simSettings.ts';

function assert(cond: boolean, msg: string): void {
  if (!cond) throw new Error(`ASSERTION FAILED: ${msg}`);
}

// =========================================================================
// 1. Fast 7-Card Evaluator Equivalence & Speed Test (15,000 random hands + edge cases)
// =========================================================================
function testFastEvaluator(): void {
  const edgeHands: Card[][] = [
    // Two sets (double trips -> full house)
    [
      { rank: 14, suit: 'H' }, { rank: 14, suit: 'D' },
      { rank: 14, suit: 'C' }, { rank: 13, suit: 'S' }, { rank: 13, suit: 'H' }, { rank: 13, suit: 'D' }, { rank: 2, suit: 'C' },
    ],
    // Three pairs (3rd pair rank as kicker!)
    [
      { rank: 13, suit: 'H' }, { rank: 13, suit: 'D' },
      { rank: 10, suit: 'C' }, { rank: 10, suit: 'S' }, { rank: 12, suit: 'H' }, { rank: 12, suit: 'D' }, { rank: 2, suit: 'C' },
    ],
    // Quads + trips
    [
      { rank: 9, suit: 'H' }, { rank: 9, suit: 'D' },
      { rank: 9, suit: 'C' }, { rank: 9, suit: 'S' }, { rank: 14, suit: 'H' }, { rank: 14, suit: 'D' }, { rank: 14, suit: 'C' },
    ],
    // Wheel straight flush + higher flush card
    [
      { rank: 14, suit: 'S' }, { rank: 2, suit: 'S' },
      { rank: 3, suit: 'S' }, { rank: 4, suit: 'S' }, { rank: 5, suit: 'S' }, { rank: 13, suit: 'S' }, { rank: 12, suit: 'D' },
    ],
    // Royal flush
    [
      { rank: 14, suit: 'H' }, { rank: 13, suit: 'H' },
      { rank: 12, suit: 'H' }, { rank: 11, suit: 'H' }, { rank: 10, suit: 'H' }, { rank: 9, suit: 'H' }, { rank: 2, suit: 'C' },
    ],
  ];

  // Pairwise ordering check on edge hands
  for (let i = 0; i < edgeHands.length; i++) {
    for (let j = i + 1; j < edgeHands.length; j++) {
      const slowA = evaluate7CardHand(edgeHands[i].slice(0, 2), edgeHands[i].slice(2));
      const slowB = evaluate7CardHand(edgeHands[j].slice(0, 2), edgeHands[j].slice(2));
      const fastA = evaluate7CardFast(edgeHands[i].slice(0, 2), edgeHands[i].slice(2));
      const fastB = evaluate7CardFast(edgeHands[j].slice(0, 2), edgeHands[j].slice(2));
      const cmpSlow = Math.sign(compareScores(slowA.score, slowB.score));
      const cmpFast = Math.sign(fastA - fastB);
      assert(cmpSlow === cmpFast, `Edge hand ordering mismatch (${i} vs ${j}): slow=${cmpSlow}, fast=${cmpFast}`);
    }
  }

  // 15,000 random hand pairs equivalence check
  const trials = 15000;
  for (let i = 0; i < trials; i++) {
    const deck = shuffleDeck(createDeck());
    const board = deck.slice(0, 5);
    const hA = deck.slice(5, 7);
    const hB = deck.slice(7, 9);

    const slowA = evaluate7CardHand(hA, board);
    const slowB = evaluate7CardHand(hB, board);
    const fastA = evaluate7CardFast(hA, board);
    const fastB = evaluate7CardFast(hB, board);

    const cmpSlow = Math.sign(compareScores(slowA.score, slowB.score));
    const cmpFast = Math.sign(fastA - fastB);
    assert(cmpSlow === cmpFast, `Random hand mismatch at trial ${i}: ${slowA.name} vs ${slowB.name}`);
  }

  console.log(`[PASS] Fast 7-Card Evaluator: 100% equivalent across ${trials} random pairs + edge cases.`);
}

// =========================================================================
// 2. Hand Analysis Regression Tests
// =========================================================================
function testHandAnalysis(): void {
  // 2a. Board pair with Ace-high should NEVER be scored as Top Pair!
  const boardPair = analyzePostFlopHand(
    [{ rank: 14, suit: 'C' }, { rank: 9, suit: 'D' }],
    [
      { rank: 13, suit: 'S' }, { rank: 13, suit: 'D' },
      { rank: 7, suit: 'C' }, { rank: 3, suit: 'H' }, { rank: 2, suit: 'S' },
    ]
  );
  assert(boardPair.madeCategory === 'board-pair-only', `Expected board-pair-only, got ${boardPair.madeCategory}`);
  assert(!boardPair.usesHoleCardForMade, 'Board pair should have usesHoleCardForMade=false');
  assert(boardPair.combinedStrength < 12, `Board pair strength too high: ${boardPair.combinedStrength}`);

  // 2b. Set vs Trips distinction
  const setHand = analyzePostFlopHand(
    [{ rank: 8, suit: 'H' }, { rank: 8, suit: 'D' }],
    [{ rank: 13, suit: 'S' }, { rank: 8, suit: 'C' }, { rank: 3, suit: 'H' }]
  );
  const tripsHand = analyzePostFlopHand(
    [{ rank: 8, suit: 'H' }, { rank: 4, suit: 'D' }],
    [{ rank: 8, suit: 'S' }, { rank: 8, suit: 'C' }, { rank: 3, suit: 'H' }]
  );
  assert(setHand.madeCategory === 'set', `Expected set, got ${setHand.madeCategory}`);
  assert(tripsHand.madeCategory === 'trips', `Expected trips, got ${tripsHand.madeCategory}`);
  assert(setHand.madeStrength > tripsHand.madeStrength, 'Set should outscore weak-kicker trips');

  // 2c. Board-only 4-flush should NOT count as AI flush draw!
  const boardOnlyFlush = analyzePostFlopHand(
    [{ rank: 14, suit: 'C' }, { rank: 12, suit: 'D' }],
    [
      { rank: 2, suit: 'S' }, { rank: 5, suit: 'S' },
      { rank: 9, suit: 'S' }, { rank: 11, suit: 'S' },
    ]
  );
  assert(!boardOnlyFlush.draws.hasFlushDraw, 'Board-only 4-flush must NOT trigger hasFlushDraw');

  // 2d. Pair + Flush Draw combo draw gets both made + draw credit
  const pairPlusFD = analyzePostFlopHand(
    [{ rank: 14, suit: 'H' }, { rank: 10, suit: 'H' }],
    [{ rank: 10, suit: 'S' }, { rank: 7, suit: 'H' }, { rank: 2, suit: 'H' }]
  );
  assert(pairPlusFD.draws.hasFlushDraw && pairPlusFD.draws.isNutFlushDraw, 'Should detect Nut Flush Draw alongside Top Pair');
  assert(pairPlusFD.draws.isComboDraw, 'Pair + Nut FD should be a combo draw');
  assert(pairPlusFD.combinedStrength > pairPlusFD.madeStrength + 10, 'Combo draw should boost combinedStrength significantly');

  // 2e. River must zero out all draws
  const riverBustedFD = analyzePostFlopHand(
    [{ rank: 14, suit: 'H' }, { rank: 10, suit: 'H' }],
    [
      { rank: 2, suit: 'H' }, { rank: 7, suit: 'H' },
      { rank: 13, suit: 'S' }, { rank: 4, suit: 'C' }, { rank: 9, suit: 'D' },
    ]
  );
  assert(!riverBustedFD.draws.hasFlushDraw && riverBustedFD.draws.totalOuts === 0 && riverBustedFD.draws.drawStrengthBonus === 0,
    'River must have zero draws and zero draw bonus');

  console.log('[PASS] Hand Analysis Regression Tests: board pair, set vs trips, board-only draws, combo draws, river zeroing.');
}

// =========================================================================
// 3. Dynamic Preflop Model Sanity Checks
// =========================================================================
function testPreflopModel(): void {
  // QTo in CO unopened vs facing UTG raise
  const qtoCards: Card[] = [{ rank: 12, suit: 'S' }, { rank: 10, suit: 'H' }];
  const qtoUnopened = evaluatePreflopSpot({
    heroCards: qtoCards,
    position: 'CO',
    positionBucket: 'late',
    numLimpers: 0,
    numRaises: 0,
    raiserPosition: null,
    potSize: 6,
    toCall: 4,
    alreadyInvested: 0,
    heroTargets: DEFAULT_PREFLOP_TARGETS,
  });
  const qtoVsUtgRaise = evaluatePreflopSpot({
    heroCards: qtoCards,
    position: 'CO',
    positionBucket: 'late',
    numLimpers: 0,
    numRaises: 1,
    raiserPosition: 'UTG',
    potSize: 14,
    toCall: 8,
    alreadyInvested: 0,
    heroTargets: DEFAULT_PREFLOP_TARGETS,
  });
  assert(qtoUnopened.verdict === 'In Range', `QTo CO unopened should be In Range (got ${qtoUnopened.verdict}, pct=${qtoUnopened.contextPercentile.toFixed(1)}%)`);
  assert(qtoVsUtgRaise.verdict === 'Too Loose', `QTo CO vs UTG raise should be Too Loose (got ${qtoVsUtgRaise.verdict}, pct=${qtoVsUtgRaise.contextPercentile.toFixed(1)}%)`);

  // 76s unopened vs 3 limpers -> strong multi-way boost
  const s76Cards: Card[] = [{ rank: 7, suit: 'H' }, { rank: 6, suit: 'H' }];
  const s76Unopened = evaluatePreflopSpot({
    heroCards: s76Cards,
    position: 'MP2',
    positionBucket: 'mid',
    numLimpers: 0,
    numRaises: 0,
    raiserPosition: null,
    potSize: 6,
    toCall: 4,
    alreadyInvested: 0,
    heroTargets: DEFAULT_PREFLOP_TARGETS,
  });
  const s76MultiWay = evaluatePreflopSpot({
    heroCards: s76Cards,
    position: 'MP2',
    positionBucket: 'mid',
    numLimpers: 3,
    numRaises: 0,
    raiserPosition: null,
    potSize: 18,
    toCall: 4,
    alreadyInvested: 0,
    heroTargets: DEFAULT_PREFLOP_TARGETS,
  });
  assert(s76MultiWay.contextPercentile < s76Unopened.contextPercentile - 8,
    `76s should gain significant percentile boost with 3 limpers (unopened=${s76Unopened.contextPercentile.toFixed(1)}%, 3 limpers=${s76MultiWay.contextPercentile.toFixed(1)}%)`);

  console.log(
    `[PASS] Dynamic Preflop Model: QTo CO unopened=${qtoUnopened.contextPercentile.toFixed(1)}% (${qtoUnopened.verdict}) vs UTG raise=${qtoVsUtgRaise.contextPercentile.toFixed(1)}% (${qtoVsUtgRaise.verdict}); 76s unopened=${s76Unopened.contextPercentile.toFixed(1)}% → 3 limpers=${s76MultiWay.contextPercentile.toFixed(1)}%.`
  );
}

// =========================================================================
// 4. Range Estimator & Monte Carlo Equity Speed Test
// =========================================================================
function testRangeAndEquity(): void {
  let state = createInitialState();
  // Assign known profiles so we can test range estimation cleanly
  state.players[1].profile = AI_PROFILES[0]; // TAG
  state.players[2].profile = AI_PROFILES[2]; // LP
  state.players[3].profile = AI_PROFILES[3]; // NIT
  state = startHand(state);

  // Build synthetic range estimates against 3 active opponents on a flop
  const heroCards: Card[] = [{ rank: 14, suit: 'S' }, { rank: 13, suit: 'S' }];
  const board: Card[] = [{ rank: 14, suit: 'H' }, { rank: 7, suit: 'S' }, { rank: 2, suit: 'S' }];
  const ranges = [1, 2, 3].map(id =>
    estimateOpponentPreflopRange(state.players[id], state.btnIndex, state.actionLog, [...heroCards, ...board])
  );

  const eq = calculateRangeWeightedEquity(heroCards, board, ranges, 1500);
  assert(eq.equity > 70 && eq.equity < 99, `AKs with TPTK + NFD vs 3 ranges should have high equity, got ${eq.equity.toFixed(1)}%`);
  assert(eq.elapsedMs < 50, `1500 Monte Carlo trials took ${eq.elapsedMs}ms (expected <50ms)`);
  console.log(`[PASS] Range-Weighted Equity: TPTK+NFD vs 3 ranges = ${eq.equity.toFixed(1)}% in ${eq.elapsedMs}ms (1500 trials).`);
}

// =========================================================================
// 5. Full Multi-Street Simulation (2,000 hands through real GameEngine)
// =========================================================================
function testFullSimulation(): void {
  const numHands = 2000;
  let state = createInitialState();

  // Seat all 6 archetypes cleanly (TAG, STANDARD, TP, LP, LAG, NIT)
  const archetypeRoster = [
    AI_PROFILES[0], // Seat 0 (sim hero as TAG)
    AI_PROFILES[6], // Seat 1 TP (Tight-Passive / Weak-Tight)
    AI_PROFILES[5], // Seat 2 STANDARD
    AI_PROFILES[5], // Seat 3 STANDARD
    AI_PROFILES[2], // Seat 4 LP (Calling Station)
    AI_PROFILES[2], // Seat 5 LP
    AI_PROFILES[1], // Seat 6 LAG
    AI_PROFILES[3], // Seat 7 NIT
  ];
  state.players = state.players.map((p, idx) => ({
    ...p,
    isHero: false, // Let engine drive all 8 seats in simulation
    profile: archetypeRoster[idx],
    style: archetypeRoster[idx].style,
  }));

  let memory = syncSessionMemoryForTable(createEmptySessionMemory(), state.players);
  let totalFlopPlayers = 0;
  let flopsDealt = 0;
  let epLimpReraises = 0;

  for (let h = 0; h < numHands; h++) {
    // Keep the fixed benchmark seats topped up so archetype measurements stay isolated
    state = {
      ...state,
      players: state.players.map(p => (p.chips <= 0 ? { ...p, chips: STARTING_CHIPS } : p)),
    };
    state = startHand(state);
    state = fastForwardHand(state, 1.0, memory);
    assert(state.currentStreet === 'complete', `Hand #${h + 1} failed to complete!`);
    if (state.sawFlopPlayerIds.length > 0) {
      flopsDealt++;
      totalFlopPlayers += state.sawFlopPlayerIds.length;
    }

    // Count genuine EP limp-reraises (UTG/UTG+1 limped unopened, then 3-bet when raised behind)
    for (const p of state.players) {
      const pos = getSeatPosition(p.id, state.btnIndex);
      if (pos !== 'UTG' && pos !== 'UTG+1') continue;
      const preEvs = state.actionLog.filter(e => e.street === 'preflop' && e.seatIndex === p.id);
      if (
        preEvs.length >= 2 &&
        preEvs[0].action === 'call' &&
        preEvs[0].raisesCountBefore === 0 &&
        preEvs.some((e, i) => i > 0 && e.action === 'raise' && e.raisesCountBefore >= 1)
      ) {
        epLimpReraises++;
      }
    }

    memory = recordCompletedHand(memory, state);
  }

  const avgPlayersPerFlop = flopsDealt > 0 ? totalFlopPlayers / flopsDealt : 0;
  console.log(`\n=== Full-Street 4/8 Limit Simulation (${numHands} hands) ===`);
  console.log(`Flops dealt: ${flopsDealt}/${numHands} | Avg players per flop: ${avgPlayersPerFlop.toFixed(2)} | EP Limp-Reraises: ${epLimpReraises} (${((epLimpReraises / numHands) * 100).toFixed(2)}% of hands)`);

  const byStyle = new Map<string, { vpip: number; pfr: number; af: number; foldToBet: number; wtsd: number; count: number }>();
  for (const p of state.players) {
    const rates = getPlayerObservedRates(memory.byPlayer[p.id]);
    const entry = byStyle.get(p.profile.style) ?? { vpip: 0, pfr: 0, af: 0, foldToBet: 0, wtsd: 0, count: 0 };
    entry.vpip += rates.vpip;
    entry.pfr += rates.pfr;
    entry.af += rates.af;
    entry.foldToBet += rates.foldToBet;
    entry.wtsd += rates.wtsd;
    entry.count++;
    byStyle.set(p.profile.style, entry);
  }

  for (const [style, agg] of byStyle.entries()) {
    console.log(
      `  ${style.padEnd(9)} | VPIP: ${((agg.vpip / agg.count) * 100).toFixed(1).padStart(5)}%` +
      ` | PFR: ${((agg.pfr / agg.count) * 100).toFixed(1).padStart(5)}%` +
      ` | AF: ${(agg.af / agg.count).toFixed(2).padStart(4)}` +
      ` | FoldToBet: ${((agg.foldToBet / agg.count) * 100).toFixed(1).padStart(5)}%` +
      ` | WTSD: ${((agg.wtsd / agg.count) * 100).toFixed(1).padStart(5)}%`
    );
  }

  assert(avgPlayersPerFlop >= 2.8 && avgPlayersPerFlop <= 5.2,
    `Avg players per flop (${avgPlayersPerFlop.toFixed(2)}) outside target 4/8 Limit range (2.8–5.2)`);

  const nit = byStyle.get('NIT')!;
  const tag = byStyle.get('TAG')!;
  const tp = byStyle.get('TP')!;
  const lp = byStyle.get('LP')!;
  const lag = byStyle.get('LAG')!;

  assert(nit.vpip / nit.count < tag.vpip / tag.count, 'NIT should be tighter than TAG');
  assert(tag.vpip / tag.count < lp.vpip / lp.count, 'TAG should be tighter than LP');
  assert(tp.vpip / tp.count < lp.vpip / lp.count, 'TP should be tighter than LP');
  assert(tp.af / tp.count < tag.af / tag.count, 'TP should be more passive than TAG');
  assert(tp.pfr / tp.count < tag.pfr / tag.count, 'TP should raise preflop less than TAG');
  assert(lp.af / lp.count < tag.af / tag.count, 'LP Calling Station should have lower AF than TAG');
  assert(lp.wtsd / lp.count > tag.wtsd / tag.count, 'LP Calling Station should have higher WTSD than TAG');
  assert(lag.pfr / lag.count > tag.pfr / tag.count, 'LAG should have higher PFR than TAG');
  assert(getSeatPosition(0, 0) === 'BTN', 'Seat 0 with btn 0 should be BTN');
  assert(epLimpReraises <= 40, `EP limp-reraises (${epLimpReraises}) should stay rare (<2% of hands)`);

  console.log('[PASS] Full-Street Simulation verified realistic 4/8 Limit dynamics & archetype separation!');
}

// =========================================================================
// 6. Loose Preflop Quirks, Rare EP Limp-Reraises & Session Review Checks
// =========================================================================
function testLoosePreflopAndReview(): void {
  const suitedLP: AIProfile = { ...AI_PROFILES[2], preflopQuirk: 'suited-lover' };
  const paintLP: AIProfile = { ...AI_PROFILES[2], preflopQuirk: 'paint-chaser' };
  const wildLAG: AIProfile = { ...AI_PROFILES[1], preflopQuirk: 'wild-card' };
  const tag: AIProfile = { ...AI_PROFILES[0], preflopQuirk: 'balanced' };
  const nit: AIProfile = { ...AI_PROFILES[3], preflopQuirk: 'balanced' };

  const q2s: Card[] = [{ rank: 12, suit: 'S' }, { rank: 2, suit: 'S' }];
  const k4o: Card[] = [{ rank: 13, suit: 'H' }, { rank: 4, suit: 'C' }];
  const junk93o: Card[] = [{ rank: 9, suit: 'D' }, { rank: 3, suit: 'S' }];
  const aa: Card[] = [{ rank: 14, suit: 'S' }, { rank: 14, suit: 'H' }];

  const baseSpot = {
    seatIndex: 5,
    btnIndex: 0,
    toCall: 4,
    raisesCount: 0,
    potSize: 10,
    limpersBefore: 1,
    playersEnteredBefore: 1,
  };

  // Suited-lover prefers Q2s over K4o; paint-chaser prefers K4o over Q2s
  const suitedOnQ2s = 1 - getPreflopActionProbabilities({ ...baseSpot, profile: suitedLP, holeCards: q2s }).fold;
  const suitedOnK4o = 1 - getPreflopActionProbabilities({ ...baseSpot, profile: suitedLP, holeCards: k4o }).fold;
  const paintOnQ2s = 1 - getPreflopActionProbabilities({ ...baseSpot, profile: paintLP, holeCards: q2s }).fold;
  const paintOnK4o = 1 - getPreflopActionProbabilities({ ...baseSpot, profile: paintLP, holeCards: k4o }).fold;

  assert(suitedOnQ2s > suitedOnK4o + 0.15, `Suited-lover should strongly prefer Q2s (${suitedOnQ2s.toFixed(2)}) over K4o (${suitedOnK4o.toFixed(2)})`);
  assert(paintOnK4o > suitedOnK4o + 0.10, `Paint-chaser should play K4o (${paintOnK4o.toFixed(2)}) much wider than suited-lover (${suitedOnK4o.toFixed(2)})`);
  assert(paintOnQ2s < suitedOnQ2s, `Suited-lover should play Q2s wider than paint-chaser`);

  // Wild loose player has non-trivial random limp rate on 93o, while Nit folds ~100%
  const wildJunk = 1 - getPreflopActionProbabilities({ ...baseSpot, profile: wildLAG, holeCards: junk93o }).fold;
  const nitJunk = 1 - getPreflopActionProbabilities({ ...baseSpot, profile: nit, holeCards: junk93o }).fold;
  assert(wildJunk >= 0.10, `Wild LAG should occasionally sneak in with 93o (got ${(wildJunk * 100).toFixed(1)}%)`);
  assert(nitJunk < 0.01, `NIT should fold 93o almost 100% (got ${(nitJunk * 100).toFixed(1)}%)`);

  // Rare EP limp-reraise with AA from UTG (seat 3 when btn is 0)
  const utgOpenAA = getPreflopActionProbabilities({
    profile: tag,
    holeCards: aa,
    seatIndex: 3,
    btnIndex: 0,
    toCall: 4,
    raisesCount: 0,
    potSize: 6,
    limpersBefore: 0,
    playersEnteredBefore: 0,
  });
  assert(utgOpenAA.call >= 0.15 && utgOpenAA.call <= 0.28, `UTG AA trap-limp rate should be ~20% (got ${(utgOpenAA.call * 100).toFixed(1)}%)`);

  const utgSpringAA = getPreflopActionProbabilities({
    profile: tag,
    holeCards: aa,
    seatIndex: 3,
    btnIndex: 0,
    toCall: 4,
    raisesCount: 1,
    potSize: 18,
    limpersBefore: 0,
    playersEnteredBefore: 2,
    alreadyRaisedPreflop: false,
    alreadyInvested: 4,
  });
  assert(utgSpringAA.raise >= 0.85, `UTG AA after limping & facing a raise should 3-bet >=85% (got ${(utgSpringAA.raise * 100).toFixed(1)}%)`);

  // Position-inelastic players open much the same range from UTG and the button
  const positionSwing = (profile: AIProfile) => {
    const open = (seatIndex: number) => 1 - getPreflopActionProbabilities({
      profile, holeCards: k4o, seatIndex, btnIndex: 0, toCall: 4, raisesCount: 0,
      potSize: 6, limpersBefore: 0, playersEnteredBefore: 0,
    }).fold;
    return open(0) - open(3);
  };
  const elastic: AIProfile = { ...AI_PROFILES[5] };
  const inelastic: AIProfile = { ...elastic, positionInelastic: true };
  assert(
    positionSwing(inelastic) < positionSwing(elastic) * 0.4,
    `Inelastic BTN-UTG swing (${positionSwing(inelastic).toFixed(2)}) should be far below elastic (${positionSwing(elastic).toFixed(2)})`
  );

  // Hand Review flagging check
  let st = createInitialState(0);
  st = startHand(st);
  st.players[0].holeCards = [{ rank: 9, suit: 'S' }, { rank: 3, suit: 'H' }];
  st.currentBet = 8;
  st.raisesCount = 1;
  st.actionLog.push({
    seatIndex: 3,
    playerName: 'Test',
    position: 'UTG',
    street: 'preflop',
    action: 'raise',
    amount: 8,
    potBefore: 6,
    currentBetBefore: 4,
    raisesCountBefore: 0,
    raisesCountAfter: 1,
    facingToCall: 4,
    isCheckRaise: false,
    isDonkBet: false,
    limpersBefore: 0,
    activePlayersBefore: 8,
    playersEnteredBefore: 0,
  });
  // Rule-based leak flagging is intentionally disabled (leaks are classified by LLM review only)
  const ruleFlag = evaluateHeroDecision({
    state: st,
    action: 'call',
    heroTargets: DEFAULT_PREFLOP_TARGETS,
    opponentRanges: {},
  });
  assert(ruleFlag === null, `Rule-based leak flagging should be disabled (got ${ruleFlag?.category})`);

  // Bookmark promotion check (Hero folds, fast-forward completes the hand, then bookmark promotes it)
  st.players[0].isActive = false;
  const completed = fastForwardHand(st, 1.0);
  assert(completed.currentStreet === 'complete', 'Fast-forward after Hero fold should complete hand');
  let rev = createEmptySessionReview();
  rev = finalizeHandReview(rev, completed);
  rev = toggleHandBookmark(rev, completed.handCount);
  assert(rev.notableHands.some(h => h.handCount === completed.handCount && h.isBookmarked), 'Bookmarking lastCompletedHand should add it to notableHands');

  // Multi-turn LLM review prompt & spoiler-free snapshot verification
  let llmSt = createInitialState(0);
  llmSt = startHand(llmSt);
  llmSt.players[0].holeCards = [{ rank: 14, suit: 'S' }, { rank: 13, suit: 'C' }];
  const preRanges = estimateAllOpponentRanges(llmSt);
  const snap1 = captureHeroDecisionSnapshot({
    state: llmSt,
    action: 'raise',
    heroTargets: DEFAULT_PREFLOP_TARGETS,
    opponentRanges: preRanges,
    turnIndex: 1,
    lastActionLogIndex: 0,
  });
  assert(snap1 !== null && snap1.street === 'preflop', 'Should capture Turn 1 preflop snapshot');

  // Simulate advancing to flop with 2 active opponents
  llmSt.currentStreet = 'flop';
  llmSt.communityCards = [
    { rank: 14, suit: 'H' },
    { rank: 8, suit: 'C' },
    { rank: 3, suit: 'D' },
  ];
  llmSt.pot = 26;
  llmSt.currentBet = 4;
  llmSt.raisesCount = 1;
  llmSt.players[1].isActive = true;
  llmSt.players[2].isActive = true;
  for (let i = 3; i < 8; i++) llmSt.players[i].isActive = false;
  const flopRanges = estimateAllOpponentRanges(llmSt);
  const snap2 = captureHeroDecisionSnapshot({
    state: llmSt,
    action: 'raise',
    heroTargets: DEFAULT_PREFLOP_TARGETS,
    opponentRanges: flopRanges,
    turnIndex: 2,
    lastActionLogIndex: snap1!.actionLogIndexAtDecision,
  });
  assert(snap2 !== null && snap2.street === 'flop' && snap2.postflopMath !== undefined, 'Should capture Turn 2 flop snapshot with postflop math');

  const mockHeroImage = buildHeroImageSnapshot({
    playerId: 0,
    handsDealt: 25,
    vpipCount: 6,
    pfrCount: 4,
    threeBetCount: 1,
    postFlopBetsRaises: 14,
    postFlopCalls: 7,
    facedBetCount: 10,
    foldedToBetCount: 4,
    sawFlopCount: 8,
    wentToShowdownCount: 4,
    wonAtShowdownCount: 3,
    recentShowdowns: [],
  });
  let llmRev = createEmptySessionReview();
  llmRev = startPendingHandReview(llmRev, llmSt.handCount, STARTING_CHIPS, mockHeroImage);
  llmRev = recordHeroDecisionSnapshot(llmRev, llmSt, snap1, snap1!.actionLogIndexAtDecision);
  llmRev = recordHeroDecisionSnapshot(llmRev, llmSt, snap2, llmSt.actionLog.length);
  llmSt.players[0].isActive = false;
  const llmDone = fastForwardHand(llmSt, 1.0);
  llmRev = finalizeHandReview(llmRev, llmDone);
  const reviewedHand = llmRev.lastCompletedHand!;

  const sysPrompt = buildHandReviewSystemPrompt(reviewedHand);
  assert(
    sysPrompt.includes('$4/$8 Fixed-Limit') &&
    sysPrompt.includes('After 25 prior hands') &&
    sysPrompt.includes('VPIP ~24%') &&
    sysPrompt.includes('Postflop AF ~2.00') &&
    sysPrompt.includes('tight-postflop-fold') &&
    sysPrompt.includes('poor-postflop-bet-raise') &&
    sysPrompt.includes('passive-postflop') &&
    sysPrompt.includes('neg-ev-bluff') &&
    sysPrompt.includes('leak-tags'),
    'System prompt should include 4/8 Limit rules, Hero session image, and full LLM leak taxonomy'
  );

  const turn1Blind = buildDecisionTurnPrompt({ hand: reviewedHand, snapshot: snap1!, blindMode: true });
  assert(!turn1Blind.includes('Board:') && turn1Blind.includes('Blind Spot Analysis'), 'Turn 1 blind prompt must have no flop spoilers and hide Hero action');

  const turn2Blind = buildDecisionTurnPrompt({ hand: reviewedHand, snapshot: snap2!, blindMode: true, prevSnapshot: snap1! });
  assert(turn2Blind.includes('Resolution of Turn 1') && turn2Blind.includes('Estimated Preflop Ranges') && turn2Blind.includes('Quantitative Spot Context (Postflop Math)'),
    'Turn 2 flop prompt should reveal Turn 1 action and include opponent ranges + postflop context');

  const turn2Jump = buildDecisionTurnPrompt({
    hand: reviewedHand,
    snapshot: snap2!,
    blindMode: false,
    skippedSnapshots: [snap1!],
  });
  assert(
    turn2Jump.includes('Fast-forwarded directly to Turn 2') &&
    turn2Jump.includes('Prior Action Recap (Skipped Turns)') &&
    turn2Jump.includes('Estimated Preflop Ranges') &&
    turn2Jump.includes('leak-tags'),
    'Fast-forwarding to Turn 2 should recap skipped Turn 1 action, include flop opponent ranges, and request leak-tags'
  );

  const wrapPrompt = buildFinalWrapUpPrompt(reviewedHand, true);
  assert(wrapPrompt.includes('Final Outcome & Wrap-Up') && wrapPrompt.includes('leak-tags'), 'Final wrap-up prompt should summarize hand outcome and request leak-tags');

  // Verify LLM leak tag extraction, allow-list filtering, stripping, merging & session state sync
  const mockLlmReply = [
    'Good analysis prose here.',
    '',
    '```leak-tags',
    JSON.stringify([
      {
        street: 'flop',
        category: 'neg-ev-call',
        severity: 'major',
        headline: 'Called flop raise without odds',
        detail: 'Villain raised into 3 players narrowing range to two pair+.',
      },
      {
        street: 'turn',
        category: 'poor-postflop-bet-raise',
        severity: 'major',
        headline: 'Raised turn into strong villain range',
        detail: 'Raising isolates Hero against two pair+ and folds out worse.',
      },
      {
        street: 'turn',
        category: 'not-a-real-category',
        severity: 'major',
        headline: 'Should be rejected',
        detail: 'Invalid taxonomy key',
      },
    ]),
    '```',
  ].join('\n');

  const extracted = extractLLMLeakFlags(mockLlmReply, reviewedHand);
  assert(extracted.found && extracted.flags.length === 2, `Expected 2 valid LLM leak flags, got ${extracted.flags.length}`);
  assert(extracted.flags[0].category === 'neg-ev-call' && extracted.flags[0].severity === 'major' && extracted.flags[0].source === 'llm', 'Extracted LLM leak flag metadata mismatch');
  assert(extracted.flags[1].category === 'poor-postflop-bet-raise' && extracted.flags[1].street === 'turn', 'Expected poor-postflop-bet-raise flag on turn');
  assert(!stripLeakTagsBlock(mockLlmReply).includes('leak-tags'), 'stripLeakTagsBlock must remove fenced leak-tags JSON');

  const mergedFlags = mergeDecisionFlags(extracted.flags, [
    { ...extracted.flags[0], severity: 'notable' },
    { ...extracted.flags[0], street: 'river', category: 'missed-river-value', severity: 'notable' },
  ]);
  assert(mergedFlags.length === 3, `Expected 3 merged flags, got ${mergedFlags.length}`);

  const syncedReview = applyHandLeaksToSessionReview(llmRev, reviewedHand, extracted.flags);
  assert(
    syncedReview.totalLeaksFlagged === 2 &&
    syncedReview.leakCounts['neg-ev-call'] === 1 &&
    syncedReview.leakCounts['poor-postflop-bet-raise'] === 1,
    'applyHandLeaksToSessionReview should update aggregate leak counts'
  );
  assert(syncedReview.notableHands.some(h => h.handCount === reviewedHand.handCount && h.flags.length === 2), 'Hand with LLM leaks should be promoted to notableHands');

  const clearedReview = applyHandLeaksToSessionReview(syncedReview, reviewedHand, []);
  assert(
    clearedReview.totalLeaksFlagged === 0 &&
    clearedReview.leakCounts['neg-ev-call'] === 0 &&
    clearedReview.leakCounts['poor-postflop-bet-raise'] === 0,
    'Clearing LLM leaks should reset aggregate counts cleanly'
  );

  console.log(`[PASS] Loose Preflop Quirks, Rare EP Limp-Reraises (UTG AA trap ${(utgOpenAA.call * 100).toFixed(0)}% → 3-bet ${(utgSpringAA.raise * 100).toFixed(0)}%), Session Review & Multi-Turn LLM Prompts verified.`);
}

// =========================================================================
// 7. Random Hero Starting Position & Sim Settings Sanitization Checks
// =========================================================================
function testRandomStartAndSettings(): void {
  const seenBtn = new Set<number>();
  for (let i = 0; i < 200; i++) {
    const s = createInitialState();
    assert(Number.isInteger(s.btnIndex) && s.btnIndex >= 0 && s.btnIndex < 8, `Invalid btnIndex: ${s.btnIndex}`);
    assert(s.sbIndex === (s.btnIndex + 1) % 8, 'sbIndex must follow btnIndex');
    assert(s.bbIndex === (s.btnIndex + 2) % 8, 'bbIndex must follow sbIndex');
    seenBtn.add(s.btnIndex);
  }
  assert(seenBtn.size === 8, `Expected all 8 random starting positions over 200 draws, saw ${seenBtn.size}`);

  const clean = sanitizeSimSettings({
    speed: 350,
    historyAwarenessScale: 1.25,
    autoFastForwardOnFold: true,
    autoNextHand: true,
    autoNextHandDelayMs: 1500,
    autoPlayHero: false,
    debugMode: true,
    sidebarCollapsed: true,
  });
  assert(clean.speed === 350 && clean.historyAwarenessScale === 1.25, 'Valid numeric settings should be preserved');
  assert(clean.autoNextHand && clean.autoNextHandDelayMs === 1500 && clean.autoFastForwardOnFold, 'Valid auto settings should be preserved');

  const clamped = sanitizeSimSettings({
    speed: 99999,
    historyAwarenessScale: -5,
    autoNextHand: 'yes',
    autoNextHandDelayMs: Number.NaN,
    debugMode: 1,
  });
  assert(clamped.speed === 2000, `Expected clamped speed=2000, got ${clamped.speed}`);
  assert(clamped.historyAwarenessScale === 0, `Expected clamped historyAwarenessScale=0, got ${clamped.historyAwarenessScale}`);
  assert(clamped.autoNextHand === DEFAULT_SIM_SETTINGS.autoNextHand, 'Non-boolean autoNextHand should fall back to default');
  assert(clamped.autoNextHandDelayMs === DEFAULT_SIM_SETTINGS.autoNextHandDelayMs, 'NaN delay should fall back to default');
  assert(clamped.debugMode === DEFAULT_SIM_SETTINGS.debugMode, 'Non-boolean debugMode should fall back to default');

  console.log('[PASS] Random Hero starting position (8/8 seats covered) & SimSettings validation verified.');
}

// =========================================================================
// 8. Bot Rationality: no limp-folding, sane postflop decisions
// =========================================================================
function testBotRationality(): void {
  const parse = (text: string): Card[] => text.split(' ').map(t => ({
    rank: ('23456789TJQKA'.indexOf(t[0]) + 2) as Card['rank'],
    suit: t[1].toUpperCase() as Card['suit'],
  }));

  // Limped UTG, raised behind, $4 to call into $26: folding is a rare lapse for every archetype
  for (const profile of AI_PROFILES) {
    for (const hand of ['As 4d', 'Ts Kd', '6h 4h', 'Kd 6s']) {
      const { fold } = getPreflopActionProbabilities({
        profile, holeCards: parse(hand), seatIndex: 3, btnIndex: 0, toCall: 4, raisesCount: 1,
        potSize: 26, limpersBefore: 1, playersEnteredBefore: 2, alreadyInvested: 4,
      });
      assert(fold <= 0.06, `${profile.name} limp-folds ${hand} ${(fold * 100).toFixed(0)}% of the time`);
    }
  }

  // Heads-up in position: villain (BB) check-calls to `street`, then bets (or checks) into us
  const spot = (
    profile: AIProfile, hand: string, board: string, potSize: number, toCall: number
  ): PostflopSpot => {
    const state = startHand(createInitialState(0));
    const communityCards = parse(board);
    const street = communityCards.length === 5 ? 'river' as const : 'turn' as const;
    const players = state.players.map(p => ({
      ...p, isActive: p.id === 2 || p.id === 7, hasActed: p.id === 2, isAllIn: false,
      currentStreetBet: p.id === 2 ? toCall : 0,
    }));
    return {
      profile, holeCards: parse(hand), communityCards, street, seatIndex: 7, btnIndex: 0,
      toCall, currentBet: toCall, raisesCount: toCall > 0 ? 1 : 0, potSize, betSize: 8,
      players, preflopAggressorId: 7, awareness: profile.historyAwareness,
      opponents: [{ seatIndex: 2, preflopRange: new Float64Array(169).fill(1), aggression: 0, looseness: 0 }],
      actionLog: toCall === 0 ? [] : [{
        seatIndex: 2, playerName: 'V', position: 'BB', street, action: 'bet', amount: toCall,
        potBefore: potSize - toCall, currentBetBefore: 0, raisesCountBefore: 0, raisesCountAfter: 1,
        facingToCall: 0, isCheckRaise: false, isDonkBet: false, limpersBefore: 0,
        activePlayersBefore: 2, playersEnteredBefore: 0,
      }],
    };
  };
  const rate = (s: PostflopSpot, action: 'fold' | 'call' | 'raise') => {
    let hits = 0;
    for (let i = 0; i < 300; i++) if (decidePostflop(s) === action) hits++;
    return hits / 300;
  };

  const river = 'Kh 8c 5d 2s Jc';
  for (const profile of AI_PROFILES) {
    const name = profile.name;
    assert(rate(spot(profile, 'Kc Qd', river, 56, 8), 'fold') < 0.1, `${name} folds top pair to one river bet at 7:1`);
    assert(rate(spot(profile, 'Kc Kd', river, 56, 8), 'fold') === 0, `${name} folds top set on the river`);
    assert(rate(spot(profile, '7h 6h', river, 56, 8), 'call') < 0.1, `${name} calls the river with 7-high`);
    assert(rate(spot(profile, 'Ah 9h', 'Kh 8h 5d 2s', 48, 8), 'fold') < 0.1, `${name} folds the nut flush draw at 6:1 on the turn`);
    assert(rate(spot(profile, 'Kc Kd', river, 48, 0), 'raise') > 0.8, `${name} checks back top set on the river`);
  }

  // A bet narrows the villain to stronger hands, so the same hand must lose equity
  const marginal = spot(AI_PROFILES[0], 'Jd Ts', river, 56, 8);
  const facingBet = evaluatePostflopSpot(marginal, 4000).equity;
  const noInfo = evaluatePostflopSpot({ ...marginal, actionLog: [] }, 4000).equity;
  assert(facingBet < noInfo - 0.1, `Villain's bet should reduce equity (${noInfo.toFixed(2)} -> ${facingBet.toFixed(2)})`);

  console.log(`[PASS] Bot rationality: no limp-folds, sane turn/river decisions, betting narrows ranges (${(noInfo * 100).toFixed(0)}% -> ${(facingBet * 100).toFixed(0)}% equity).`);
}

// =========================================================================
// 9. Roster Diversity, $200 Starting Stacks, 6 Archetypes & Bust Replacement
// =========================================================================
function testRosterStacksAndBustReplacement(): void {
  // 9a. Unique multicultural name pool roughly doubled from original 28
  const uniqueNames = new Set(AI_NAMES);
  assert(AI_NAMES.length >= 54, `Expected >= 54 AI names, got ${AI_NAMES.length}`);
  assert(uniqueNames.size === AI_NAMES.length, 'AI_NAMES must not contain duplicates');

  // 9b. Starting stack is $200 for Hero and all AI seats
  assert(STARTING_CHIPS === 200, `Expected STARTING_CHIPS === 200, got ${STARTING_CHIPS}`);
  const initState = createInitialState(0);
  for (const p of initState.players) {
    assert(p.chips === 200, `Expected initial stack $200 for seat ${p.id}, got $${p.chips}`);
  }
  const initialAiNames = new Set(initState.players.slice(1).map(p => p.name));
  assert(initialAiNames.size === 7, 'Initial 7 AI seats must have 7 unique names');

  // 9c. getRandomAIProfile generates all 6 archetypes including TP
  const seenStyles = new Set<string>();
  for (let i = 0; i < 600; i++) {
    seenStyles.add(getRandomAIProfile(`P${i}`).style);
  }
  for (const st of ['STANDARD', 'LP', 'TP', 'TAG', 'NIT', 'LAG']) {
    assert(seenStyles.has(st), `Expected getRandomAIProfile to generate style ${st}`);
  }

  // 9d. Busted AI players are removed & replaced by a new player ($200 + fresh stats); Hero rebuys
  let st = createInitialState(0);
  let mem = syncSessionMemoryForTable(createEmptySessionMemory(), st.players);
  st = startHand(st);
  st.players[0].isActive = false;
  st = fastForwardHand(st, 1.0, mem);
  mem = recordCompletedHand(mem, st);

  const bustedSeat1Before = st.players[1].name;
  const bustedSeat4Before = st.players[4].name;
  const survivingSeat2Before = st.players[2].name;
  assert(mem.byPlayer[1].handsDealt === 1 && mem.byPlayer[2].handsDealt === 1, 'Expected 1 hand recorded before bust');

  // Bust Hero (seat 0) and two AI seats (seats 1 and 4)
  st = {
    ...st,
    players: st.players.map(p =>
      p.id === 0 || p.id === 1 || p.id === 4 ? { ...p, chips: 0 } : p
    ),
  };

  const nextHand = startHand(st);
  const syncedMem = syncSessionMemoryForTable(mem, nextHand.players);

  assert(nextHand.players[0].name === 'Hero (You)', 'Hero should not be replaced on bust');
  assert(nextHand.players[0].chips <= 200 && nextHand.players[0].chips >= 196, 'Hero should rebuy to $200 before blinds');

  assert(nextHand.players[1].name !== bustedSeat1Before, 'Busted seat 1 should get a new player name');
  assert(nextHand.players[4].name !== bustedSeat4Before, 'Busted seat 4 should get a new player name');
  assert(nextHand.players[2].name === survivingSeat2Before, 'Non-busted seat 2 should stay at table');

  const postNames = new Set(nextHand.players.slice(1).map(p => p.name));
  assert(postNames.size === 7, 'All 7 AI seats must still have unique names after replacements');

  // Newcomers should have $200 minus any blind posted on this hand, and wiped session memory
  assert(nextHand.players[1].chips + nextHand.players[1].totalHandBet === 200, 'Replacement seat 1 should sit with $200');
  assert(nextHand.players[4].chips + nextHand.players[4].totalHandBet === 200, 'Replacement seat 4 should sit with $200');
  assert(syncedMem.byPlayer[1].handsDealt === 0, 'Replacement seat 1 session memory must be reset');
  assert(syncedMem.byPlayer[4].handsDealt === 0, 'Replacement seat 4 session memory must be reset');
  assert(syncedMem.byPlayer[2].handsDealt === 1, 'Surviving seat 2 session memory must be preserved');

  console.log(
    `[PASS] Roster (${AI_NAMES.length} names), $200 starting stacks, 6 styles (incl. TP), and busted-player replacement + memory reset verified.`
  );
}

testFastEvaluator();
testHandAnalysis();
testPreflopModel();
testRangeAndEquity();
testFullSimulation();
testLoosePreflopAndReview();
testRandomStartAndSettings();
testBotRationality();
testRosterStacksAndBustReplacement();
