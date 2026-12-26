import type { Card } from './deck';
import { createDeck, shuffleDeck, cardToString } from './deck';
import type { HandEvaluation } from './evaluator';
import { evaluate7CardHand, compareScores } from './evaluator';
import type { AIProfile } from './ai';
import { makeAIDecision, getRandomAIProfile, getRandomNames, AI_PROFILES } from './ai';

export type Street = 'preflop' | 'flop' | 'turn' | 'river' | 'showdown' | 'complete';

export interface Player {
  id: number;
  name: string;
  style: string;
  profile: AIProfile;
  chips: number;
  holeCards: Card[];
  isHero: boolean;
  isActive: boolean;        // Still in the hand (has not folded)
  isAllIn: boolean;         // Ran out of chips
  currentStreetBet: number; // Bet placed on the current street
  totalHandBet: number;     // Total bet placed across the whole hand
  lastAction: string;       // Text showing last action (e.g., "Call $4", "Raise $8", "Check", "Fold")
  hasActed: boolean;        // Has taken an action in the current betting round
  showCards: boolean;       // Display cards in UI (true for Hero, or at Showdown)
  handEvaluation?: HandEvaluation;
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

export interface GameState {
  players: Player[];
  deck: Card[];
  communityCards: Card[];
  pot: number;
  rake: number;
  btnIndex: number;
  sbIndex: number;
  bbIndex: number;
  activePlayerIndex: number;
  currentStreet: Street;
  currentBet: number;       // The highest bet on this street
  raisesCount: number;      // Number of raises on this street (cap is 4)
  handHistory: string[];
  winners: number[];        // Indices of winners
  winnerDescriptions: string[]; // Hand names of winners
  handCount: number;
}

// Initial state creator
export function createInitialState(): GameState {
  const players: Player[] = [
    {
      id: 0,
      name: "Hero (You)",
      style: "Human",
      profile: AI_PROFILES[5], // Fallback standard profile for Hero type safety
      chips: 400,
      holeCards: [],
      isHero: true,
      isActive: false,
      isAllIn: false,
      currentStreetBet: 0,
      totalHandBet: 0,
      lastAction: "",
      hasActed: false,
      showCards: true,
      streetBets: { preflop: 0, flop: 0, turn: 0, river: 0 },
      streetActions: { preflop: [], flop: [], turn: [], river: [] }
    }
  ];

  // Add 7 AI players
  const randomNames = getRandomNames(7);
  for (let i = 0; i < 7; i++) {
    const profile = getRandomAIProfile();
    players.push({
      id: i + 1,
      name: randomNames[i],
      style: profile.style,
      profile,
      chips: 400,
      holeCards: [],
      isHero: false,
      isActive: false,
      isAllIn: false,
      currentStreetBet: 0,
      totalHandBet: 0,
      lastAction: "",
      hasActed: false,
      showCards: false,
      streetBets: { preflop: 0, flop: 0, turn: 0, river: 0 },
      streetActions: { preflop: [], flop: [], turn: [], river: [] }
    });
  }

  return {
    players,
    deck: [],
    communityCards: [],
    pot: 0,
    rake: 0,
    btnIndex: 0, // Seat 0 starts as dealer
    sbIndex: 1,
    bbIndex: 2,
    activePlayerIndex: -1,
    currentStreet: 'complete',
    currentBet: 0,
    raisesCount: 0,
    handHistory: ["Welcome to 4/8 Limit Texas Hold'em. Press 'Start New Hand' to begin."],
    winners: [],
    winnerDescriptions: [],
    handCount: 0
  };
}

// Start a new hand
export function startHand(state: GameState): GameState {
  const nextState = { ...state };
  nextState.handCount += 1;
  
  // Clean up players for the new hand
  nextState.players = nextState.players.map((p) => {
    // If player has 0 chips, auto-rebuy/top up to $400 for infinite play
    const chips = p.chips <= 0 ? 400 : p.chips;
    return {
      ...p,
      chips,
      holeCards: [],
      isActive: true,
      isAllIn: false,
      currentStreetBet: 0,
      totalHandBet: 0,
      lastAction: "",
      hasActed: false,
      showCards: p.isHero,
      handEvaluation: undefined,
      streetBets: { preflop: 0, flop: 0, turn: 0, river: 0 },
      streetActions: { preflop: [], flop: [], turn: [], river: [] }
    };
  });

  // Rotate Button
  if (nextState.handCount > 1) {
    nextState.btnIndex = (nextState.btnIndex + 1) % 8;
  }
  
  // Set Blinds
  nextState.sbIndex = (nextState.btnIndex + 1) % 8;
  nextState.bbIndex = (nextState.btnIndex + 2) % 8;

  // Initialize deck and shuffle
  const rawDeck = createDeck();
  nextState.deck = shuffleDeck(rawDeck);
  nextState.communityCards = [];
  nextState.pot = 0;
  nextState.rake = 0;
  nextState.winners = [];
  nextState.winnerDescriptions = [];
  nextState.currentStreet = 'preflop';
  nextState.raisesCount = 0;
  nextState.currentBet = 4; // BB is $4, which establishes the preflop bet target

  const history: string[] = [];
  history.push(`=== Hand #${nextState.handCount} ===`);
  history.push(`Dealer button is at Seat ${nextState.btnIndex} (${nextState.players[nextState.btnIndex].name})`);

  // Post SB ($2)
  const sbPlayer = nextState.players[nextState.sbIndex];
  const sbAmount = Math.min(sbPlayer.chips, 2);
  sbPlayer.chips -= sbAmount;
  sbPlayer.currentStreetBet = sbAmount;
  sbPlayer.streetBets.preflop = sbAmount;
  sbPlayer.streetActions.preflop = ['sb'];
  sbPlayer.totalHandBet = sbAmount;
  sbPlayer.lastAction = `SB $${sbAmount}`;
  nextState.pot += sbAmount;
  history.push(`${sbPlayer.name} posts small blind $${sbAmount}`);

  // Post BB ($4)
  const bbPlayer = nextState.players[nextState.bbIndex];
  const bbAmount = Math.min(bbPlayer.chips, 4);
  bbPlayer.chips -= bbAmount;
  bbPlayer.currentStreetBet = bbAmount;
  bbPlayer.streetBets.preflop = bbAmount;
  bbPlayer.streetActions.preflop = ['bb'];
  bbPlayer.totalHandBet = bbAmount;
  bbPlayer.lastAction = `BB $${bbAmount}`;
  nextState.pot += bbAmount;
  history.push(`${bbPlayer.name} posts big blind $${bbAmount}`);

  // Deal 2 cards to each player
  for (let round = 0; round < 2; round++) {
    for (let i = 0; i < 8; i++) {
      const card = nextState.deck.pop()!;
      nextState.players[i].holeCards.push(card);
    }
  }

  // Active player starts left of Big Blind (UTG)
  nextState.activePlayerIndex = (nextState.bbIndex + 1) % 8;
  
  // Set up hasActed: SB and BB have already put money in, but BB has the option to act last.
  // We mark all players hasActed as false except SB/BB who will be prompted if others raise.
  // Actually, to make the betting round loop logic consistent:
  // Pre-flop, action begins at UTG. UTG has not acted.
  nextState.players.forEach(p => p.hasActed = false);

  nextState.handHistory = [...state.handHistory, ...history];
  return nextState;
}

// Process a player action
export function processAction(state: GameState, action: 'fold' | 'call' | 'raise'): GameState {
  const nextState = {
    ...state,
    players: state.players.map(p => ({ ...p })),
    handHistory: [...state.handHistory]
  };
  const playerIdx = nextState.activePlayerIndex;
  const player = nextState.players[playerIdx];
  
  const isPreflop = nextState.currentStreet === 'preflop';
  const isFlop = nextState.currentStreet === 'flop';

  // Betting size for limit
  const limitBetSize = (isPreflop || isFlop) ? 4 : 8;
  
  const toCall = nextState.currentBet - player.currentStreetBet;
  const history = nextState.handHistory;

  if (action === 'fold') {
    player.isActive = false;
    player.lastAction = 'Fold';
    player.hasActed = true;
    player.streetActions[nextState.currentStreet as 'preflop'|'flop'|'turn'|'river'].push('fold');
    history.push(`${player.name} folds`);
  } 
  else if (action === 'call') {
    const callAmount = Math.min(player.chips, toCall);
    player.chips -= callAmount;
    player.currentStreetBet += callAmount;
    player.streetBets[nextState.currentStreet as 'preflop'|'flop'|'turn'|'river'] = 
      (player.streetBets[nextState.currentStreet as 'preflop'|'flop'|'turn'|'river'] || 0) + callAmount;
    player.totalHandBet += callAmount;
    nextState.pot += callAmount;
    
    if (callAmount === 0) {
      player.lastAction = 'Check';
      player.streetActions[nextState.currentStreet as 'preflop'|'flop'|'turn'|'river'].push('check');
      history.push(`${player.name} checks`);
    } else {
      player.lastAction = `Call $${callAmount}`;
      player.streetActions[nextState.currentStreet as 'preflop'|'flop'|'turn'|'river'].push('call');
      history.push(`${player.name} calls $${callAmount}`);
    }
    
    player.hasActed = true;
    if (player.chips === 0) {
      player.isAllIn = true;
      history.push(`${player.name} is All-In!`);
    }
  } 
  else if (action === 'raise') {
    // In limit poker, a raise adds a fixed betting increment (limitBetSize)
    // The target bet becomes: currentBet + limitBetSize
    const newBet = nextState.currentBet + limitBetSize;
    const addedAmount = newBet - player.currentStreetBet;
    const actualAdded = Math.min(player.chips, addedAmount);
    
    player.chips -= actualAdded;
    player.currentStreetBet += actualAdded;
    player.streetBets[nextState.currentStreet as 'preflop'|'flop'|'turn'|'river'] = 
      (player.streetBets[nextState.currentStreet as 'preflop'|'flop'|'turn'|'river'] || 0) + actualAdded;
    player.totalHandBet += actualAdded;
    nextState.pot += actualAdded;
    
    nextState.currentBet = newBet;
    nextState.raisesCount += 1;
    
    if (nextState.raisesCount === 1 && toCall === 0) {
      player.lastAction = `Bet $${limitBetSize}`;
      player.streetActions[nextState.currentStreet as 'preflop'|'flop'|'turn'|'river'].push('bet');
      history.push(`${player.name} bets $${limitBetSize}`);
    } else if (nextState.raisesCount >= 4) {
      player.lastAction = `Cap $${newBet}`;
      player.streetActions[nextState.currentStreet as 'preflop'|'flop'|'turn'|'river'].push('raise');
      history.push(`${player.name} raises to $${newBet} (Capped)`);
    } else {
      player.lastAction = `Raise $${newBet}`;
      player.streetActions[nextState.currentStreet as 'preflop'|'flop'|'turn'|'river'].push('raise');
      history.push(`${player.name} raises to $${newBet}`);
    }
    
    player.hasActed = true;
    if (player.chips === 0) {
      player.isAllIn = true;
      history.push(`${player.name} is All-In!`);
    }

    // Reset 'hasActed' for all other active, non-all-in players since the bet has been raised
    nextState.players = nextState.players.map((p, idx) => {
      if (idx === playerIdx) return p;
      if (p.isActive && !p.isAllIn) {
        return { ...p, hasActed: false };
      }
      return p;
    });
  }

  nextState.players[playerIdx] = player;
  nextState.handHistory = history;

  // Check if only 1 active player remains
  const activeCount = nextState.players.filter(p => p.isActive).length;
  if (activeCount === 1) {
    return endHandEarly(nextState);
  }

  // Find next player to act
  let nextPlayerIdx = (playerIdx + 1) % 8;
  let found = false;
  
  // Loop to find the next active player who needs to act
  for (let i = 0; i < 8; i++) {
    const p = nextState.players[nextPlayerIdx];
    if (p.isActive && !p.isAllIn && !p.hasActed) {
      found = true;
      break;
    }
    nextPlayerIdx = (nextPlayerIdx + 1) % 8;
  }

  if (found) {
    nextState.activePlayerIndex = nextPlayerIdx;
    return nextState;
  }

  // If no more players need to act, check if all active, non-all-in players have matched the current bet
  const activeNonAllIn = nextState.players.filter(p => p.isActive && !p.isAllIn);
  const allMatched = activeNonAllIn.every(p => p.currentStreetBet === nextState.currentBet);
  
  if (allMatched) {
    // Betting round is complete! Go to next street
    return advanceStreet(nextState);
  } else {
    // If not all matched, find the first one clockwise who has not matched and make them act
    let findMatchIdx = (playerIdx + 1) % 8;
    for (let i = 0; i < 8; i++) {
      const p = nextState.players[findMatchIdx];
      if (p.isActive && !p.isAllIn && p.currentStreetBet < nextState.currentBet) {
        nextState.activePlayerIndex = findMatchIdx;
        return nextState;
      }
      findMatchIdx = (findMatchIdx + 1) % 8;
    }
  }

  return nextState;
}

// Advance to the next street
function advanceStreet(state: GameState): GameState {
  const nextState = {
    ...state,
    deck: [...state.deck],
    communityCards: [...state.communityCards],
    players: state.players.map(p => ({ ...p })),
    handHistory: [...state.handHistory]
  };
  const history = nextState.handHistory;

  // Reset street-specific state for players
  nextState.players = nextState.players.map(p => ({
    ...p,
    currentStreetBet: 0,
    lastAction: p.isActive ? (p.isAllIn ? "All-In" : "") : "Fold",
    hasActed: false
  }));

  nextState.currentBet = 0;
  nextState.raisesCount = 0;

  if (nextState.currentStreet === 'preflop') {
    // Burn 1, Deal Flop (3 cards)
    nextState.deck.pop(); // burn
    const flop1 = nextState.deck.pop()!;
    const flop2 = nextState.deck.pop()!;
    const flop3 = nextState.deck.pop()!;
    nextState.communityCards = [flop1, flop2, flop3];
    nextState.currentStreet = 'flop';
    history.push(`--- Flop --- [${cardToString(flop1)}] [${cardToString(flop2)}] [${cardToString(flop3)}]`);
  } 
  else if (nextState.currentStreet === 'flop') {
    // Burn 1, Deal Turn (1 card)
    nextState.deck.pop(); // burn
    const turn = nextState.deck.pop()!;
    nextState.communityCards = [...nextState.communityCards, turn];
    nextState.currentStreet = 'turn';
    history.push(`--- Turn --- [${cardToString(turn)}]`);
  } 
  else if (nextState.currentStreet === 'turn') {
    // Burn 1, Deal River (1 card)
    nextState.deck.pop(); // burn
    const river = nextState.deck.pop()!;
    nextState.communityCards = [...nextState.communityCards, river];
    nextState.currentStreet = 'river';
    history.push(`--- River --- [${cardToString(river)}]`);
  } 
  else if (nextState.currentStreet === 'river') {
    // Go to showdown
    nextState.currentStreet = 'showdown';
    return runShowdown(nextState);
  }

  // First active player left of BTN starts the post-flop action
  let activeIdx = (nextState.btnIndex + 1) % 8;
  let found = false;
  for (let i = 0; i < 8; i++) {
    const p = nextState.players[activeIdx];
    if (p.isActive && !p.isAllIn) {
      found = true;
      break;
    }
    activeIdx = (activeIdx + 1) % 8;
  }

  if (found) {
    nextState.activePlayerIndex = activeIdx;
  } else {
    // If everyone is all-in, deal remaining community cards and go to showdown
    history.push("All active players are all-in. Dealing out the rest of the board...");
    while (nextState.communityCards.length < 5) {
      nextState.deck.pop(); // burn
      const card = nextState.deck.pop()!;
      nextState.communityCards = [...nextState.communityCards, card];
    }
    nextState.currentStreet = 'showdown';
    return runShowdown(nextState);
  }

  nextState.handHistory = history;
  return nextState;
}

// End hand early because everyone except one folded
function endHandEarly(state: GameState): GameState {
  const nextState = {
    ...state,
    players: state.players.map(p => ({ ...p })),
    handHistory: [...state.handHistory]
  };
  const winnerIdx = nextState.players.findIndex(p => p.isActive);
  const winner = nextState.players[winnerIdx];
  const history = nextState.handHistory;

  // Calculate Rake: "No Flop No Drop" rule
  // If we ended pre-flop, rake is $0. Otherwise, 10% capped at $4.
  let rakeAmount = 0;
  if (nextState.currentStreet !== 'preflop') {
    rakeAmount = Math.min(Math.round(nextState.pot * 0.1 * 10) / 10, 4.0); // round to nearest 10c, max $4
  }
  
  const netPot = nextState.pot - rakeAmount;
  winner.chips += netPot;
  nextState.rake = rakeAmount;
  nextState.winners = [winnerIdx];
  nextState.winnerDescriptions = ["Everyone else folded"];
  nextState.currentStreet = 'complete';
  nextState.activePlayerIndex = -1;

  history.push(`${winner.name} wins $${netPot.toFixed(2)} (uncontested). Rake: $${rakeAmount.toFixed(2)}.`);
  
  nextState.players[winnerIdx] = winner;
  nextState.handHistory = history;
  return nextState;
}

// Showdown evaluation
function runShowdown(state: GameState): GameState {
  const nextState = {
    ...state,
    players: state.players.map(p => ({ ...p })),
    handHistory: [...state.handHistory]
  };
  const history = nextState.handHistory;
  
  history.push("--- Showdown ---");

  // Evaluate hands for all active players
  const activePlayers = nextState.players.map((p, idx) => {
    if (!p.isActive) return null;
    const handEval = evaluate7CardHand(p.holeCards, nextState.communityCards);
    return { idx, player: p, handEval };
  }).filter((x): x is { idx: number; player: Player; handEval: HandEvaluation } => x !== null);

  // Show active players' cards in UI
  nextState.players = nextState.players.map((p, idx) => {
    if (p.isActive) {
      return {
        ...p,
        showCards: true,
        handEvaluation: activePlayers.find(ap => ap.idx === idx)?.handEval
      };
    }
    return p;
  });

  // Log what everyone holds
  for (const ap of activePlayers) {
    const cardStr1 = cardToString(ap.player.holeCards[0]);
    const cardStr2 = cardToString(ap.player.holeCards[1]);
    history.push(`${ap.player.name} shows [${cardStr1}] [${cardStr2}] (${ap.handEval.name})`);
  }

  // Find the winning score(s)
  let bestEval = activePlayers[0].handEval;
  let winners = [activePlayers[0].idx];

  for (let i = 1; i < activePlayers.length; i++) {
    const comp = compareScores(activePlayers[i].handEval.score, bestEval.score);
    if (comp > 0) {
      bestEval = activePlayers[i].handEval;
      winners = [activePlayers[i].idx];
    } else if (comp === 0) {
      winners.push(activePlayers[i].idx);
    }
  }

  // Rake: 10% of total pot, max $4
  const rakeAmount = Math.min(Math.round(nextState.pot * 0.1 * 10) / 10, 4.0); // round to nearest 10c, max $4
  const netPot = nextState.pot - rakeAmount;
  
  // Award pot (split if multiple winners)
  const share = Math.round((netPot / winners.length) * 100) / 100;
  
  nextState.winners = winners;
  nextState.rake = rakeAmount;
  nextState.winnerDescriptions = winners.map(wIdx => {
    const pEval = activePlayers.find(ap => ap.idx === wIdx)!.handEval;
    return pEval.name;
  });

  for (const wIdx of winners) {
    const winnerPlayer = { ...nextState.players[wIdx] };
    winnerPlayer.chips += share;
    nextState.players[wIdx] = winnerPlayer;
    history.push(`${winnerPlayer.name} wins $${share.toFixed(2)} with ${bestEval.name}`);
  }

  history.push(`Total Pot: $${nextState.pot.toFixed(2)}, Rake collected: $${rakeAmount.toFixed(2)}, Net Distributed: $${netPot.toFixed(2)}`);

  nextState.currentStreet = 'complete';
  nextState.activePlayerIndex = -1;
  nextState.handHistory = history;

  return nextState;
}

// Trigger AI player action
export function triggerAIAction(state: GameState, historyAwarenessScale: number = 1.0): GameState {
  const activeIdx = state.activePlayerIndex;
  if (activeIdx === -1 || state.currentStreet === 'showdown' || state.currentStreet === 'complete') {
    return state;
  }

  const activePlayer = state.players[activeIdx];
  if (activePlayer.isHero) {
    return state; // Do nothing, wait for human input
  }

  // Get AI Profile
  const profile = activePlayer.profile;

  const toCall = state.currentBet - activePlayer.currentStreetBet;
  const isPreflop = state.currentStreet === 'preflop';
  const isFlop = state.currentStreet === 'flop';
  const minBetSize = (isPreflop || isFlop) ? 4 : 8;

  // Let AI decide action
  const decision = makeAIDecision({
    profile,
    holeCards: activePlayer.holeCards,
    communityCards: state.communityCards,
    street: state.currentStreet as 'preflop' | 'flop' | 'turn' | 'river',
    toCall,
    currentBet: state.currentBet,
    raisesCount: state.raisesCount,
    btnIndex: state.btnIndex,
    seatIndex: activeIdx,
    potSize: state.pot,
    minRaise: minBetSize,
    players: state.players,
    historyAwarenessScale
  });

  return processAction(state, decision);
}
