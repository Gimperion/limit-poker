import type { Card } from '../src/poker/deck.ts';
import { createDeck, shuffleDeck } from '../src/poker/deck.ts';
import { evaluate7CardHand, evaluate7CardFast, compareScores } from '../src/poker/evaluator.ts';
import { analyzePostFlopHand } from '../src/poker/handAnalysis.ts';
import {
  createInitialState,
  startHand,
  fastForwardHand,
  getSeatPosition,
} from '../src/poker/gameEngine.ts';
import {
  createEmptySessionMemory,
  recordCompletedHand,
  getPlayerObservedRates,
} from '../src/poker/sessionMemory.ts';
import { AI_PROFILES } from '../src/poker/ai.ts';
import {
  evaluatePreflopSpot,
  DEFAULT_PREFLOP_TARGETS,
} from '../src/poker/preflopModel.ts';
import { estimateOpponentPreflopRange } from '../src/poker/rangeEstimator.ts';
import { calculateRangeWeightedEquity } from '../src/poker/equity.ts';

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

  // Seat all 5 archetypes cleanly (fixing old out-of-bounds AI_PROFILES[6] bug!)
  const archetypeRoster = [
    AI_PROFILES[0], // Seat 0 (sim hero as TAG)
    AI_PROFILES[0], // Seat 1 TAG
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

  let memory = createEmptySessionMemory();
  let totalFlopPlayers = 0;
  let flopsDealt = 0;

  for (let h = 0; h < numHands; h++) {
    state = startHand(state);
    state = fastForwardHand(state, 1.0, memory);
    assert(state.currentStreet === 'complete', `Hand #${h + 1} failed to complete!`);
    if (state.sawFlopPlayerIds.length > 0) {
      flopsDealt++;
      totalFlopPlayers += state.sawFlopPlayerIds.length;
    }
    memory = recordCompletedHand(memory, state);
  }

  const avgPlayersPerFlop = flopsDealt > 0 ? totalFlopPlayers / flopsDealt : 0;
  console.log(`\n=== Full-Street 4/8 Limit Simulation (${numHands} hands) ===`);
  console.log(`Flops dealt: ${flopsDealt}/${numHands} | Avg players per flop: ${avgPlayersPerFlop.toFixed(2)}`);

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
  const lp = byStyle.get('LP')!;
  const lag = byStyle.get('LAG')!;

  assert(nit.vpip / nit.count < tag.vpip / tag.count, 'NIT should be tighter than TAG');
  assert(tag.vpip / tag.count < lp.vpip / lp.count, 'TAG should be tighter than LP');
  assert(lp.af / lp.count < tag.af / tag.count, 'LP Calling Station should have lower AF than TAG');
  assert(lp.wtsd / lp.count > tag.wtsd / tag.count, 'LP Calling Station should have higher WTSD than TAG');
  assert(lag.pfr / lag.count > tag.pfr / tag.count, 'LAG should have higher PFR than TAG');
  assert(getSeatPosition(0, 0) === 'BTN', 'Seat 0 with btn 0 should be BTN');

  console.log('[PASS] Full-Street Simulation verified realistic 4/8 Limit dynamics & archetype separation!');
}

testFastEvaluator();
testHandAnalysis();
testPreflopModel();
testRangeAndEquity();
testFullSimulation();
