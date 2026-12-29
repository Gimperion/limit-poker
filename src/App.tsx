import type React from 'react';
import { useState, useEffect, useRef, useMemo, useCallback } from 'react';
import { ChartColumn, Coins, Database, Sparkles, ChevronLeft, ChevronRight, SlidersHorizontal } from 'lucide-react';

import { PokerTable } from './components/PokerTable';
import { TrainingSidebar } from './components/TrainingSidebar';
import { MetricsSettingsModal } from './components/MetricsSettingsModal';
import { LLMHandReviewModal } from './components/LLMHandReviewModal';
import { HandHistoryDatabaseModal } from './components/HandHistoryDatabaseModal';
import { AnalysisDashboard } from './components/analysis/AnalysisDashboard';

import {
  STARTING_CHIPS,
  createInitialState,
  getRandomButtonIndex,
  getSeatPosition,
  startHand,
  processAction,
  triggerAIAction,
  fastForwardHand,
} from './poker/gameEngine';
import type { GameState } from './poker/gameEngine';
import {
  DEFAULT_SIM_SETTINGS,
  SIDEBAR_DEFAULT_WIDTH,
  SIDEBAR_MAX_WIDTH,
  SIDEBAR_MIN_WIDTH,
  loadSimSettings,
  saveSimSettings,
} from './poker/simSettings';
import type { SimSettings } from './poker/simSettings';
import { makeAIDecision } from './poker/ai';
import {
  createEmptySessionMemory,
  recordCompletedHand,
  syncSessionMemoryForTable,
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
  applyHandLeaksToSessionReview,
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
  updateHandLeaksInDb,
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
  const [simState, setSimState] = useState<SimState>(() => {
    const initialGame = createInitialState();
    return {
      gameState: initialGame,
      sessionMemory: syncSessionMemoryForTable(createEmptySessionMemory(), initialGame.players),
      sessionReview: createEmptySessionReview(),
    };
  });
  const { gameState, sessionMemory, sessionReview } = simState;

  const [simSettings, setSimSettings] = useState<SimSettings>(loadSimSettings);
  const {
    speed,
    autoPlayHero,
    autoNextHand,
    autoNextHandDelayMs,
    autoFastForwardOnFold,
    sidebarCollapsed,
    sidebarWidth,
    historyAwarenessScale,
    debugMode,
  } = simSettings;

  const updateSimSettings = useCallback((patch: Partial<SimSettings>) => {
    setSimSettings(prev => ({ ...prev, ...patch }));
  }, []);

  const setSpeed = useCallback((val: number) => updateSimSettings({ speed: val }), [updateSimSettings]);
  const setAutoPlayHero = useCallback((val: boolean) => updateSimSettings({ autoPlayHero: val }), [updateSimSettings]);
  const setAutoFastForwardOnFold = useCallback(
    (val: boolean) => updateSimSettings({ autoFastForwardOnFold: val }),
    [updateSimSettings]
  );
  const setSidebarCollapsed = useCallback(
    (val: boolean) => updateSimSettings({ sidebarCollapsed: val }),
    [updateSimSettings]
  );
  const setSidebarWidth = useCallback(
    (val: number) => {
      const clamped = Math.round(
        Math.max(SIDEBAR_MIN_WIDTH, Math.min(SIDEBAR_MAX_WIDTH, val))
      );
      updateSimSettings({ sidebarWidth: clamped });
    },
    [updateSimSettings]
  );
  const setHistoryAwarenessScale = useCallback(
    (val: number) => updateSimSettings({ historyAwarenessScale: val }),
    [updateSimSettings]
  );
  const setDebugMode = useCallback((val: boolean) => updateSimSettings({ debugMode: val }), [updateSimSettings]);
  const setAutoNextHandDelayMs = useCallback(
    (val: number) => updateSimSettings({ autoNextHandDelayMs: val }),
    [updateSimSettings]
  );

  const [autoNextPausedForHand, setAutoNextPausedForHand] = useState<boolean>(false);
  const [autoNextCountdown, setAutoNextCountdown] = useState<{
    handCount: number;
    remainingMs: number;
  } | null>(null);

  const setAutoNextHand = useCallback(
    (val: boolean) => {
      setAutoNextPausedForHand(false);
      updateSimSettings({ autoNextHand: val });
    },
    [updateSimSettings]
  );

  const handleResetSettings = useCallback(() => {
    setAutoNextPausedForHand(false);
    setSimSettings({ ...DEFAULT_SIM_SETTINGS });
  }, []);

  // Automatically persist simulation settings across sessions
  useEffect(() => {
    saveSimSettings(simSettings);
  }, [simSettings]);

  const [heroTargets, setHeroTargets] = useState<HeroPreflopTargets>(loadHeroPreflopTargets);
  const [reviewingHand, setReviewingHand] = useState<ReviewedHand | null>(null);
  const [showHandDb, setShowHandDb] = useState<boolean>(false);
  const [showAnalysis, setShowAnalysis] = useState<boolean>(false);
  const [showMetricsSettings, setShowMetricsSettings] = useState<boolean>(false);
  const [isResizingSidebar, setIsResizingSidebar] = useState<boolean>(false);
  const resizeDragRef = useRef<{ startX: number; startWidth: number } | null>(null);
  const [sessionId, setSessionId] = useState<string>(() => createSessionId());

  const handleSidebarResizeStart = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (e.button !== 0) return;
      e.preventDefault();
      resizeDragRef.current = { startX: e.clientX, startWidth: sidebarWidth };
      setIsResizingSidebar(true);
    },
    [sidebarWidth]
  );

  const handleSidebarResizeKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLDivElement>) => {
      const step = e.shiftKey ? 32 : 16;
      if (e.key === 'ArrowLeft') {
        e.preventDefault();
        setSidebarWidth(sidebarWidth + step);
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        setSidebarWidth(sidebarWidth - step);
      } else if (e.key === 'Home') {
        e.preventDefault();
        setSidebarWidth(SIDEBAR_MIN_WIDTH);
      } else if (e.key === 'End') {
        e.preventDefault();
        setSidebarWidth(SIDEBAR_MAX_WIDTH);
      } else if (e.key === 'Enter' || e.key === ' ' || e.key === '0') {
        e.preventDefault();
        setSidebarWidth(SIDEBAR_DEFAULT_WIDTH);
      }
    },
    [sidebarWidth, setSidebarWidth]
  );

  useEffect(() => {
    if (!isResizingSidebar) return;

    const handlePointerMove = (e: PointerEvent) => {
      const drag = resizeDragRef.current;
      if (!drag) return;
      const deltaX = drag.startX - e.clientX;
      setSidebarWidth(drag.startWidth + deltaX);
    };

    const handlePointerEnd = () => {
      resizeDragRef.current = null;
      setIsResizingSidebar(false);
    };

    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';
    window.addEventListener('pointermove', handlePointerMove);
    window.addEventListener('pointerup', handlePointerEnd);
    window.addEventListener('pointercancel', handlePointerEnd);

    return () => {
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
      window.removeEventListener('pointermove', handlePointerMove);
      window.removeEventListener('pointerup', handlePointerEnd);
      window.removeEventListener('pointercancel', handlePointerEnd);
    };
  }, [isResizingSidebar, setSidebarWidth]);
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
    // Sync LLM-classified leak tags into current session review state & SQLite database
    setSimState(prev => ({
      ...prev,
      sessionReview: applyHandLeaksToSessionReview(
        prev.sessionReview,
        review.hand,
        review.hand.flags
      ),
    }));
    void updateHandLeaksInDb({
      reviewKey: review.reviewKey,
      flags: review.hand.flags,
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
      const existing = prev[reviewKey];
      const next = { ...prev };
      delete next[reviewKey];
      saveSavedLLMReviews(next);
      if (existing) {
        setSimState(simPrev => ({
          ...simPrev,
          sessionReview: applyHandLeaksToSessionReview(
            simPrev.sessionReview,
            existing.hand,
            []
          ),
        }));
        void updateHandLeaksInDb({ reviewKey, flags: [] });
      }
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
        nextMemory?: SessionMemory;
        nextReview?: SessionReviewState;
      }
    ) => {
      setSimState(prev => {
        const { nextGame, nextMemory: customMemory, nextReview: customReview } = fn(prev);
        let nextReview = customReview ?? prev.sessionReview;
        const baseMemory = customMemory ?? prev.sessionMemory;
        const nextMemory =
          nextGame.currentStreet === 'complete'
            ? recordCompletedHand(baseMemory, nextGame)
            : baseMemory;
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

  // Reset all players' stack sizes to $200 and clear session stats & review (starts a fresh DB session with random Hero seat)
  const handleResetChips = useCallback(() => {
    if (nextHandTimeoutRef.current) {
      clearTimeout(nextHandTimeoutRef.current);
      nextHandTimeoutRef.current = null;
    }
    setSessionId(createSessionId());
    lastSavedDbKeyRef.current = '';
    setAutoNextPausedForHand(false);
    setAutoNextCountdown(null);
    setSimState(prev => {
      const nextBtnIndex = getRandomButtonIndex(8);
      const nextSbIndex = (nextBtnIndex + 1) % 8;
      const nextBbIndex = (nextBtnIndex + 2) % 8;
      const heroStartPos = getSeatPosition(0, nextBtnIndex);
      const resetPlayers = prev.gameState.players.map(p => ({
        ...p,
        chips: STARTING_CHIPS,
        holeCards: [],
        isActive: false,
        isAllIn: false,
        currentStreetBet: 0,
        totalHandBet: 0,
        lastAction: '',
        hasActed: false,
        showCards: p.isHero,
        handEvaluation: undefined,
        streetBets: { preflop: 0, flop: 0, turn: 0, river: 0 },
        streetActions: { preflop: [], flop: [], turn: [], river: [] },
      }));
      return {
        gameState: {
          ...prev.gameState,
          players: resetPlayers,
          deck: [],
          communityCards: [],
          pot: 0,
          rake: 0,
          btnIndex: nextBtnIndex,
          sbIndex: nextSbIndex,
          bbIndex: nextBbIndex,
          activePlayerIndex: -1,
          currentStreet: 'complete',
          currentBet: 0,
          raisesCount: 0,
          winners: [],
          winnerDescriptions: [],
          handCount: 0,
          preflopAggressorId: null,
          actionLog: [],
          sawFlopPlayerIds: [],
          reachedShowdown: false,
          handHistory: [
            `Stacks & session stats reset ($${STARTING_CHIPS} starting stacks). You start at ${heroStartPos}. Press 'Start New Hand' to begin.`,
          ],
        },
        sessionMemory: syncSessionMemoryForTable(createEmptySessionMemory(), resetPlayers),
        sessionReview: createEmptySessionReview(),
      };
    });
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
    setAutoNextPausedForHand(false);
    setAutoNextCountdown(null);
    commitTransition(prev => {
      const heroStartChips = prev.gameState.players[0].chips <= 0 ? STARTING_CHIPS : prev.gameState.players[0].chips;
      const heroImageBeforeHand = buildHeroImageSnapshot(prev.sessionMemory.byPlayer[0]);
      const nextGame = startHand(prev.gameState);
      const nextMemory = syncSessionMemoryForTable(prev.sessionMemory, nextGame.players);
      const nextReview = startPendingHandReview(
        prev.sessionReview,
        nextGame.handCount,
        heroStartChips,
        heroImageBeforeHand
      );
      return { nextGame, nextMemory, nextReview };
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

  // Dedicated Auto-Start Next Hand loop (isolated from AI speed/setting changes so timer never resets spuriously)
  const shouldAutoStartNextHand =
    gameState.currentStreet === 'complete' &&
    gameState.handCount > 0 &&
    autoNextHand &&
    !autoNextPausedForHand &&
    !reviewingHand &&
    !showHandDb &&
    !showAnalysis;

  useEffect(() => {
    if (!shouldAutoStartNextHand) {
      return;
    }

    const targetHand = gameState.handCount;
    const delayMs = autoNextHandDelayMs;
    const deadline = Date.now() + delayMs;

    const intervalId = setInterval(() => {
      const remaining = Math.max(0, deadline - Date.now());
      setAutoNextCountdown({ handCount: targetHand, remainingMs: remaining });
    }, 100);

    const timeoutId = setTimeout(() => {
      clearInterval(intervalId);
      setAutoNextCountdown(null);
      handleStartHand();
    }, delayMs);

    nextHandTimeoutRef.current = timeoutId;

    return () => {
      clearInterval(intervalId);
      clearTimeout(timeoutId);
      if (nextHandTimeoutRef.current === timeoutId) {
        nextHandTimeoutRef.current = null;
      }
    };
  }, [shouldAutoStartNextHand, gameState.handCount, autoNextHandDelayMs, handleStartHand]);

  const autoNextRemainingMs = shouldAutoStartNextHand
    ? (autoNextCountdown?.handCount === gameState.handCount
        ? autoNextCountdown.remainingMs
        : autoNextHandDelayMs)
    : null;

  // Main Simulation loop: manages AI turns and Auto-Play Hero actions
  useEffect(() => {
    if (gameState.currentStreet === 'complete' || gameState.currentStreet === 'showdown') {
      return;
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
    autoFastForwardOnFold,
    historyAwarenessScale,
    commitTransition,
  ]);

  const lastHandForAIReview =
    sessionReview.lastCompletedHand &&
    sessionReview.lastCompletedHand.decisionSnapshots.length > 0
      ? sessionReview.lastCompletedHand
      : null;
  const lastHandHasSavedAIReview = Boolean(
    lastHandForAIReview && savedLLMReviews[getHandReviewKey(lastHandForAIReview)]
  );

  const appContainerStyle = {
    '--sidebar-width': `${sidebarWidth}px`,
  } as React.CSSProperties;

  return (
    <div
      className={`app-container ${sidebarCollapsed ? 'sidebar-collapsed' : ''} ${isResizingSidebar ? 'is-resizing-sidebar' : ''}`}
      style={appContainerStyle}
    >
      <header>
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
          <Sparkles size={20} style={{ color: 'var(--accent-cyan)' }} />
          <h1>Limit Poker Simulator</h1>
        </div>
        <div className="header-meta" style={{ alignItems: 'center' }}>
          <button
            type="button"
            onClick={() => setShowMetricsSettings(true)}
            className="btn metrics-header-btn"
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
            title="Open Hero Session Metrics & Simulation Settings"
          >
            <SlidersHorizontal size={14} />
            <span>Metrics &amp; Settings</span>
          </button>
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
            type="button"
            onClick={() => setShowAnalysis(true)}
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
            title="Profit over time and results by starting hand and position"
          >
            <ChartColumn size={14} />
            <span>Analysis</span>
          </button>
          <button
            type="button"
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
          autoNextHand={autoNextHand}
          autoNextHandDelayMs={autoNextHandDelayMs}
          autoNextRemainingMs={autoNextRemainingMs}
          autoNextPausedForHand={autoNextPausedForHand}
          onToggleAutoNextPause={() => setAutoNextPausedForHand(prev => !prev)}
        />
      </main>

      <aside className="sidebar">
        <div
          className={`sidebar-resize-handle ${isResizingSidebar ? 'is-dragging' : ''}`}
          role="separator"
          aria-orientation="vertical"
          aria-label="Resize training panel"
          aria-valuemin={SIDEBAR_MIN_WIDTH}
          aria-valuemax={SIDEBAR_MAX_WIDTH}
          aria-valuenow={sidebarWidth}
          tabIndex={0}
          title={`Drag to resize panel (${SIDEBAR_MIN_WIDTH}px–${SIDEBAR_MAX_WIDTH}px) · Double-click to reset`}
          onPointerDown={handleSidebarResizeStart}
          onDoubleClick={() => setSidebarWidth(SIDEBAR_DEFAULT_WIDTH)}
          onKeyDown={handleSidebarResizeKeyDown}
        >
          <span className="sidebar-resize-grip" aria-hidden="true" />
        </div>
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

      {showMetricsSettings && (
        <MetricsSettingsModal
          heroStats={sessionMemory.hero}
          heroTargets={heroTargets}
          heroChips={gameState.players[0].chips}
          startingChips={STARTING_CHIPS}
          players={gameState.players}
          speed={speed}
          setSpeed={setSpeed}
          autoPlayHero={autoPlayHero}
          setAutoPlayHero={setAutoPlayHero}
          autoNextHand={autoNextHand}
          setAutoNextHand={setAutoNextHand}
          autoNextHandDelayMs={autoNextHandDelayMs}
          setAutoNextHandDelayMs={setAutoNextHandDelayMs}
          autoFastForwardOnFold={autoFastForwardOnFold}
          setAutoFastForwardOnFold={setAutoFastForwardOnFold}
          historyAwarenessScale={historyAwarenessScale}
          setHistoryAwarenessScale={setHistoryAwarenessScale}
          debugMode={debugMode}
          setDebugMode={setDebugMode}
          onResetChips={handleResetChips}
          onResetSettings={handleResetSettings}
          onClose={() => setShowMetricsSettings(false)}
        />
      )}

      {showAnalysis && (
        <AnalysisDashboard currentSessionId={sessionId} onClose={() => setShowAnalysis(false)} />
      )}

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
