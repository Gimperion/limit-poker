import type { Card } from '../src/poker/deck';
import { createDeck, shuffleDeck } from '../src/poker/deck';
import { evaluate7CardHand } from '../src/poker/evaluator';
import { AI_PROFILES, makeAIDecision } from '../src/poker/ai';

// Test hand evaluator
const testHandEvaluator = () => {
  // Test pair
  const cards1: Card[] = [
    { rank: 14, suit: 'H' as const }, { rank: 14, suit: 'D' as const }, // AA
    { rank: 2, suit: 'C' as const }, { rank: 5, suit: 'S' as const }, { rank: 9, suit: 'H' as const }, { rank: 12, suit: 'D' as const }, { rank: 3, suit: 'C' as const }
  ];
  const eval1 = evaluate7CardHand(cards1.slice(0, 2), cards1.slice(2));
  console.log(`Evaluator Test 1 (Pair of Aces): ${eval1.name} (Rank type: ${eval1.type})`);
  if (eval1.type !== 2) throw new Error("Evaluator Test 1 Failed!");

  // Test flush
  const cards2: Card[] = [
    { rank: 14, suit: 'H' as const }, { rank: 10, suit: 'H' as const },
    { rank: 2, suit: 'H' as const }, { rank: 5, suit: 'H' as const }, { rank: 9, suit: 'H' as const }, { rank: 12, suit: 'D' as const }, { rank: 3, suit: 'C' as const }
  ];
  const eval2 = evaluate7CardHand(cards2.slice(0, 2), cards2.slice(2));
  console.log(`Evaluator Test 2 (Flush): ${eval2.name} (Rank type: ${eval2.type})`);
  if (eval2.type !== 6) throw new Error("Evaluator Test 2 Failed!");
};

// Simulation of 10,000 hands of pre-flop play
const runSimulation = () => {
  const numHands = 10000;
  let totalFlopPlayers = 0;

  for (let h = 0; h < numHands; h++) {
    const btnIndex = Math.floor(Math.random() * 8);
    const sbIndex = (btnIndex + 1) % 8;
    const bbIndex = (btnIndex + 2) % 8;

    const rawDeck = createDeck();
    const deck = shuffleDeck(rawDeck);
    
    const players = Array.from({ length: 8 }, (_, idx) => {
      const holeCards = [deck.pop()!, deck.pop()!];
      const profile = AI_PROFILES[idx === 0 ? 0 : idx - 1]; // Hero plays like standard TAG for the simulation
      return {
        id: idx,
        holeCards,
        profile,
        isActive: true,
        currentStreetBet: 0,
      };
    });

    // Blinds
    players[sbIndex].currentStreetBet = 2;
    players[bbIndex].currentStreetBet = 4;
    
    let currentBet = 4;
    let raisesCount = 0;
    
    let activeIdx = (bbIndex + 1) % 8;
    const hasActed = Array(8).fill(false);
    
    let roundComplete = false;
    while (!roundComplete) {
      const p = players[activeIdx];
      if (p.isActive) {
        const toCall = currentBet - p.currentStreetBet;
        const minRaise = 4;

        const decision = makeAIDecision({
          profile: p.profile,
          holeCards: p.holeCards,
          communityCards: [],
          street: 'preflop',
          toCall,
          currentBet,
          raisesCount,
          btnIndex,
          seatIndex: activeIdx,
          potSize: 0,
          minRaise
        });

        if (decision === 'fold') {
          p.isActive = false;
        } else if (decision === 'call') {
          p.currentStreetBet += toCall;
          hasActed[activeIdx] = true;
        } else if (decision === 'raise') {
          currentBet += 4;
          raisesCount += 1;
          p.currentStreetBet = currentBet;
          hasActed[activeIdx] = true;
          for (let i = 0; i < 8; i++) {
            if (i !== activeIdx && players[i].isActive) {
              hasActed[i] = false;
            }
          }
        }
      } else {
        hasActed[activeIdx] = true;
      }

      const activeNonFolded = players.filter(pl => pl.isActive);
      const allMatched = activeNonFolded.every(pl => pl.currentStreetBet === currentBet);
      const allActed = activeNonFolded.every((_, idx) => {
        const pIndex = players.findIndex(pl => pl.id === activeNonFolded[idx].id);
        return hasActed[pIndex];
      });

      if (activeNonFolded.length <= 1 || (allMatched && allActed)) {
        roundComplete = true;
      } else {
        activeIdx = (activeIdx + 1) % 8;
      }
    }

    const flopPlayers = players.filter(pl => pl.isActive).length;
    totalFlopPlayers += flopPlayers;
  }

  const avgFlopPlayers = totalFlopPlayers / numHands;
  console.log(`Simulation of ${numHands} hands completed.`);
  console.log(`Average players per flop: ${avgFlopPlayers.toFixed(2)}`);
  
  if (avgFlopPlayers >= 2.5 && avgFlopPlayers <= 5.5) {
    console.log("SUCCESS: Average players per flop falls inside targeted range (3-5 players)!");
  } else {
    console.warn("WARNING: Average players per flop outside targeted range. Tune pre-flop threshold values!");
  }
};

testHandEvaluator();
runSimulation();
