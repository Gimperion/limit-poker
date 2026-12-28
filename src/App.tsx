import type React from 'react';
import { useState, useEffect, useRef, useMemo, useCallback } from 'react';
import { Coins, Database, Sparkles, ChevronLeft, ChevronRight } from 'lucide-react';

import { PokerTable } from './components/PokerTable';
import { TrainingSidebar } from './components/TrainingSidebar';
import { StatsPanel } from './components/StatsPanel';
import { SettingsPanel } from './components/SettingsPanel';
import { LLMHandReviewModal } from './components/LLMHandReviewModal';
import { HandHistoryDatabaseModal } from './components/HandHistoryDatabaseModal';

import {
  createInitialState,
  startHand,
  processAction,
  triggerAIAction,
  fastForwardHand,
} from './poker/gameEngine';
import type { GameState } from './poker/gameEngine';
import { makeAIDecision } from './poker/ai';
import {
  createEmptySessionMemory,
  recordCompletedHand,
} from './poker/sessionMemory';
import type { SessionMemory } from './poker/sessionMemory';
import {
  loadHeroPreflopTargets,
  saveHeroPreflopTargets,
} from './poker/preflopModel';
import type { HeroPreflopTargets } from './poker/preflopModel';
import {
  createEmptySessionReview,
  buildHeroImageSnapshot,
  startPendingHandReview,
  captureHeroDecisionSnapshot,
  recordHeroDecisionSnapshot,
  finalizeHandReview,
  toggleHandBookmark,
} from './poker/handReview';
import type { ReviewedHand, SessionReviewState } from './poker/handReview';
import type { SavedLLMReview } from './poker/llmReview';
import {
  getHandReviewKey,
  loadSavedLLMReviews,
  saveSavedLLMReviews,
  persistLLMReviewToDisk,
  fetchSavedLLMReviewsFromDisk,
} from './poker/llmReview';
import { estimateAllOpponentRanges } from './poker/rangeEstimator';
import {
  buildPersistHandPayload,
  createSessionId,
  fetchHandsFromDb,
  saveHandToDb,
  setHandBookmarkInDb,
} from './poker/handHistoryDb';

interface SimState {
  gameState: GameState;
  sessionMemory: SessionMemory;
  sessionReview: SessionReviewState;
}

const HERO_AUTO_PROFILE = {
  name: 'Hero (Auto)',
  style: 'TAG' as const,
  isPositionAware: true,
  baseChenThreshold: 5.0,
  raiseChenThreshold: 8.0,
  randomnessFactor: 0.9,
  postFlopAggression: 0.65,
  historyAwareness: 0.75,
};

export const App: React.FC = () => {
  const [simState, setSimState] = useState<SimState>(() => ({
    gameState: createInitialState(),
    sessionMemory: createEmptySessionMemory(),
    sessionReview: createEmptySessionReview(),
  }));
  const { gameState, sessionMemory, sessionReview } = simState;

  const [speed, setSpeed] = useState<number>(800);
  const [autoPlayHero, setAutoPlayHero] = useState<boolean>(false);
  const [autoNextHand, setAutoNextHand] = useState<boolean>(false);
  const [autoFastForwardOnFold, setAutoFastForwardOnFold] = useState<boolean>(false);
  const [sidebarCollapsed, setSidebarCollapsed] = useState<boolean>(false);
  const [historyAwarenessScale, setHistoryAwarenessScale] = useState<number>(1.0);
  const [debugMode, setDebugMode] = useState<boolean>(false);
  const [heroTargets, setHeroTargets] = useState<HeroPreflopTargets>(loadHeroPreflopTargets);
  const [reviewingHand, setReviewingHand] = useState<ReviewedHand | null>(null);
  const [showHandDb, setShowHandDb] = useState<boolean>(false);
  const [sessionId, setSessionId] = useState<string>(() => createSessionId());
  const [totalDbHands, setTotalDbHands] = useState<number>(0);
  const [savedLLMReviews, setSavedLLMReviews] = useState<Record<string, SavedLLMReview>>(loadSavedLLMReviews);
  // Session-only in-memory OpenRouter API key (never persisted to localStorage)
  const [openRouterSessionKey, setOpenRouterSessionKey] = useState<string>('');
  const lastSavedDbKeyRef = useRef<string>('');

  const handleSaveLLMReview = useCallback((review: SavedLLMReview) => {
    setSavedLLMReviews(prev => {
      const next = { ...prev, [review.reviewKey]: review };
      saveSavedLLMReviews(next);
      return next;
    });
    // Persist permanently to data/llm-reviews/<reviewKey>.json (uncapped archive for future leak analysis)
    void persistLLMReviewToDisk(review);
  }, []);

  // Hydrate saved AI reviews from disk archive on startup (merges with localStorage cache)
  useEffect(() => {
    let active = true;
    fetchSavedLLMReviewsFromDisk().then(({ reviews }) => {
      if (!active || Object.keys(reviews).length === 0) return;
      setSavedLLMReviews(prev => {
        const merged: Record<string, SavedLLMReview> = { ...prev };
        for (const [key, diskRec] of Object.entries(reviews)) {
          if (!merged[key] || diskRec.updatedAt >= merged[key].updatedAt) {
            merged[key] = diskRec;
          }
        }
        return merged;
      });
    });
    return () => {
      active = false;
    };
  }, []);

  // Load initial hand count from local SQLite database on startup
  useEffect(() => {
    let active = true;
    fetchHandsFromDb({ pageSize: 1 }).then(res => {
      if (active && res) {
        setTotalDbHands(res.totalAllHands);
      }
    });
    return () => {
      active = false;
    };
  }, []);

  // Automatically persist every completed hand to local SQLite database
  useEffect(() => {
    if (gameState.currentStreet !== 'complete' || gameState.handCount === 0) return;
    const completed = sessionReview.lastCompletedHand;
    if (!completed || completed.handCount !== gameState.handCount) return;

    const saveKey = `${sessionId}:${completed.handCount}`;
    if (lastSavedDbKeyRef.current === saveKey) return;
    lastSavedDbKeyRef.current = saveKey;

    const payload = buildPersistHandPayload({
      sessionId,
      gameState,
      reviewedHand: completed,
      isAutoHero: autoPlayHero && completed.decisionSnapshots.length === 0,
    });

    void saveHandToDb(payload).then(res => {
      if (res) {
        setTotalDbHands(res.totalAllHands);
      }
    });
  }, [gameState, sessionReview.lastCompletedHand, sessionId, autoPlayHero]);

  const handleDeleteLLMReview = useCallback((reviewKey: string) => {
    setSavedLLMReviews(prev => {
      if (!(reviewKey in prev)) return prev;
      const next = { ...prev };
      delete next[reviewKey];
      saveSavedLLMReviews(next);
      return next;
    });
  }, []);

  const nextHandTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const handleUpdateTargets = useCallback((next: HeroPreflopTargets) => {
    setHeroTargets(next);
    saveHeroPreflopTargets(next);
  }, []);

  // Atomically update gameState, sessionMemory, and sessionReview
  const commitTransition = useCallback(
    (
      fn: (prev: SimState) => {
        nextGame: GameState;
        nextReview?: SessionReviewState;
      }
    ) => {
      setSimState(prev => {
        const { nextGame, nextReview: customReview } = fn(prev);
        let nextReview = customReview ?? prev.sessionReview;
        const nextMemory =
          nextGame.currentStreet === 'complete'
            ? recordCompletedHand(prev.sessionMemory, nextGame)
            : prev.sessionMemory;
        if (nextGame.currentStreet === 'complete') {
          nextReview = finalizeHandReview(nextReview, nextGame);
        }
        return {
          gameState: nextGame,
          sessionMemory: nextMemory,
          sessionReview: nextReview,
        };
      });
    },
    []
  );

  // Reset all players' stack sizes to $400 and clear session stats & review (starts a fresh DB session)
  const handleResetChips = useCallback(() => {
    setSessionId(createSessionId());
    lastSavedDbKeyRef.current = '';
    setSimState(prev => ({
      gameState: {
        ...prev.gameState,
        handCount: 0,
        players: prev.gameState.players.map(p => ({ ...p, chips: 400 })),
      },
      sessionMemory: createEmptySessionMemory(),
      sessionReview: createEmptySessionReview(),
    }));
  }, []);

  // Toggle manual bookmark on a hand in Session Review (and sync to SQLite if already completed)
  const handleToggleBookmark = useCallback(
    (handCount: number) => {
      setSimState(prev => ({
        ...prev,
        sessionReview: toggleHandBookmark(prev.sessionReview, handCount),
      }));
      void setHandBookmarkInDb({ sessionId, handNumber: handCount });
    },
    [sessionId]
  );

  // Sync bookmark changes triggered inside the Hand History Database modal back into current session
  const handleDbBookmarkChanged = useCallback(
    (handSessionId: string, handNumber: number, isBookmarked: boolean) => {
      if (handSessionId !== sessionId) return;
      setSimState(prev => {
        const currentIsBookmarked =
          prev.sessionReview.notableHands.some(h => h.handCount === handNumber && h.isBookmarked) ||
          (prev.sessionReview.lastCompletedHand?.handCount === handNumber &&
            prev.sessionReview.lastCompletedHand.isBookmarked);
        if (currentIsBookmarked === isBookmarked) return prev;
        return {
          ...prev,
          sessionReview: toggleHandBookmark(prev.sessionReview, handNumber),
        };
      });
    },
    [sessionId]
  );

  // Start a new hand
  const handleStartHand = useCallback(() => {
    if (nextHandTimeoutRef.current) {
      clearTimeout(nextHandTimeoutRef.current);
      nextHandTimeoutRef.current = null;
    }
    commitTransition(prev => {
      const heroStartChips = prev.gameState.players[0].chips <= 0 ? 400 : prev.gameState.players[0].chips;
      const heroImageBeforeHand = buildHeroImageSnapshot(prev.sessionMemory.byPlayer[0]);
      const nextGame = startHand(prev.gameState);
      const nextReview = startPendingHandReview(
        prev.sessionReview,
        nextGame.handCount,
        heroStartChips,
        heroImageBeforeHand
      );
      return { nextGame, nextReview };
    });
  }, [commitTransition]);

  // Perform a manual user action (Hero turn) + capture full decision snapshot for Session & AI Review
  const handleHeroAction = useCallback(
    (action: 'fold' | 'call' | 'raise') => {
      commitTransition(prev => {
        const currentRanges = estimateAllOpponentRanges(prev.gameState);
        const pendingSameHand =
          prev.sessionReview.pending &&
          prev.sessionReview.pending.handCount === prev.gameState.handCount
            ? prev.sessionReview.pending
            : null;
        const turnIndex = (pendingSameHand?.decisionSnapshots.length ?? 0) + 1;
        const lastActionLogIndex = pendingSameHand?.lastActionLogIndex ?? 0;

        const snapshot = captureHeroDecisionSnapshot({
          state: prev.gameState,
          action,
          heroTargets,
          opponentRanges: currentRanges,
          turnIndex,
          lastActionLogIndex,
        });

        const afterHero = processAction(prev.gameState, action);
        const nextReview = recordHeroDecisionSnapshot(
          prev.sessionReview,
          prev.gameState,
          snapshot,
          afterHero.actionLog.length
        );

        const nextGame =
          action === 'fold' && autoFastForwardOnFold && afterHero.currentStreet !== 'complete'
            ? fastForwardHand(afterHero, historyAwarenessScale, prev.sessionMemory)
            : afterHero;
        return { nextGame, nextReview };
      });
    },
    [commitTransition, autoFastForwardOnFold, historyAwarenessScale, heroTargets]
  );

  // Manual Fast-Forward when Hero folded
  const handleFastForward = useCallback(() => {
    commitTransition(prev => ({
      nextGame: fastForwardHand(prev.gameState, historyAwarenessScale, prev.sessionMemory),
    }));
  }, [commitTransition, historyAwarenessScale]);

  // Memoize opponent preflop ranges (only recomputes when preflop actions or known dead cards change)
  const preflopActionCount = gameState.actionLog.reduce(
    (acc, ev) => (ev.street === 'preflop' ? acc + 1 : acc),
    0
  );
  const opponentRanges = useMemo(
    () => estimateAllOpponentRanges(gameState),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [gameState.handCount, preflopActionCount, gameState.communityCards.length]
  );

  // Main Simulation loop: manages AI turns and Auto-Play Hero actions
  useEffect(() => {
    const isComplete = gameState.currentStreet === 'complete';
    if (isComplete) {
      if (autoNextHand && !reviewingHand && !showHandDb) {
        nextHandTimeoutRef.current = setTimeout(() => {
          handleStartHand();
        }, 2200);
      }
      return () => {
        if (nextHandTimeoutRef.current) {
          clearTimeout(nextHandTimeoutRef.current);
          nextHandTimeoutRef.current = null;
        }
      };
    }

    const activeIdx = gameState.activePlayerIndex;
    if (activeIdx === -1) return;

    const activePlayer = gameState.players[activeIdx];
    const isAITurn = !activePlayer.isHero;
    const isAutoHeroTurn = activePlayer.isHero && autoPlayHero;

    if (isAITurn || isAutoHeroTurn) {
      const timer = setTimeout(() => {
        if (isAITurn) {
          commitTransition(prev => ({
            nextGame: triggerAIAction(prev.gameState, historyAwarenessScale, prev.sessionMemory),
          }));
        } else {
          commitTransition(prev => {
            const g = prev.gameState;
            const heroPlayer = g.players[0];
            if (g.activePlayerIndex !== 0 || g.currentStreet === 'complete' || g.currentStreet === 'showdown') {
              return { nextGame: g };
            }
            const isPreflop = g.currentStreet === 'preflop';
            const isFlop = g.currentStreet === 'flop';
            const minBetSize = (isPreflop || isFlop) ? 4 : 8;
            const toCall = Math.max(0, g.currentBet - heroPlayer.currentStreetBet);

            const decision = makeAIDecision({
              profile: HERO_AUTO_PROFILE,
              holeCards: heroPlayer.holeCards,
              communityCards: g.communityCards,
              street: g.currentStreet,
              toCall,
              currentBet: g.currentBet,
              raisesCount: g.raisesCount,
              btnIndex: g.btnIndex,
              seatIndex: 0,
              potSize: g.pot,
              minRaise: minBetSize,
              players: g.players,
              historyAwarenessScale,
              preflopAggressorId: g.preflopAggressorId,
              actionLog: g.actionLog,
              sessionMemory: prev.sessionMemory,
            });

            const afterHero = processAction(g, decision);
            const nextGame =
              decision === 'fold' && autoFastForwardOnFold && afterHero.currentStreet !== 'complete'
                ? fastForwardHand(afterHero, historyAwarenessScale, prev.sessionMemory)
                : afterHero;
            return { nextGame };
          });
        }
      }, speed);

      return () => clearTimeout(timer);
    }
  }, [
    gameState.handCount,
    gameState.currentStreet,
    gameState.activePlayerIndex,
    gameState.currentBet,
    gameState.raisesCount,
    gameState.pot,
    gameState.players,
    speed,
    autoPlayHero,
    autoNextHand,
    autoFastForwardOnFold,
    historyAwarenessScale,
    reviewingHand,
    showHandDb,
    commitTransition,
    handleStartHand,
  ]);

  const lastHandForAIReview =
    sessionReview.lastCompletedHand &&
    sessionReview.lastCompletedHand.decisionSnapshots.length > 0
      ? sessionReview.lastCompletedHand
      : null;
  const lastHandHasSavedAIReview = Boolean(
    lastHandForAIReview && savedLLMReviews[getHandReviewKey(lastHandForAIReview)]
  );

  return (
    <div className={`app-container ${sidebarCollapsed ? 'sidebar-collapsed' : ''}`}>
      <header>
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
          <Sparkles size={20} style={{ color: 'var(--accent-cyan)' }} />
          <h1>Limit Poker Simulator</h1>
        </div>
        <div className="header-meta" style={{ alignItems: 'center' }}>
          <button
            type="button"
            onClick={() => setShowHandDb(true)}
            className="btn db-header-btn"
            style={{
              width: 'auto',
              padding: '4px 11px',
              fontSize: '0.75rem',
              display: 'flex',
              flexDirection: 'row',
              gap: '6px',
              alignItems: 'center',
              cursor: 'pointer',
              minHeight: '28px',
            }}
            title="Browse all saved hands across every session (local SQLite database)"
          >
            <Database size={14} />
            <span>Hand DB</span>
            <span className="db-header-count">{totalDbHands}</span>
          </button>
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
              minHeight: '28px',
            }}
          >
            {sidebarCollapsed ? <ChevronLeft size={14} /> : <ChevronRight size={14} />}
            <span>{sidebarCollapsed ? 'Show Panel' : 'Hide Panel'}</span>
          </button>
          <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
            <Coins size={16} style={{ color: 'var(--accent-emerald)' }} />
            <span>
              Chips: <strong style={{ color: 'var(--accent-emerald)' }}>${gameState.players[0].chips.toFixed(2)}</strong>
            </span>
          </div>
          <div style={{ display: 'flex', alignItems: 'center' }}>
            <span>Hands Played: <strong>{sessionMemory.hero.handsPlayed}</strong></span>
          </div>
        </div>
      </header>

      <main className="main-content">
        <PokerTable
          gameState={gameState}
          onAction={handleHeroAction}
          onStartHand={handleStartHand}
          onFastForward={handleFastForward}
          onOpenAIReview={
            lastHandForAIReview ? () => setReviewingHand(lastHandForAIReview) : undefined
          }
          hasSavedAIReview={lastHandHasSavedAIReview}
          opponentRanges={opponentRanges}
          debugMode={debugMode}
        />

        <div className="panels-grid">
          <StatsPanel
            heroStats={sessionMemory.hero}
            heroTargets={heroTargets}
            heroChips={gameState.players[0].chips}
            startingChips={400}
            players={gameState.players}
            debugMode={debugMode}
          />
          <SettingsPanel
            speed={speed}
            setSpeed={setSpeed}
            autoPlayHero={autoPlayHero}
            setAutoPlayHero={setAutoPlayHero}
            autoNextHand={autoNextHand}
            setAutoNextHand={setAutoNextHand}
            autoFastForwardOnFold={autoFastForwardOnFold}
            setAutoFastForwardOnFold={setAutoFastForwardOnFold}
            historyAwarenessScale={historyAwarenessScale}
            setHistoryAwarenessScale={setHistoryAwarenessScale}
            debugMode={debugMode}
            setDebugMode={setDebugMode}
            onResetChips={handleResetChips}
          />
        </div>
      </main>

      <aside className="sidebar">
        <TrainingSidebar
          gameState={gameState}
          opponentRanges={opponentRanges}
          heroTargets={heroTargets}
          onUpdateTargets={handleUpdateTargets}
          heroStats={sessionMemory.hero}
          reviewState={sessionReview}
          savedLLMReviews={savedLLMReviews}
          totalDbHands={totalDbHands}
          onOpenHandDb={() => setShowHandDb(true)}
          onToggleBookmark={handleToggleBookmark}
          onOpenAIReview={hand => setReviewingHand(hand)}
        />
      </aside>

      {showHandDb && (
        <HandHistoryDatabaseModal
          currentSessionId={sessionId}
          isAiModalOpen={Boolean(reviewingHand)}
          onOpenAIReview={hand => setReviewingHand(hand)}
          onBookmarkChanged={handleDbBookmarkChanged}
          onTotalHandsChanged={setTotalDbHands}
          onClose={() => setShowHandDb(false)}
        />
      )}

      {reviewingHand && (
        <LLMHandReviewModal
          key={getHandReviewKey(reviewingHand)}
          hand={reviewingHand}
          savedReview={savedLLMReviews[getHandReviewKey(reviewingHand)]}
          onSaveReview={handleSaveLLMReview}
          onDeleteReview={handleDeleteLLMReview}
          sessionApiKey={openRouterSessionKey}
          onChangeSessionApiKey={setOpenRouterSessionKey}
          onClose={() => setReviewingHand(null)}
        />
      )}
    </div>
  );
};

export default App;
