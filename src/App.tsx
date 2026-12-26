import type React from 'react';
import { useState, useEffect, useRef } from 'react';
import { Coins, Sparkles, ChevronLeft, ChevronRight } from 'lucide-react';

import { PokerTable } from './components/PokerTable';
import { HandHistory } from './components/HandHistory';
import { StatsPanel } from './components/StatsPanel';
import { SettingsPanel } from './components/SettingsPanel';

import {
  createInitialState,
  startHand,
  processAction,
  triggerAIAction
} from './poker/gameEngine';
import type { GameState } from './poker/gameEngine';
import { makeAIDecision } from './poker/ai';

export const App: React.FC = () => {
  const [gameState, setGameState] = useState<GameState>(createInitialState());
  const [speed, setSpeed] = useState<number>(800); // speed delay in ms
  const [autoPlayHero, setAutoPlayHero] = useState<boolean>(false);
  const [autoNextHand, setAutoNextHand] = useState<boolean>(false);
  const [sidebarCollapsed, setSidebarCollapsed] = useState<boolean>(false);
  const [historyAwarenessScale, setHistoryAwarenessScale] = useState<number>(1.0);
  const [debugMode, setDebugMode] = useState<boolean>(false);
  
  // Session statistics state
  const [handsPlayed, setHandsPlayed] = useState<number>(0);
  const [handsWon, setHandsWon] = useState<number>(0);
  const [flopsSeen, setFlopsSeen] = useState<number>(0);
  const [totalRake, setTotalRake] = useState<number>(0);
  
  // Track which hand numbers have had their stats processed
  const processedHandNumRef = useRef<number>(0);
  const nextHandTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Reset all players' stack sizes to $400
  const handleResetChips = () => {
    setGameState(prev => ({
      ...prev,
      players: prev.players.map(p => ({ ...p, chips: 400 }))
    }));
    // Reset stats
    setHandsPlayed(0);
    setHandsWon(0);
    setFlopsSeen(0);
    setTotalRake(0);
    processedHandNumRef.current = 0;
  };

  // Perform a user action (Hero turn)
  const handleHeroAction = (action: 'fold' | 'call' | 'raise') => {
    setGameState(prev => processAction(prev, action));
  };

  // Start a new hand
  const handleStartHand = () => {
    if (nextHandTimeoutRef.current) {
      clearTimeout(nextHandTimeoutRef.current);
    }
    setGameState(prev => startHand(prev));
  };

  // Statistics Aggregation: triggers when hand is complete
  useEffect(() => {
    const isComplete = gameState.currentStreet === 'complete';
    const handNum = gameState.handCount;
    
    if (isComplete && handNum > 0 && processedHandNumRef.current < handNum) {
      processedHandNumRef.current = handNum;
      
      // Update statistics
      setHandsPlayed(prev => prev + 1);
      setTotalRake(prev => prev + gameState.rake);
      
      if (gameState.winners.includes(0)) {
        setHandsWon(prev => prev + 1);
      }
      
      // Did we see the flop? (i.e. did we deal at least 3 community cards during the hand?)
      if (gameState.communityCards.length >= 3) {
        setFlopsSeen(prev => prev + 1);
      }
    }
  }, [gameState.currentStreet, gameState.handCount, gameState.winners, gameState.rake, gameState.communityCards.length]);

  // Main Simulation loop: manages AI turns and Auto-Play Hero actions
  useEffect(() => {
    const isComplete = gameState.currentStreet === 'complete';
    if (isComplete) {
      // If Auto next hand is enabled, schedule next hand
      if (autoNextHand) {
        nextHandTimeoutRef.current = setTimeout(() => {
          handleStartHand();
        }, 2200); // 2.2 second delay for reading results
      }
      return;
    }

    const activeIdx = gameState.activePlayerIndex;
    if (activeIdx === -1) return; // Wait for transitions

    const activePlayer = gameState.players[activeIdx];
    
    // AI Turn or Auto-Play Hero Turn
    const isAITurn = !activePlayer.isHero;
    const isAutoHeroTurn = activePlayer.isHero && autoPlayHero;

    if (isAITurn || isAutoHeroTurn) {
      const timer = setTimeout(() => {
        if (isAITurn) {
          // Process AI action
          setGameState(prev => triggerAIAction(prev, historyAwarenessScale));
        } else {
          // Process Auto-Play Hero action using a STANDARD profile decision maker
          const heroAIProfile = {
            name: "Hero (Auto)",
            style: 'STANDARD' as const,
            isPositionAware: true,
            baseChenThreshold: 6.5,
            raiseChenThreshold: 8.5,
            randomnessFactor: 1.0,
            postFlopAggression: 0.50,
            historyAwareness: 0.60
          };
          
          const isPreflop = gameState.currentStreet === 'preflop';
          const isFlop = gameState.currentStreet === 'flop';
          const minBetSize = (isPreflop || isFlop) ? 4 : 8;
          const toCall = gameState.currentBet - activePlayer.currentStreetBet;

          const decision = makeAIDecision({
            profile: heroAIProfile,
            holeCards: activePlayer.holeCards,
            communityCards: gameState.communityCards,
            street: gameState.currentStreet as 'preflop' | 'flop' | 'turn' | 'river',
            toCall,
            currentBet: gameState.currentBet,
            raisesCount: gameState.raisesCount,
            btnIndex: gameState.btnIndex,
            seatIndex: 0,
            potSize: gameState.pot,
            minRaise: minBetSize,
            players: gameState.players,
            historyAwarenessScale
          });

          setGameState(prev => processAction(prev, decision));
        }
      }, speed);

      return () => clearTimeout(timer);
    }
  }, [
    gameState.currentStreet,
    gameState.activePlayerIndex,
    gameState.currentBet,
    gameState.raisesCount,
    gameState.btnIndex,
    gameState.pot,
    gameState.communityCards,
    speed,
    autoPlayHero,
    autoNextHand,
    historyAwarenessScale
  ]);

  // Clean up timeouts on unmount
  useEffect(() => {
    return () => {
      if (nextHandTimeoutRef.current) clearTimeout(nextHandTimeoutRef.current);
    };
  }, []);

  return (
    <div className={`app-container ${sidebarCollapsed ? 'sidebar-collapsed' : ''}`}>
      <header>
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
          <Sparkles size={20} style={{ color: 'var(--accent-cyan)' }} />
          <h1>Limit Poker Simulator</h1>
        </div>
        <div className="header-meta" style={{ alignItems: 'center' }}>
          <button
            onClick={() => setSidebarCollapsed(!sidebarCollapsed)}
            className="btn btn-call"
            style={{
              width: 'auto',
              padding: '4px 10px',
              fontSize: '0.75rem',
              display: 'flex',
              flexDirection: 'row',
              gap: '6px',
              alignItems: 'center',
              cursor: 'pointer',
              minHeight: '28px'
            }}
          >
            {sidebarCollapsed ? <ChevronLeft size={14} /> : <ChevronRight size={14} />}
            <span>{sidebarCollapsed ? 'Show Logs' : 'Hide Logs'}</span>
          </button>
          <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
            <Coins size={16} style={{ color: 'var(--accent-emerald)' }} />
            <span>Chips: <strong style={{ color: 'var(--accent-emerald)' }}>${gameState.players[0].chips.toFixed(2)}</strong></span>
          </div>
          <div style={{ display: 'flex', alignItems: 'center' }}>
            <span>Hands Played: <strong>{handsPlayed}</strong></span>
          </div>
        </div>
      </header>

      <main className="main-content">
        <PokerTable
          gameState={gameState}
          onAction={handleHeroAction}
          onStartHand={handleStartHand}
          debugMode={debugMode}
        />

        <div className="panels-grid">
          <StatsPanel
            handsPlayed={handsPlayed}
            handsWon={handsWon}
            flopsSeen={flopsSeen}
            totalRake={totalRake}
            heroChips={gameState.players[0].chips}
            startingChips={400}
            players={gameState.players}
          />
          <SettingsPanel
            speed={speed}
            setSpeed={setSpeed}
            autoPlayHero={autoPlayHero}
            setAutoPlayHero={setAutoPlayHero}
            autoNextHand={autoNextHand}
            setAutoNextHand={setAutoNextHand}
            historyAwarenessScale={historyAwarenessScale}
            setHistoryAwarenessScale={setHistoryAwarenessScale}
            debugMode={debugMode}
            setDebugMode={setDebugMode}
            onResetChips={handleResetChips}
          />
        </div>
      </main>

      <aside className="sidebar">
        <HandHistory logs={gameState.handHistory} />
      </aside>
    </div>
  );
};

export default App;
