import type { Card } from './deck';
import { createDeck, shuffleDeck, cardToString } from './deck';
import type { HandEvaluation } from './evaluator';
import { evaluate7CardHand, compareScores } from './evaluator';
import type { AIProfile } from './ai';
import { makeAIDecision, getRandomAIProfile, getRandomName, getRandomNames, AI_PROFILES } from './ai';
import type { SessionMemory } from './sessionMemory';

export const STARTING_CHIPS = 200;
export const TILT_DURATION_HANDS = 8; // 1 full round on an 8-handed table
export const TILT_MIN_LOSS = 28;      // > $28 (3.5 BB) net loss to be eligible for tilt

export type Street = 'preflop' | 'flop' | 'turn' | 'river' | 'showdown' | 'complete';
export type BettingStreet = 'preflop' | 'flop' | 'turn' | 'river';
export type PositionName = 'BTN' | 'SB' | 'BB' | 'UTG' | 'UTG+1' | 'MP1' | 'MP2' | 'CO';
export type PositionBucket = 'early' | 'mid' | 'late' | 'blinds';

export interface ActionEvent {
  seatIndex: number;
  playerName: string;
  position: PositionName;
  street: BettingStreet;
  action: 'sb' | 'bb' | 'fold' | 'check' | 'call' | 'bet' | 'raise';
  amount: number;
  potBefore: number;
  currentBetBefore: number;
  raisesCountBefore: number;
  raisesCountAfter: number;
  facingToCall: number;
  isCheckRaise: boolean;
  isDonkBet: boolean;
  limpersBefore: number;
  activePlayersBefore: number;
  playersEnteredBefore: number;
}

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
  tiltHandsRemaining?: number; // Hands left on temporary tilt (linearly decays over TILT_DURATION_HANDS)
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
  preflopAggressorId: number | null;
  actionLog: ActionEvent[];
  sawFlopPlayerIds: number[];
  reachedShowdown: boolean;
}

export function getSeatPosition(seatIndex: number, btnIndex: number, tableSize = 8): PositionName {
  const dist = (seatIndex - btnIndex + tableSize) % tableSize;
  switch (dist) {
    case 0: return 'BTN';
    case 1: return 'SB';
    case 2: return 'BB';
    case 3: return 'UTG';
    case 4: return 'UTG+1';
    case 5: return 'MP1';
    case 6: return 'MP2';
    case 7: return 'CO';
    default: return 'MP1';
  }
}

export function getPositionBucket(position: PositionName): PositionBucket {
  switch (position) {
    case 'UTG':
    case 'UTG+1':
      return 'early';
    case 'MP1':
    case 'MP2':
      return 'mid';
    case 'CO':
    case 'BTN':
      return 'late';
    case 'SB':
    case 'BB':
      return 'blinds';
  }
}

function clonePlayer(p: Player): Player {
  return {
    ...p,
    holeCards: [...p.holeCards],
    streetBets: { ...p.streetBets },
    streetActions: {
      preflop: [...p.streetActions.preflop],
      flop: [...p.streetActions.flop],
      turn: [...p.streetActions.turn],
      river: [...p.streetActions.river],
    },
  };
}

export function getRandomButtonIndex(tableSize = 8): number {
  if (typeof globalThis !== 'undefined' && globalThis.crypto?.getRandomValues) {
    const maxUnbiased = Math.floor(256 / tableSize) * tableSize;
    const buf = new Uint8Array(1);
    let val: number;
    do {
      globalThis.crypto.getRandomValues(buf);
      val = buf[0];
    } while (val >= maxUnbiased);
    return val % tableSize;
  }
  return Math.floor(Math.random() * tableSize);
}

// Initial state creator
export function createInitialState(initialBtnIndex?: number): GameState {
  const players: Player[] = [
    {
      id: 0,
      name: 'Hero (You)',
      style: 'Human',
      profile: AI_PROFILES[5], // Fallback standard profile for Hero type safety
      chips: STARTING_CHIPS,
      holeCards: [],
      isHero: true,
      isActive: false,
      isAllIn: false,
      currentStreetBet: 0,
      totalHandBet: 0,
      lastAction: '',
      hasActed: false,
      showCards: true,
      tiltHandsRemaining: 0,
      streetBets: { preflop: 0, flop: 0, turn: 0, river: 0 },
      streetActions: { preflop: [], flop: [], turn: [], river: [] },
    },
  ];

  // Add 7 AI players
  const randomNames = getRandomNames(7);
  for (let i = 0; i < 7; i++) {
    const profile = getRandomAIProfile(randomNames[i]);
    players.push({
      id: i + 1,
      name: randomNames[i],
      style: profile.style,
      profile,
      chips: STARTING_CHIPS,
      holeCards: [],
      isHero: false,
      isActive: false,
      isAllIn: false,
      currentStreetBet: 0,
      totalHandBet: 0,
      lastAction: '',
      hasActed: false,
      showCards: false,
      tiltHandsRemaining: 0,
      streetBets: { preflop: 0, flop: 0, turn: 0, river: 0 },
      streetActions: { preflop: [], flop: [], turn: [], river: [] },
    });
  }

  const btnIndex =
    typeof initialBtnIndex === 'number' &&
    Number.isInteger(initialBtnIndex) &&
    initialBtnIndex >= 0 &&
    initialBtnIndex < 8
      ? initialBtnIndex
      : getRandomButtonIndex(8);
  const sbIndex = (btnIndex + 1) % 8;
  const bbIndex = (btnIndex + 2) % 8;
  const heroStartPos = getSeatPosition(0, btnIndex);

  return {
    players,
    deck: [],
    communityCards: [],
    pot: 0,
    rake: 0,
    btnIndex,
    sbIndex,
    bbIndex,
    activePlayerIndex: -1,
    currentStreet: 'complete',
    currentBet: 0,
    raisesCount: 0,
    handHistory: [
      `Welcome to 4/8 Limit Texas Hold'em. You start at ${heroStartPos}. Press 'Start New Hand' to begin.`,
    ],
    winners: [],
    winnerDescriptions: [],
    handCount: 0,
    preflopAggressorId: null,
    actionLog: [],
    sawFlopPlayerIds: [],
    reachedShowdown: false,
  };
}

// Start a new hand
export function startHand(state: GameState): GameState {
  const handCount = state.handCount + 1;
  const btnIndex = handCount > 1 ? (state.btnIndex + 1) % 8 : state.btnIndex;
  const sbIndex = (btnIndex + 1) % 8;
  const bbIndex = (btnIndex + 2) % 8;

  // Clean up players for the new hand:
  // - Hero rebuys to STARTING_CHIPS if busted
  // - Busted AI players leave the table and are replaced by a fresh random player with their own style
  const excludedNames = new Set(state.players.filter(p => !p.isHero).map(p => p.name));
  const seatChangeLogs: string[] = [];

  const players: Player[] = state.players.map((p) => {
    if (!p.isHero && p.chips <= 0) {
      const newName = getRandomName(excludedNames);
      excludedNames.add(newName);
      const newProfile = getRandomAIProfile(newName);
      seatChangeLogs.push(
        `${p.name} busted out and left Seat ${p.id}. ${newName} sits down with $${STARTING_CHIPS}.`
      );
      return {
        ...p,
        name: newName,
        style: newProfile.style,
        profile: newProfile,
        chips: STARTING_CHIPS,
        holeCards: [],
        isActive: true,
        isAllIn: false,
        currentStreetBet: 0,
        totalHandBet: 0,
        lastAction: '',
        hasActed: false,
        showCards: false,
        handEvaluation: undefined,
        tiltHandsRemaining: 0,
        streetBets: { preflop: 0, flop: 0, turn: 0, river: 0 },
        streetActions: { preflop: [], flop: [], turn: [], river: [] },
      };
    }

    const chips = p.chips <= 0 ? STARTING_CHIPS : p.chips;
    if (p.isHero && p.chips <= 0) {
      seatChangeLogs.push(`${p.name} rebuys for $${STARTING_CHIPS}.`);
    }
    return {
      ...p,
      chips,
      holeCards: [],
      isActive: true,
      isAllIn: false,
      currentStreetBet: 0,
      totalHandBet: 0,
      lastAction: '',
      hasActed: false,
      showCards: p.isHero,
      handEvaluation: undefined,
      streetBets: { preflop: 0, flop: 0, turn: 0, river: 0 },
      streetActions: { preflop: [], flop: [], turn: [], river: [] },
    };
  });

  const deck = shuffleDeck(createDeck());
  let pot = 0;
  const history: string[] = [];
  const actionLog: ActionEvent[] = [];

  history.push(`=== Hand #${handCount} ===`);
  for (const logLine of seatChangeLogs) {
    history.push(logLine);
  }
  history.push(`Dealer button is at Seat ${btnIndex} (${players[btnIndex].name})`);

  // Post SB ($2)
  const sbPlayer = players[sbIndex];
  const sbAmount = Math.min(sbPlayer.chips, 2);
  sbPlayer.chips -= sbAmount;
  sbPlayer.currentStreetBet = sbAmount;
  sbPlayer.streetBets.preflop = sbAmount;
  sbPlayer.streetActions.preflop = ['sb'];
  sbPlayer.totalHandBet = sbAmount;
  sbPlayer.lastAction = `SB $${sbAmount}`;
  if (sbPlayer.chips === 0) {
    sbPlayer.isAllIn = true;
  }
  actionLog.push({
    seatIndex: sbIndex,
    playerName: sbPlayer.name,
    position: 'SB',
    street: 'preflop',
    action: 'sb',
    amount: sbAmount,
    potBefore: pot,
    currentBetBefore: 0,
    raisesCountBefore: 0,
    raisesCountAfter: 0,
    facingToCall: 0,
    isCheckRaise: false,
    isDonkBet: false,
    limpersBefore: 0,
    activePlayersBefore: 8,
    playersEnteredBefore: 0,
  });
  pot += sbAmount;
  history.push(`${sbPlayer.name} posts small blind $${sbAmount}${sbPlayer.isAllIn ? ' (All-In)' : ''}`);

  // Post BB ($4)
  const bbPlayer = players[bbIndex];
  const bbAmount = Math.min(bbPlayer.chips, 4);
  bbPlayer.chips -= bbAmount;
  bbPlayer.currentStreetBet = bbAmount;
  bbPlayer.streetBets.preflop = bbAmount;
  bbPlayer.streetActions.preflop = ['bb'];
  bbPlayer.totalHandBet = bbAmount;
  bbPlayer.lastAction = `BB $${bbAmount}`;
  if (bbPlayer.chips === 0) {
    bbPlayer.isAllIn = true;
  }
  actionLog.push({
    seatIndex: bbIndex,
    playerName: bbPlayer.name,
    position: 'BB',
    street: 'preflop',
    action: 'bb',
    amount: bbAmount,
    potBefore: pot,
    currentBetBefore: sbAmount,
    raisesCountBefore: 0,
    raisesCountAfter: 0,
    facingToCall: 0,
    isCheckRaise: false,
    isDonkBet: false,
    limpersBefore: 0,
    activePlayersBefore: 8,
    playersEnteredBefore: 0,
  });
  pot += bbAmount;
  history.push(`${bbPlayer.name} posts big blind $${bbAmount}${bbPlayer.isAllIn ? ' (All-In)' : ''}`);

  // Deal 2 cards to each player
  for (let round = 0; round < 2; round++) {
    for (let i = 0; i < 8; i++) {
      const card = deck.pop()!;
      players[i].holeCards.push(card);
    }
  }

  // Find first active, non-all-in player left of Big Blind (UTG)
  let activePlayerIndex = (bbIndex + 1) % 8;
  for (let i = 0; i < 8; i++) {
    const candidate = players[activePlayerIndex];
    if (candidate.isActive && !candidate.isAllIn) {
      break;
    }
    activePlayerIndex = (activePlayerIndex + 1) % 8;
  }

  // Keep hand history bounded to prevent unbounded memory growth (~1200 lines ≈ 30–40 full hands)
  const combinedHistory = [...state.handHistory, ...history];
  const boundedHistory = combinedHistory.length > 1500
    ? combinedHistory.slice(combinedHistory.length - 1200)
    : combinedHistory;

  return {
    ...state,
    players,
    deck,
    communityCards: [],
    pot,
    rake: 0,
    btnIndex,
    sbIndex,
    bbIndex,
    activePlayerIndex,
    currentStreet: 'preflop',
    currentBet: 4, // BB establishes the $4 preflop bet target
    raisesCount: 0,
    handHistory: boundedHistory,
    winners: [],
    winnerDescriptions: [],
    handCount,
    preflopAggressorId: null,
    actionLog,
    sawFlopPlayerIds: [],
    reachedShowdown: false,
  };
}

function countPreflopContext(actionLog: ActionEvent[], excludeSeatIndex: number): {
  limpersBefore: number;
  playersEnteredBefore: number;
} {
  const entered = new Set<number>();
  const raised = new Set<number>();
  for (const ev of actionLog) {
    if (ev.street !== 'preflop' || ev.seatIndex === excludeSeatIndex) continue;
    if (ev.action === 'call') {
      entered.add(ev.seatIndex);
    } else if (ev.action === 'raise') {
      entered.add(ev.seatIndex);
      raised.add(ev.seatIndex);
    }
  }
  let limpersBefore = 0;
  for (const seat of entered) {
    if (!raised.has(seat)) limpersBefore++;
  }
  return { limpersBefore, playersEnteredBefore: entered.size };
}

// Process a player action
export function processAction(state: GameState, action: 'fold' | 'call' | 'raise'): GameState {
  if (
    state.currentStreet === 'showdown' ||
    state.currentStreet === 'complete' ||
    state.activePlayerIndex === -1
  ) {
    return state;
  }

  const street = state.currentStreet as BettingStreet;
  const nextState: GameState = {
    ...state,
    players: state.players.map(clonePlayer),
    handHistory: [...state.handHistory],
    actionLog: [...state.actionLog],
    sawFlopPlayerIds: [...state.sawFlopPlayerIds],
  };

  const playerIdx = nextState.activePlayerIndex;
  const player = nextState.players[playerIdx];
  const position = getSeatPosition(playerIdx, nextState.btnIndex);

  const isPreflop = street === 'preflop';
  const isFlop = street === 'flop';
  const limitBetSize = (isPreflop || isFlop) ? 4 : 8;

  const potBefore = nextState.pot;
  const currentBetBefore = nextState.currentBet;
  const raisesCountBefore = nextState.raisesCount;
  const toCall = Math.max(0, nextState.currentBet - player.currentStreetBet);
  const activePlayersBefore = nextState.players.filter(p => p.isActive).length;
  const { limpersBefore, playersEnteredBefore } = isPreflop
    ? countPreflopContext(nextState.actionLog, playerIdx)
    : { limpersBefore: 0, playersEnteredBefore: 0 };

  const history = nextState.handHistory;

  // Guard: a raise request when player doesn't have more chips than toCall becomes an all-in call;
  // also a raise request when capped becomes a call.
  let effectiveAction: 'fold' | 'call' | 'raise' = action;
  if (effectiveAction === 'raise' && (player.chips <= toCall || nextState.raisesCount >= 4)) {
    effectiveAction = 'call';
  }

  if (effectiveAction === 'fold') {
    player.isActive = false;
    player.lastAction = 'Fold';
    player.hasActed = true;
    player.streetActions[street].push('fold');
    history.push(`${player.name} folds`);

    nextState.actionLog.push({
      seatIndex: playerIdx,
      playerName: player.name,
      position,
      street,
      action: 'fold',
      amount: 0,
      potBefore,
      currentBetBefore,
      raisesCountBefore,
      raisesCountAfter: nextState.raisesCount,
      facingToCall: toCall,
      isCheckRaise: false,
      isDonkBet: false,
      limpersBefore,
      activePlayersBefore,
      playersEnteredBefore,
    });
  } else if (effectiveAction === 'call') {
    const callAmount = Math.min(player.chips, toCall);
    player.chips -= callAmount;
    player.currentStreetBet += callAmount;
    player.streetBets[street] += callAmount;
    player.totalHandBet += callAmount;
    nextState.pot += callAmount;

    const actionType: 'check' | 'call' = callAmount === 0 ? 'check' : 'call';
    if (actionType === 'check') {
      player.lastAction = 'Check';
      player.streetActions[street].push('check');
      history.push(`${player.name} checks`);
    } else {
      player.lastAction = `Call $${callAmount}`;
      player.streetActions[street].push('call');
      history.push(`${player.name} calls $${callAmount}`);
    }

    player.hasActed = true;
    if (player.chips === 0) {
      player.isAllIn = true;
      history.push(`${player.name} is All-In!`);
    }

    nextState.actionLog.push({
      seatIndex: playerIdx,
      playerName: player.name,
      position,
      street,
      action: actionType,
      amount: callAmount,
      potBefore,
      currentBetBefore,
      raisesCountBefore,
      raisesCountAfter: nextState.raisesCount,
      facingToCall: toCall,
      isCheckRaise: false,
      isDonkBet: false,
      limpersBefore,
      activePlayersBefore,
      playersEnteredBefore,
    });
  } else {
    // Raise / Bet
    const targetBet = nextState.currentBet + limitBetSize;
    const neededAmount = targetBet - player.currentStreetBet;
    const actualAdded = Math.min(player.chips, neededAmount);
    const actualNewBet = player.currentStreetBet + actualAdded;

    const isCheckRaise = !isPreflop && toCall > 0 && player.streetActions[street].includes('check');
    const pfaPlayer = nextState.preflopAggressorId !== null
      ? nextState.players[nextState.preflopAggressorId]
      : null;
    const isDonkBet = !isPreflop &&
      toCall === 0 &&
      nextState.raisesCount === 0 &&
      nextState.preflopAggressorId !== null &&
      nextState.preflopAggressorId !== playerIdx &&
      Boolean(pfaPlayer && pfaPlayer.isActive && !pfaPlayer.hasActed);

    player.chips -= actualAdded;
    player.currentStreetBet = actualNewBet;
    player.streetBets[street] += actualAdded;
    player.totalHandBet += actualAdded;
    nextState.pot += actualAdded;

    const didIncreaseBet = actualNewBet > nextState.currentBet;
    if (didIncreaseBet) {
      nextState.currentBet = actualNewBet;
      nextState.raisesCount += 1;
      if (isPreflop) {
        nextState.preflopAggressorId = playerIdx;
      }
    }

    const isOpeningBet = nextState.raisesCount === 1 && toCall === 0;
    const eventAction: 'bet' | 'raise' = isOpeningBet ? 'bet' : 'raise';

    if (isOpeningBet) {
      player.lastAction = `Bet $${actualNewBet}`;
      player.streetActions[street].push('bet');
      history.push(`${player.name} bets $${actualNewBet}${isDonkBet ? ' (Donk)' : ''}`);
    } else if (nextState.raisesCount >= 4) {
      player.lastAction = `Cap $${actualNewBet}`;
      player.streetActions[street].push('raise');
      history.push(`${player.name} raises to $${actualNewBet} (Capped)`);
    } else {
      player.lastAction = `Raise $${actualNewBet}`;
      player.streetActions[street].push('raise');
      history.push(`${player.name} raises to $${actualNewBet}${isCheckRaise ? ' (Check-Raise)' : ''}`);
    }

    player.hasActed = true;
    if (player.chips === 0) {
      player.isAllIn = true;
      history.push(`${player.name} is All-In!`);
    }

    nextState.actionLog.push({
      seatIndex: playerIdx,
      playerName: player.name,
      position,
      street,
      action: eventAction,
      amount: actualAdded,
      potBefore,
      currentBetBefore,
      raisesCountBefore,
      raisesCountAfter: nextState.raisesCount,
      facingToCall: toCall,
      isCheckRaise,
      isDonkBet,
      limpersBefore,
      activePlayersBefore,
      playersEnteredBefore,
    });

    // Reset 'hasActed' for all other active, non-all-in players since the bet has been raised
    if (didIncreaseBet) {
      nextState.players = nextState.players.map((p, idx) => {
        if (idx === playerIdx) return p;
        if (p.isActive && !p.isAllIn) {
          return { ...p, hasActed: false };
        }
        return p;
      });
    }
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

  for (let i = 0; i < 8; i++) {
    const p = nextState.players[nextPlayerIdx];
    if (p.isActive && !p.isAllIn && !p.hasActed) {
      found = true;
      break;
    }
    nextPlayerIdx = (nextPlayerIdx + 1) % 8;
  }

  if (found) {
    // Edge case: only 1 non-all-in active player remains and they already matched currentBet
    const activeNonAllIn = nextState.players.filter(p => p.isActive && !p.isAllIn);
    if (activeNonAllIn.length <= 1 && activeNonAllIn.every(p => p.currentStreetBet >= nextState.currentBet)) {
      return advanceStreet(nextState);
    }
    nextState.activePlayerIndex = nextPlayerIdx;
    return nextState;
  }

  // If no more players need to act, check if all active, non-all-in players have matched the current bet
  const activeNonAllIn = nextState.players.filter(p => p.isActive && !p.isAllIn);
  const allMatched = activeNonAllIn.every(p => p.currentStreetBet >= nextState.currentBet);

  if (allMatched) {
    return advanceStreet(nextState);
  } else {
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
  const nextState: GameState = {
    ...state,
    deck: [...state.deck],
    communityCards: [...state.communityCards],
    players: state.players.map(clonePlayer),
    handHistory: [...state.handHistory],
    actionLog: [...state.actionLog],
    sawFlopPlayerIds: [...state.sawFlopPlayerIds],
  };
  const history = nextState.handHistory;

  // Reset street-specific state for players
  nextState.players = nextState.players.map(p => ({
    ...p,
    currentStreetBet: 0,
    lastAction: p.isActive ? (p.isAllIn ? 'All-In' : '') : 'Fold',
    hasActed: false,
  }));

  nextState.currentBet = 0;
  nextState.raisesCount = 0;

  if (nextState.currentStreet === 'preflop') {
    // Record exact players who saw the flop
    nextState.sawFlopPlayerIds = nextState.players.filter(p => p.isActive).map(p => p.id);

    // Burn 1, Deal Flop (3 cards)
    nextState.deck.pop(); // burn
    const flop1 = nextState.deck.pop()!;
    const flop2 = nextState.deck.pop()!;
    const flop3 = nextState.deck.pop()!;
    nextState.communityCards = [flop1, flop2, flop3];
    nextState.currentStreet = 'flop';
    history.push(`--- Flop --- [${cardToString(flop1)}] [${cardToString(flop2)}] [${cardToString(flop3)}]`);
  } else if (nextState.currentStreet === 'flop') {
    nextState.deck.pop(); // burn
    const turn = nextState.deck.pop()!;
    nextState.communityCards = [...nextState.communityCards, turn];
    nextState.currentStreet = 'turn';
    history.push(`--- Turn --- [${cardToString(turn)}]`);
  } else if (nextState.currentStreet === 'turn') {
    nextState.deck.pop(); // burn
    const river = nextState.deck.pop()!;
    nextState.communityCards = [...nextState.communityCards, river];
    nextState.currentStreet = 'river';
    history.push(`--- River --- [${cardToString(river)}]`);
  } else if (nextState.currentStreet === 'river') {
    nextState.currentStreet = 'showdown';
    return runShowdown(nextState);
  }

  // Need at least 2 active non-all-in players to have further betting
  const activeNonAllInCount = nextState.players.filter(p => p.isActive && !p.isAllIn).length;
  if (activeNonAllInCount <= 1) {
    history.push('All active players are all-in. Dealing out the rest of the board...');
    while (nextState.communityCards.length < 5) {
      nextState.deck.pop(); // burn
      const card = nextState.deck.pop()!;
      nextState.communityCards = [...nextState.communityCards, card];
    }
    nextState.currentStreet = 'showdown';
    return runShowdown(nextState);
  }

  // First active non-all-in player left of BTN starts post-flop action
  let activeIdx = (nextState.btnIndex + 1) % 8;
  for (let i = 0; i < 8; i++) {
    const p = nextState.players[activeIdx];
    if (p.isActive && !p.isAllIn) {
      nextState.activePlayerIndex = activeIdx;
      break;
    }
    activeIdx = (activeIdx + 1) % 8;
  }

  nextState.handHistory = history;
  return nextState;
}

const RAKE_CAP = 5;
const RAKE_INCREMENT = 10; // $1 per full $10 in the pot (10%), capped at $5, No Flop No Drop

export function calculateRake(pot: number, sawFlop: boolean): number {
  if (!sawFlop || pot < RAKE_INCREMENT) return 0;
  return Math.min(Math.floor(pot / RAKE_INCREMENT), RAKE_CAP);
}

function getTiltTriggerChance(netLoss: number, lostAtShowdown: boolean): number {
  if (netLoss <= TILT_MIN_LOSS) return 0;
  // Scales linearly from 15% just above $28 up to 70% at $64+
  const base = 0.15 + Math.min(1, (netLoss - TILT_MIN_LOSS) / 36) * 0.55;
  return Math.min(0.85, lostAtShowdown ? base * 1.25 : base);
}

function updateTiltAfterHand(
  players: Player[],
  winners: number[],
  reachedShowdown: boolean
): Player[] {
  const winnerSet = new Set(winners);
  return players.map((p, idx) => {
    if (p.isHero) return p;
    const prevTilt = p.tiltHandsRemaining ?? 0;

    // Winning a hand immediately snaps the player out of tilt
    if (winnerSet.has(idx)) {
      return prevTilt > 0 ? { ...p, tiltHandsRemaining: 0 } : p;
    }

    // Big net loss can trigger tilt (or reset decay if already tilted)
    const netLoss = p.totalHandBet;
    if (p.profile.tiltProne && netLoss > TILT_MIN_LOSS) {
      const chance = getTiltTriggerChance(netLoss, reachedShowdown && p.isActive);
      if (Math.random() < chance) {
        return { ...p, tiltHandsRemaining: TILT_DURATION_HANDS };
      }
    }

    // Otherwise decay existing tilt linearly by 1 hand
    if (prevTilt > 0) {
      return { ...p, tiltHandsRemaining: prevTilt - 1 };
    }
    return p;
  });
}

// End hand early because everyone except one folded
function endHandEarly(state: GameState): GameState {
  const nextState: GameState = {
    ...state,
    players: state.players.map(clonePlayer),
    handHistory: [...state.handHistory],
    actionLog: [...state.actionLog],
    sawFlopPlayerIds: [...state.sawFlopPlayerIds],
  };
  const winnerIdx = nextState.players.findIndex(p => p.isActive);
  const winner = nextState.players[winnerIdx];
  const history = nextState.handHistory;

  // Calculate Rake: "No Flop No Drop" rule
  const rakeAmount = calculateRake(nextState.pot, nextState.currentStreet !== 'preflop');

  const netPot = nextState.pot - rakeAmount;
  winner.chips += netPot;
  nextState.rake = rakeAmount;
  nextState.winners = [winnerIdx];
  nextState.winnerDescriptions = ['Everyone else folded'];
  nextState.currentStreet = 'complete';
  nextState.activePlayerIndex = -1;
  nextState.reachedShowdown = false;

  history.push(`${winner.name} wins $${netPot.toFixed(2)} (uncontested). Rake: $${rakeAmount.toFixed(2)}.`);

  nextState.players[winnerIdx] = winner;
  nextState.players = updateTiltAfterHand(nextState.players, nextState.winners, false);
  nextState.handHistory = history;
  return nextState;
}

// Showdown evaluation
function runShowdown(state: GameState): GameState {
  const nextState: GameState = {
    ...state,
    players: state.players.map(clonePlayer),
    handHistory: [...state.handHistory],
    actionLog: [...state.actionLog],
    sawFlopPlayerIds: [...state.sawFlopPlayerIds],
  };
  const history = nextState.handHistory;

  history.push('--- Showdown ---');

  const activePlayers = nextState.players
    .map((p, idx) => {
      if (!p.isActive) return null;
      const handEval = evaluate7CardHand(p.holeCards, nextState.communityCards);
      return { idx, player: p, handEval };
    })
    .filter((x): x is { idx: number; player: Player; handEval: HandEvaluation } => x !== null);

  nextState.players = nextState.players.map((p, idx) => {
    if (p.isActive) {
      return {
        ...p,
        showCards: true,
        handEvaluation: activePlayers.find(ap => ap.idx === idx)?.handEval,
      };
    }
    return p;
  });

  for (const ap of activePlayers) {
    const cardStr1 = cardToString(ap.player.holeCards[0]);
    const cardStr2 = cardToString(ap.player.holeCards[1]);
    history.push(`${ap.player.name} shows [${cardStr1}] [${cardStr2}] (${ap.handEval.name})`);
  }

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

  const rakeAmount = calculateRake(nextState.pot, nextState.currentStreet !== 'preflop');
  const netPot = nextState.pot - rakeAmount;
  const share = Math.round((netPot / winners.length) * 100) / 100;

  nextState.winners = winners;
  nextState.rake = rakeAmount;
  nextState.winnerDescriptions = winners.map(wIdx => {
    const pEval = activePlayers.find(ap => ap.idx === wIdx)!.handEval;
    return pEval.name;
  });

  for (const wIdx of winners) {
    const winnerPlayer = clonePlayer(nextState.players[wIdx]);
    winnerPlayer.chips += share;
    nextState.players[wIdx] = winnerPlayer;
    history.push(`${winnerPlayer.name} wins $${share.toFixed(2)} with ${bestEval.name}`);
  }

  history.push(
    `Total Pot: $${nextState.pot.toFixed(2)}, Rake collected: $${rakeAmount.toFixed(2)}, Net Distributed: $${netPot.toFixed(2)}`
  );

  nextState.currentStreet = 'complete';
  nextState.activePlayerIndex = -1;
  nextState.reachedShowdown = true;
  nextState.players = updateTiltAfterHand(nextState.players, nextState.winners, true);
  nextState.handHistory = history;

  return nextState;
}

// Trigger AI player action
export function triggerAIAction(
  state: GameState,
  historyAwarenessScale: number = 1.0,
  sessionMemory?: SessionMemory
): GameState {
  const activeIdx = state.activePlayerIndex;
  if (activeIdx === -1 || state.currentStreet === 'showdown' || state.currentStreet === 'complete') {
    return state;
  }

  const activePlayer = state.players[activeIdx];
  if (activePlayer.isHero) {
    return state; // Wait for human input
  }

  const toCall = Math.max(0, state.currentBet - activePlayer.currentStreetBet);
  const isPreflop = state.currentStreet === 'preflop';
  const isFlop = state.currentStreet === 'flop';
  const minBetSize = (isPreflop || isFlop) ? 4 : 8;

  const tiltLevel = (activePlayer.tiltHandsRemaining ?? 0) / TILT_DURATION_HANDS;

  const decision = makeAIDecision({
    profile: activePlayer.profile,
    holeCards: activePlayer.holeCards,
    communityCards: state.communityCards,
    street: state.currentStreet as BettingStreet,
    toCall,
    currentBet: state.currentBet,
    raisesCount: state.raisesCount,
    btnIndex: state.btnIndex,
    seatIndex: activeIdx,
    potSize: state.pot,
    minRaise: minBetSize,
    players: state.players,
    historyAwarenessScale,
    preflopAggressorId: state.preflopAggressorId,
    actionLog: state.actionLog,
    sessionMemory,
    tiltLevel,
  });

  return processAction(state, decision);
}

/**
 * Synchronously resolves all remaining AI turns until the hand completes
 * (or until it becomes Hero's turn, if Hero is still active).
 */
export function fastForwardHand(
  state: GameState,
  historyAwarenessScale: number = 1.0,
  sessionMemory?: SessionMemory
): GameState {
  let current = state;
  let guard = 0;
  while (
    current.currentStreet !== 'complete' &&
    current.activePlayerIndex !== -1 &&
    !current.players[current.activePlayerIndex].isHero &&
    guard < 250
  ) {
    current = triggerAIAction(current, historyAwarenessScale, sessionMemory);
    guard++;
  }
  return current;
}
