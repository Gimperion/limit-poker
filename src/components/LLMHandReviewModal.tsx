import type React from 'react';
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  KeyRound,
  Layers,
  Loader2,
  MessageSquare,
  RotateCcw,
  Send,
  Settings2,
  Sparkles,
  Target,
  Users,
  X,
} from 'lucide-react';
import type { Suit } from '../poker/deck';
import type { DecisionFlag, HeroDecisionSnapshot, ReviewedHand } from '../poker/handReview';
import { LEAK_LABELS } from '../poker/handReview';
import type {
  CompletedReviewTurn,
  LLMChatMessage,
  OpenRouterStatus,
  SavedLLMReview,
} from '../poker/llmReview';
import {
  OPENROUTER_MODEL_PRESETS,
  buildDecisionTurnPrompt,
  buildFinalWrapUpPrompt,
  buildHandReviewSystemPrompt,
  createSavedLLMReview,
  extractLLMLeakFlags,
  fetchOpenRouterStatus,
  formatHeroActionLabel,
  getHandReviewKey,
  loadSavedOpenRouterModel,
  mergeDecisionFlags,
  saveOpenRouterModel,
  sendOpenRouterChat,
  stripLeakTagsBlock,
} from '../poker/llmReview';
import { InlineCardPill, SuitIcon } from './PlayingCard';

interface LLMHandReviewModalProps {
  hand: ReviewedHand;
  savedReview?: SavedLLMReview;
  onSaveReview: (review: SavedLLMReview) => void;
  onDeleteReview: (reviewKey: string) => void;
  sessionApiKey: string;
  onChangeSessionApiKey: (key: string) => void;
  onClose: () => void;
}

const SUIT_CHAR_MAP: Record<string, Suit> = {
  '♥': 'H',
  '♦': 'D',
  '♣': 'C',
  '♠': 'S',
};

const INLINE_TOKEN_RE = /(\*\*[^*]+\*\*|`[^`]+`|\b(?:10|[2-9AJQK])[♥♦♣♠])/g;

function renderInlineMarkdown(text: string): React.ReactNode {
  const parts = text.split(INLINE_TOKEN_RE);
  return parts.map((part, idx) => {
    if (!part) return null;
    if (part.startsWith('**') && part.endsWith('**') && part.length > 4) {
      return <strong key={idx}>{renderInlineMarkdown(part.slice(2, -2))}</strong>;
    }
    if (part.startsWith('`') && part.endsWith('`') && part.length > 2) {
      return (
        <code key={idx} className="llm-inline-code">
          {part.slice(1, -1)}
        </code>
      );
    }
    const lastChar = part.slice(-1);
    const suit = SUIT_CHAR_MAP[lastChar];
    if (suit) {
      const rank = part.slice(0, -1);
      const isRed = suit === 'H' || suit === 'D';
      return (
        <span key={idx} className={`log-card-token ${isRed ? 'suit-red' : 'suit-black'}`}>
          <span>{rank}</span>
          <SuitIcon suit={suit} size={11} />
        </span>
      );
    }
    return <span key={idx}>{part}</span>;
  });
}

/**
 * Safe React JSX renderer for LLM markdown output (zero innerHTML / dangerouslySetInnerHTML).
 */
function renderSafeMarkdown(markdown: string): React.ReactNode {
  const lines = markdown.split('\n');
  const blocks: React.ReactNode[] = [];
  let listItems: { ordered: boolean; text: string }[] = [];

  const flushList = (keyPrefix: string) => {
    if (listItems.length === 0) return;
    const isOrdered = listItems[0].ordered;
    const items = listItems.map((it, i) => (
      <li key={`${keyPrefix}-li-${i}`}>{renderInlineMarkdown(it.text)}</li>
    ));
    blocks.push(
      isOrdered ? (
        <ol key={`${keyPrefix}-ol`} className="llm-md-list">
          {items}
        </ol>
      ) : (
        <ul key={`${keyPrefix}-ul`} className="llm-md-list">
          {items}
        </ul>
      )
    );
    listItems = [];
  };

  lines.forEach((rawLine, i) => {
    const line = rawLine.trimEnd();
    const trimmed = line.trim();

    if (!trimmed) {
      flushList(`b-${i}`);
      return;
    }

    const headingMatch = trimmed.match(/^(#{1,3})\s+(.+)$/);
    if (headingMatch) {
      flushList(`h-${i}`);
      blocks.push(
        <div key={`h-${i}`} className="llm-md-heading">
          {renderInlineMarkdown(headingMatch[2])}
        </div>
      );
      return;
    }

    const ulMatch = trimmed.match(/^[-*•]\s+(.+)$/);
    if (ulMatch) {
      if (listItems.length > 0 && listItems[0].ordered) flushList(`ul-${i}`);
      listItems.push({ ordered: false, text: ulMatch[1] });
      return;
    }

    const olMatch = trimmed.match(/^\d+\.\s+(.+)$/);
    if (olMatch) {
      if (listItems.length > 0 && !listItems[0].ordered) flushList(`ol-${i}`);
      listItems.push({ ordered: true, text: olMatch[1] });
      return;
    }

    flushList(`p-${i}`);
    blocks.push(
      <p key={`p-${i}`} className="llm-md-para">
        {renderInlineMarkdown(trimmed)}
      </p>
    );
  });

  flushList('end');
  return blocks;
}

export const LLMHandReviewModal: React.FC<LLMHandReviewModalProps> = ({
  hand,
  savedReview,
  onSaveReview,
  onDeleteReview,
  sessionApiKey,
  onChangeSessionApiKey,
  onClose,
}) => {
  const [status, setStatus] = useState<OpenRouterStatus | null>(null);
  const [model, setModel] = useState<string>(() => savedReview?.model || loadSavedOpenRouterModel());
  const [blindMode, setBlindMode] = useState<boolean>(() => savedReview?.blindMode ?? false);
  const [showSettings, setShowSettings] = useState<boolean>(false);
  const [showSystemPrompt, setShowSystemPrompt] = useState<boolean>(false);
  const [showVillainRanges, setShowVillainRanges] = useState<boolean>(true);
  const [expandedPromptIds, setExpandedPromptIds] = useState<Record<string, boolean>>({});

  const [completedTurns, setCompletedTurns] = useState<CompletedReviewTurn[]>(
    () => savedReview?.completedTurns ?? []
  );
  const [nextDecisionIdx, setNextDecisionIdx] = useState<number>(
    () => savedReview?.nextDecisionIdx ?? 0
  );
  const [wrapUpCompleted, setWrapUpCompleted] = useState<boolean>(
    () => savedReview?.wrapUpCompleted ?? false
  );
  const [appliedLeaks, setAppliedLeaks] = useState<DecisionFlag[]>(
    () => savedReview?.hand.flags ?? hand.flags ?? []
  );
  const [isLoading, setIsLoading] = useState<boolean>(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [followUpText, setFollowUpText] = useState<string>('');
  const [focusedTurnIndex, setFocusedTurnIndex] = useState<number | null>(null);

  const feedEndRef = useRef<HTMLDivElement>(null);
  const turnCardRefs = useRef<Record<string, HTMLDivElement | null>>({});

  const reviewKey = useMemo(() => getHandReviewKey(hand), [hand]);
  const systemPrompt = useMemo(() => buildHandReviewSystemPrompt(hand), [hand]);
  const snapshots = hand.decisionSnapshots;
  const totalDecisions = snapshots.length;
  const hasKeyAvailable = Boolean(status?.serverKeyConfigured || sessionApiKey.trim());

  const analyzedTurnSet = useMemo(() => {
    const s = new Set<number>();
    for (const t of completedTurns) {
      if (t.snapshot) s.add(t.snapshot.turnIndex);
    }
    return s;
  }, [completedTurns]);

  // Fetch server-side OpenRouter status once on mount
  useEffect(() => {
    let active = true;
    fetchOpenRouterStatus().then(st => {
      if (!active) return;
      setStatus(st);
      if (!st.serverKeyConfigured && !sessionApiKey.trim()) {
        setShowSettings(true);
      }
    });
    return () => {
      active = false;
    };
  }, [sessionApiKey]);

  // Close on Escape
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  // Auto-scroll conversation feed when a new turn finishes
  useEffect(() => {
    if (feedEndRef.current) {
      feedEndRef.current.scrollIntoView({ behavior: 'smooth', block: 'end' });
    }
  }, [completedTurns.length, isLoading]);

  const handleModelChange = (nextModel: string) => {
    setModel(nextModel);
    if (nextModel.trim().length >= 2) {
      saveOpenRouterModel(nextModel);
    }
  };

  const persistProgress = (
    nextTurns: CompletedReviewTurn[],
    nextIdx: number,
    nextWrapUp: boolean,
    nextFlags: DecisionFlag[] = appliedLeaks
  ) => {
    onSaveReview(
      createSavedLLMReview({
        reviewKey,
        handCount: hand.handCount,
        hand: { ...hand, flags: nextFlags },
        model,
        blindMode,
        completedTurns: nextTurns,
        nextDecisionIdx: nextIdx,
        wrapUpCompleted: nextWrapUp,
      })
    );
  };

  const handleDismissLeak = (idx: number) => {
    const nextFlags = appliedLeaks.filter((_, i) => i !== idx);
    setAppliedLeaks(nextFlags);
    persistProgress(completedTurns, nextDecisionIdx, wrapUpCompleted, nextFlags);
  };

  const handleRestart = () => {
    setCompletedTurns([]);
    setNextDecisionIdx(0);
    setWrapUpCompleted(false);
    setAppliedLeaks([]);
    setFocusedTurnIndex(null);
    setErrorMsg(null);
    setFollowUpText('');
    onDeleteReview(reviewKey);
  };

  const buildConversationMessages = (nextUserPrompt: string): LLMChatMessage[] => {
    const msgs: LLMChatMessage[] = [{ role: 'system', content: systemPrompt }];
    for (const turn of completedTurns) {
      msgs.push({ role: 'user', content: turn.userPrompt });
      msgs.push({ role: 'assistant', content: turn.assistantReply });
    }
    msgs.push({ role: 'user', content: nextUserPrompt });
    return msgs;
  };

  const scrollToTurnCard = (turnId: string) => {
    const el = turnCardRefs.current[turnId];
    if (el) {
      el.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  };

  /**
   * Analyzes a specific Hero decision index (0-based), supporting both sequential
   * progression and fast-forwarding directly to any later street/decision.
   */
  const handleAnalyzeDecision = async (targetIdx: number) => {
    if (isLoading || targetIdx < 0 || targetIdx >= totalDecisions) return;
    const targetSnap = snapshots[targetIdx];

    // If this turn was already analyzed, just scroll to its response card & show its stats on the left
    if (analyzedTurnSet.has(targetSnap.turnIndex)) {
      setFocusedTurnIndex(targetSnap.turnIndex);
      scrollToTurnCard(`turn-${targetSnap.turnIndex}`);
      return;
    }

    setErrorMsg(null);
    if (!hasKeyAvailable) {
      setShowSettings(true);
      setErrorMsg('Configure OPENROUTER_API_KEY in .env.local or enter a session API key in the OpenRouter panel on the left.');
      return;
    }

    const isRetrospective = targetIdx < nextDecisionIdx;
    const skippedSnapshots =
      !isRetrospective && targetIdx > nextDecisionIdx
        ? snapshots.slice(nextDecisionIdx, targetIdx)
        : [];
    const prevSnapshot = targetIdx > 0 ? snapshots[targetIdx - 1] : undefined;

    const userPrompt = buildDecisionTurnPrompt({
      hand,
      snapshot: targetSnap,
      blindMode,
      prevSnapshot,
      skippedSnapshots,
      isRetrospective,
    });

    const turnTitle = `Turn ${targetSnap.turnIndex} · ${targetSnap.street.toUpperCase()}`;
    const turnSubtitle = blindMode
      ? 'Blind spot analysis (action hidden)'
      : skippedSnapshots.length > 0
        ? `Jumped ahead · Hero chose: ${formatHeroActionLabel(targetSnap)}`
        : `Hero chose: ${formatHeroActionLabel(targetSnap)}`;

    setIsLoading(true);
    try {
      const res = await sendOpenRouterChat({
        messages: buildConversationMessages(userPrompt),
        model,
        sessionApiKey,
      });

      const cleanedReply = stripLeakTagsBlock(res.content);
      const extracted = !blindMode
        ? extractLLMLeakFlags(res.content, hand, targetSnap.street)
        : { found: false, flags: [] };
      const nextFlags = extracted.found
        ? mergeDecisionFlags(appliedLeaks, extracted.flags)
        : appliedLeaks;

      const newTurn: CompletedReviewTurn = {
        id: `turn-${targetSnap.turnIndex}`,
        title: turnTitle,
        subtitle: turnSubtitle,
        userPrompt,
        assistantReply: cleanedReply,
        snapshot: targetSnap,
        appliedLeaks: extracted.found ? extracted.flags : undefined,
        modelUsed: res.model,
        totalTokens: res.usage?.total_tokens,
      };

      const nextTurns = [...completedTurns, newTurn];
      const updatedIdx = Math.max(nextDecisionIdx, targetIdx + 1);

      setCompletedTurns(nextTurns);
      setNextDecisionIdx(updatedIdx);
      setAppliedLeaks(nextFlags);
      setFocusedTurnIndex(targetSnap.turnIndex);
      persistProgress(nextTurns, updatedIdx, wrapUpCompleted, nextFlags);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to reach OpenRouter.');
    } finally {
      setIsLoading(false);
    }
  };

  /**
   * Runs the Final Wrap-Up turn (also works if the user jumps straight to Wrap-Up).
   */
  const handleAnalyzeWrapUp = async () => {
    if (isLoading) return;
    if (wrapUpCompleted) {
      setFocusedTurnIndex(null);
      scrollToTurnCard('wrap-up');
      return;
    }

    setErrorMsg(null);
    if (!hasKeyAvailable) {
      setShowSettings(true);
      setErrorMsg('Configure OPENROUTER_API_KEY in .env.local or enter a session API key in the OpenRouter panel on the left.');
      return;
    }

    const skippedSnapshots =
      nextDecisionIdx < totalDecisions ? snapshots.slice(nextDecisionIdx) : [];
    const userPrompt = buildFinalWrapUpPrompt(hand, blindMode, skippedSnapshots);

    setIsLoading(true);
    try {
      const res = await sendOpenRouterChat({
        messages: buildConversationMessages(userPrompt),
        model,
        sessionApiKey,
      });

      const cleanedReply = stripLeakTagsBlock(res.content);
      const extracted = extractLLMLeakFlags(res.content, hand);
      // Wrap-Up is the authoritative full-hand classification across all betting rounds
      const nextFlags = extracted.found ? extracted.flags : appliedLeaks;

      const newTurn: CompletedReviewTurn = {
        id: 'wrap-up',
        title: 'Final Wrap-Up · Outcome & Takeaways',
        subtitle: hand.reachedShowdown
          ? `Showdown · Pot $${hand.finalPot.toFixed(0)}`
          : hand.rabbitHunt?.undealtBoardCards.length
            ? `Ended Early · Rabbit Runout · Pot $${hand.finalPot.toFixed(0)}`
            : `Ended Early · Villain Reveal · Pot $${hand.finalPot.toFixed(0)}`,
        userPrompt,
        assistantReply: cleanedReply,
        isWrapUp: true,
        appliedLeaks: extracted.found ? nextFlags : undefined,
        modelUsed: res.model,
        totalTokens: res.usage?.total_tokens,
      };

      const nextTurns = [...completedTurns, newTurn];
      setCompletedTurns(nextTurns);
      setNextDecisionIdx(totalDecisions);
      setWrapUpCompleted(true);
      setAppliedLeaks(nextFlags);
      setFocusedTurnIndex(null);
      persistProgress(nextTurns, totalDecisions, true, nextFlags);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to reach OpenRouter.');
    } finally {
      setIsLoading(false);
    }
  };

  const handleNextTurn = async () => {
    if (nextDecisionIdx < totalDecisions) {
      await handleAnalyzeDecision(nextDecisionIdx);
    } else if (!wrapUpCompleted) {
      await handleAnalyzeWrapUp();
    }
  };

  const handleSendFollowUp = async (e: React.FormEvent) => {
    e.preventDefault();
    const question = followUpText.trim();
    if (!question || isLoading || completedTurns.length === 0) return;

    setErrorMsg(null);
    setIsLoading(true);
    try {
      const res = await sendOpenRouterChat({
        messages: buildConversationMessages(question),
        model,
        sessionApiKey,
      });
      const newTurn: CompletedReviewTurn = {
        id: `followup-${completedTurns.length + 1}`,
        title: 'Follow-Up Question',
        subtitle: question,
        userPrompt: question,
        assistantReply: res.content,
        isFollowUp: true,
        modelUsed: res.model,
        totalTokens: res.usage?.total_tokens,
      };
      const nextTurns = [...completedTurns, newTurn];
      setCompletedTurns(nextTurns);
      setFollowUpText('');
      persistProgress(nextTurns, nextDecisionIdx, wrapUpCompleted);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to reach OpenRouter.');
    } finally {
      setIsLoading(false);
    }
  };

  // Progressive context card: respects clicked/focused turn pill, else latest analyzed turn (or Turn 1 preview)
  const activeContextSnapshot: HeroDecisionSnapshot | undefined =
    focusedTurnIndex !== null
      ? snapshots.find(s => s.turnIndex === focusedTurnIndex)
      : completedTurns.length > 0
        ? [...completedTurns].reverse().find(t => t.snapshot)?.snapshot
        : snapshots[0];

  const visibleBoard =
    wrapUpCompleted && focusedTurnIndex === null
      ? hand.finalBoard
      : activeContextSnapshot?.communityCards ?? [];

  const nextActionLabel =
    nextDecisionIdx < totalDecisions
      ? nextDecisionIdx === 0
        ? `Start Turn 1 (${snapshots[0].street.toUpperCase()})`
        : `Next Turn → Turn ${snapshots[nextDecisionIdx].turnIndex} (${snapshots[nextDecisionIdx].street.toUpperCase()})`
      : !wrapUpCompleted
        ? hand.reachedShowdown
          ? 'Final Wrap-Up (Showdown & Takeaways)'
          : hand.rabbitHunt
            ? 'Final Wrap-Up (Rabbit Hunt & What-Ifs)'
            : 'Final Wrap-Up (Outcome & Takeaways)'
        : 'All Turns Complete';

  const rabbitKeyVillains = useMemo(() => {
    if (!hand.rabbitHunt) return [];
    const keySet = new Set(hand.rabbitHunt.keyVillainSeats);
    return hand.rabbitHunt.villainHands.filter(v => keySet.has(v.seatIndex));
  }, [hand.rabbitHunt]);

  const netStr = `${hand.heroNet > 0 ? '+' : hand.heroNet < 0 ? '-' : ''}$${Math.abs(hand.heroNet).toFixed(hand.heroNet % 1 === 0 ? 0 : 2)}`;

  const heroImg = hand.heroImageBeforeHand;

  return (
    <div
      className="llm-modal-backdrop"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label={`AI Hand Review for Hand #${hand.handCount}`}
    >
      <div className="llm-modal-shell" onClick={e => e.stopPropagation()}>
        {/* Compact Top Header */}
        <div className="llm-modal-header">
          <div className="llm-header-left">
            <Sparkles size={18} style={{ color: 'var(--accent-cyan)', flexShrink: 0 }} />
            <span className="llm-header-title">AI Hand Coach · Hand #{hand.handCount}</span>
            <span className="pos-badge-inline">{hand.heroPosition}</span>
            <span className="review-cards-inline">
              {hand.heroCards.map((c, i) => (
                <InlineCardPill key={i} card={c} />
              ))}
            </span>
            <span className={`review-net-val ${hand.heroNet > 0 ? 'plus' : hand.heroNet < 0 ? 'minus' : ''}`}>
              {netStr}
            </span>
            {completedTurns.length > 0 && (
              <span className="llm-saved-badge" title="Archived permanently to data/llm-reviews/ — close and resume anytime from the Review tab">
                Archived
              </span>
            )}
          </div>

          <div className="llm-header-actions">
            <button
              type="button"
              className={`llm-icon-btn ${showSettings ? 'active' : ''}`}
              onClick={() => setShowSettings(s => !s)}
              title="OpenRouter Model & Key Settings"
            >
              <Settings2 size={15} />
              <span>OpenRouter</span>
            </button>
            {completedTurns.length > 0 && (
              <button
                type="button"
                className="llm-icon-btn"
                onClick={handleRestart}
                disabled={isLoading}
                title="Clear saved turns and restart review from Turn 1"
              >
                <RotateCcw size={14} />
                <span>Restart</span>
              </button>
            )}
            <button type="button" className="llm-close-btn" onClick={onClose} aria-label="Close AI Hand Review">
              <X size={18} />
            </button>
          </div>
        </div>

        {/* Split-Screen Body: Left = Stats/Ranges/Settings, Right = Full-Height LLM Response Feed */}
        <div className="llm-split-body">
          {/* ======================== LEFT PANE: STATS & CONTEXT ======================== */}
          <aside className="llm-left-pane">
            {/* Interactive Turn Stepper — click any decision to jump directly to it */}
            <div className="llm-left-card">
              <div className="llm-left-card-title">
                <span>Hand Progress</span>
                <span className="muted-small">Click any step to jump</span>
              </div>
              <div className="llm-stepper-wrap">
                {snapshots.map((snap, idx) => {
                  const isAnalyzed = analyzedTurnSet.has(snap.turnIndex);
                  const isSkipped = !isAnalyzed && idx < nextDecisionIdx;
                  const isCurrent = !isAnalyzed && idx === nextDecisionIdx;
                  const isFocused = focusedTurnIndex === snap.turnIndex;
                  const streetLabel = snap.street.charAt(0).toUpperCase() + snap.street.slice(1);
                  const stateClass = isAnalyzed
                    ? 'done'
                    : isSkipped
                      ? 'skipped'
                      : isCurrent
                        ? 'current'
                        : 'upcoming';
                  return (
                    <button
                      key={snap.turnIndex}
                      type="button"
                      disabled={isLoading}
                      className={`llm-step-pill ${stateClass} ${isFocused ? 'is-focused' : ''}`}
                      onClick={() => handleAnalyzeDecision(idx)}
                      title={
                        isAnalyzed
                          ? `Jump to Turn ${snap.turnIndex} (${streetLabel}) analysis`
                          : isSkipped
                            ? `Analyze skipped Turn ${snap.turnIndex} (${streetLabel})`
                            : `Fast-forward and analyze Turn ${snap.turnIndex} (${streetLabel})`
                      }
                    >
                      {isAnalyzed && <CheckCircle2 size={11} />}
                      <span>
                        {snap.turnIndex}. {streetLabel}
                      </span>
                    </button>
                  );
                })}
                <button
                  type="button"
                  disabled={isLoading || totalDecisions === 0}
                  className={`llm-step-pill ${
                    wrapUpCompleted ? 'done' : nextDecisionIdx >= totalDecisions ? 'current' : 'upcoming'
                  }`}
                  onClick={handleAnalyzeWrapUp}
                  title={
                    wrapUpCompleted
                      ? 'Scroll to Final Wrap-Up'
                      : 'Jump straight to Final Wrap-Up (full hand summary & showdown)'
                  }
                >
                  {wrapUpCompleted && <CheckCircle2 size={11} />}
                  <span>Wrap-Up</span>
                </button>
              </div>
            </div>

            {/* Collapsible OpenRouter Settings */}
            {showSettings && (
              <div className="llm-left-card llm-settings-card">
                <div className="llm-left-card-title">
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: '5px' }}>
                    <KeyRound size={12} style={{ color: 'var(--accent-cyan)' }} />
                    OpenRouter Settings
                  </span>
                  <button type="button" className="llm-text-btn" onClick={() => setShowSettings(false)}>
                    Hide
                  </button>
                </div>

                <div className="llm-field">
                  {status?.serverKeyConfigured ? (
                    <div className="llm-env-connected">
                      <CheckCircle2 size={13} />
                      <span>Connected via server-side .env.local</span>
                    </div>
                  ) : (
                    <>
                      <input
                        type="password"
                        className="llm-input"
                        placeholder="sk-or-v1-... (session memory only)"
                        value={sessionApiKey}
                        onChange={e => onChangeSessionApiKey(e.target.value)}
                        autoComplete="off"
                      />
                      <span className="llm-field-hint">
                        Or set <code>OPENROUTER_API_KEY</code> in <code>.env.local</code>.
                      </span>
                    </>
                  )}
                </div>

                <div className="llm-field">
                  <label className="llm-field-label">Model</label>
                  <select
                    className="llm-select"
                    value={OPENROUTER_MODEL_PRESETS.some(p => p.id === model) ? model : '__custom__'}
                    onChange={e => {
                      if (e.target.value !== '__custom__') handleModelChange(e.target.value);
                    }}
                  >
                    {OPENROUTER_MODEL_PRESETS.map(p => (
                      <option key={p.id} value={p.id}>
                        {p.label}
                      </option>
                    ))}
                    <option value="__custom__">Custom Slug...</option>
                  </select>
                  <input
                    type="text"
                    className="llm-input"
                    value={model}
                    onChange={e => handleModelChange(e.target.value)}
                    placeholder="provider/model-name"
                    aria-label="Custom OpenRouter model slug"
                  />
                </div>

                <label className="llm-checkbox-label">
                  <input
                    type="checkbox"
                    checked={blindMode}
                    disabled={completedTurns.length > 0}
                    onChange={e => setBlindMode(e.target.checked)}
                  />
                  <span>Blind Mode (hide my action until next turn)</span>
                </label>

                <button
                  type="button"
                  className="llm-text-btn"
                  style={{ alignSelf: 'flex-start' }}
                  onClick={() => setShowSystemPrompt(s => !s)}
                >
                  {showSystemPrompt ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
                  <span>{showSystemPrompt ? 'Hide' : 'Inspect'} System Prompt</span>
                </button>

                {showSystemPrompt && (
                  <pre className="llm-prompt-pre">{systemPrompt}</pre>
                )}
              </div>
            )}

            {/* Current Stage, Board & Spot Math */}
            {activeContextSnapshot && (
              <div className="llm-left-card">
                <div className="llm-left-card-title">
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: '5px' }}>
                    <Target size={13} style={{ color: 'var(--accent-gold)' }} />
                    {wrapUpCompleted
                      ? 'Final Outcome'
                      : `Turn ${activeContextSnapshot.turnIndex} · ${activeContextSnapshot.street.toUpperCase()}`}
                  </span>
                  {!blindMode && !wrapUpCompleted && (
                    <span className="pos-badge-inline">{formatHeroActionLabel(activeContextSnapshot)}</span>
                  )}
                </div>

                {/* Board */}
                <div className="llm-stat-row">
                  <span className="metric-eyebrow">Board</span>
                  {visibleBoard.length > 0 ? (
                    <span className="review-cards-inline">
                      {visibleBoard.map((c, idx) => (
                        <InlineCardPill key={idx} card={c} />
                      ))}
                    </span>
                  ) : (
                    <span className="muted-small">Preflop</span>
                  )}
                </div>

                {/* Rabbit-hunted remaining board cards (only revealed after Wrap-Up on early-ending hands) */}
                {wrapUpCompleted &&
                  focusedTurnIndex === null &&
                  hand.rabbitHunt &&
                  hand.rabbitHunt.undealtBoardCards.length > 0 && (
                    <div className="llm-stat-row">
                      <span className="llm-rabbit-tag">Rabbit</span>
                      <span className="review-cards-inline llm-rabbit-cards-group">
                        {hand.rabbitHunt.undealtBoardCards.map((c, idx) => (
                          <InlineCardPill key={idx} card={c} />
                        ))}
                      </span>
                    </div>
                  )}

                {/* Pot & Facing */}
                <div className="llm-stat-grid-2">
                  <div className="math-cell">
                    <span className="metric-eyebrow">Pot</span>
                    <span className="math-val">
                      ${activeContextSnapshot.potBefore.toFixed(0)}{' '}
                      <span className="muted-small">
                        ({(activeContextSnapshot.potBefore / activeContextSnapshot.betUnit).toFixed(1)} {activeContextSnapshot.betUnitLabel})
                      </span>
                    </span>
                  </div>
                  <div className="math-cell">
                    <span className="metric-eyebrow">Facing</span>
                    <span className="math-val">
                      {activeContextSnapshot.toCall === 0
                        ? 'Check ($0)'
                        : `$${activeContextSnapshot.toCall} (${activeContextSnapshot.raisesCount}/4)`}
                    </span>
                  </div>
                </div>

                {/* Preflop or Postflop Math Snapshot */}
                {activeContextSnapshot.preflopMath && (
                  <div className="llm-math-subcard">
                    <div className="llm-stat-row">
                      <span className="muted-small">Spot Rank</span>
                      <strong className="mono-small">
                        Top {activeContextSnapshot.preflopMath.contextPercentile.toFixed(1)}%
                      </strong>
                    </div>
                    <div className="llm-stat-row">
                      <span className="muted-small">Targets</span>
                      <span className="mono-small">
                        Raise ≤{activeContextSnapshot.preflopMath.effectiveTargetPfr}% · Play ≤{activeContextSnapshot.preflopMath.effectiveTargetVpip}%
                      </span>
                    </div>
                    {activeContextSnapshot.preflopMath.reasonTags.length > 0 && (
                      <div className="tag-row" style={{ marginTop: '4px' }}>
                        {activeContextSnapshot.preflopMath.reasonTags.map((t, i) => (
                          <span key={i} className="reason-tag">{t}</span>
                        ))}
                      </div>
                    )}
                  </div>
                )}

                {activeContextSnapshot.postflopMath && (
                  <div className="llm-math-subcard">
                    <div className="llm-stat-row">
                      <span className="muted-small">Range Equity</span>
                      <strong style={{ color: 'var(--accent-cyan)', fontFamily: 'var(--font-mono)', fontSize: '0.88rem' }}>
                        {activeContextSnapshot.postflopMath.equity.toFixed(1)}%
                      </strong>
                    </div>
                    {activeContextSnapshot.toCall > 0 && (
                      <div className="llm-stat-row">
                        <span className="muted-small">Odds / Req Eq</span>
                        <span className="mono-small">
                          {activeContextSnapshot.postflopMath.potOddsRatio.toFixed(1)}:1 ({activeContextSnapshot.postflopMath.requiredEquity.toFixed(1)}%)
                        </span>
                      </div>
                    )}
                    {(activeContextSnapshot.postflopMath.cleanOuts > 0 || activeContextSnapshot.postflopMath.dirtyOuts > 0) &&
                      activeContextSnapshot.street !== 'river' && (
                        <div className="llm-stat-row">
                          <span className="muted-small">Outs</span>
                          <span className="mono-small">
                            {activeContextSnapshot.postflopMath.cleanOuts} clean / {activeContextSnapshot.postflopMath.dirtyOuts} dirty ({activeContextSnapshot.postflopMath.nextCardHitPct.toFixed(0)}%)
                          </span>
                        </div>
                      )}
                    <div className="tag-row" style={{ marginTop: '5px' }}>
                      <span className="hand-badge-primary">{activeContextSnapshot.postflopMath.madeLabel}</span>
                      {activeContextSnapshot.postflopMath.drawLabels.map((d, i) => (
                        <span key={i} className="draw-badge">{d}</span>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            )}

            {/* Hero Table Image Entering Hand */}
            <div className="llm-left-card">
              <div className="llm-left-card-title">
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: '5px' }}>
                  <Layers size={13} style={{ color: 'var(--accent-cyan)' }} />
                  Hero Image (Entering Hand)
                </span>
                <span className="muted-small">{heroImg.handsBeforeHand}h</span>
              </div>
              {heroImg.handsBeforeHand === 0 ? (
                <div className="muted-small">First hand of session — neutral image.</div>
              ) : (
                <div className="llm-stat-grid-2">
                  <div className="math-cell">
                    <span className="metric-eyebrow">VPIP / PFR</span>
                    <span className="math-val">
                      ~{Math.round(heroImg.vpipPct ?? 0)}% / ~{Math.round(heroImg.pfrPct ?? 0)}%
                    </span>
                  </div>
                  <div className="math-cell">
                    <span className="metric-eyebrow">Postflop AF</span>
                    <span className="math-val">
                      {heroImg.aggressionFactor !== null ? heroImg.aggressionFactor.toFixed(2) : '—'}
                    </span>
                  </div>
                </div>
              )}
            </div>

            {/* Collapsible Villain Estimated Ranges Card */}
            {activeContextSnapshot && activeContextSnapshot.activeOpponents.length > 0 && (
              <div className="llm-left-card llm-collapsible-left">
                <button
                  type="button"
                  className="llm-left-collapse-btn"
                  onClick={() => setShowVillainRanges(v => !v)}
                >
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
                    <Users size={13} style={{ color: 'var(--accent-blue)' }} />
                    <span>
                      Villain Ranges ({activeContextSnapshot.activeOpponents.length})
                    </span>
                  </span>
                  <span className="muted-small" style={{ display: 'inline-flex', alignItems: 'center', gap: '3px' }}>
                    {showVillainRanges ? 'Hide' : 'Show'}
                    {showVillainRanges ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                  </span>
                </button>

                {showVillainRanges && (
                  <div className="llm-villain-range-list">
                    {activeContextSnapshot.activeOpponents.map(opp => (
                      <div key={opp.seatIndex} className="llm-villain-range-item">
                        <div className="llm-villain-range-head">
                          <span>
                            <strong>{opp.playerName}</strong>{' '}
                            <span className="pos-badge-inline">{opp.position}</span>
                          </span>
                          <span className="mono-small">
                            {opp.hasActedPreflop ? `~${opp.percentOfHands.toFixed(0)}%` : 'Unacted'}
                          </span>
                        </div>
                        <div className="llm-villain-line">{opp.preflopLine}</div>
                        {opp.hasActedPreflop && (
                          <div className="llm-villain-shorthand">{opp.shorthandSummary}</div>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}

            {/* AI-Classified Leaks Card */}
            {(appliedLeaks.length > 0 || wrapUpCompleted) && (
              <div className="llm-left-card">
                <div className="llm-left-card-title">
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
                    <AlertTriangle
                      size={13}
                      style={{ color: appliedLeaks.length > 0 ? 'var(--accent-gold)' : 'var(--accent-emerald)' }}
                    />
                    <span>AI-Classified Leaks ({appliedLeaks.length})</span>
                  </span>
                  <span className="muted-small">Saved to DB</span>
                </div>
                {appliedLeaks.length > 0 ? (
                  <div className="llm-leaks-list">
                    {appliedLeaks.map((f, idx) => (
                      <div key={`${f.street}-${f.category}-${idx}`} className={`review-flag-detail-box ${f.severity}`}>
                        <div className="review-flag-headline llm-leak-headline-row">
                          <span style={{ display: 'inline-flex', alignItems: 'center', gap: '5px', flexWrap: 'wrap' }}>
                            <span className="review-street-chip">{f.street.toUpperCase()}</span>
                            <span className={`review-flag-pill ${f.severity === 'major' ? 'flag-major' : 'flag-notable'}`}>
                              {LEAK_LABELS[f.category]}
                            </span>
                          </span>
                          <button
                            type="button"
                            className="llm-leak-dismiss-btn"
                            onClick={() => handleDismissLeak(idx)}
                            title="Dismiss this AI leak tag"
                            aria-label={`Dismiss ${LEAK_LABELS[f.category]} leak`}
                          >
                            <X size={11} />
                          </button>
                        </div>
                        <div className="llm-leak-summary">{f.headline}</div>
                        {f.detail && <div className="review-flag-sub">{f.detail}</div>}
                      </div>
                    ))}
                  </div>
                ) : (
                  <div className="review-clean-banner" style={{ marginTop: '4px' }}>
                    <CheckCircle2 size={13} style={{ color: 'var(--accent-emerald)', flexShrink: 0 }} />
                    <span>No clear EV leaks tagged by AI Coach.</span>
                  </div>
                )}
              </div>
            )}

            {/* Showdown Reveal Card (only shown after Wrap-Up) */}
            {wrapUpCompleted && hand.showdownHands.length > 0 && (
              <div className="llm-left-card">
                <div className="llm-left-card-title">
                  <span>Showdown Reveal</span>
                  <span className="mono-small">Pot ${hand.finalPot.toFixed(0)}</span>
                </div>
                <div className="llm-villain-range-list">
                  {hand.showdownHands.map(sh => (
                    <div key={sh.seatIndex} className="llm-villain-range-item">
                      <div className="llm-villain-range-head">
                        <span>
                          <strong>{sh.playerName}</strong> ({sh.position})
                          {sh.isWinner ? ' ★' : ''}
                        </span>
                        <span className="review-cards-inline">
                          {sh.holeCards.map((c, i) => (
                            <InlineCardPill key={i} card={c} />
                          ))}
                        </span>
                      </div>
                      <div className="muted-small">{sh.handName}</div>
                    </div>
                  ))}
                  {hand.rabbitHunt?.heroFoldedEarly && (
                    <div className="llm-villain-range-item llm-rabbit-hero-row">
                      <div className="llm-villain-range-head">
                        <span>
                          <strong>Hero</strong> ({hand.heroPosition})
                          <span className="llm-rabbit-tag" style={{ marginLeft: '5px' }}>What-If</span>
                        </span>
                        <span className="review-cards-inline">
                          {hand.heroCards.map((c, i) => (
                            <InlineCardPill key={i} card={c} />
                          ))}
                        </span>
                      </div>
                      <div className="muted-small">
                        {hand.rabbitHunt.heroFinalHandName}
                        {hand.rabbitHunt.hypotheticalWinnerSeats.includes(0) ? ' · Would win/tie' : ''}
                      </div>
                    </div>
                  )}
                </div>
              </div>
            )}

            {/* Rabbit Hunt & Villain Reveal Card (only shown after Wrap-Up when hand ended early) */}
            {wrapUpCompleted && !hand.reachedShowdown && hand.rabbitHunt && (
              <div className="llm-left-card">
                <div className="llm-left-card-title">
                  <span>Rabbit Hunt &amp; What-If</span>
                  <span className="llm-rabbit-tag">
                    {hand.rabbitHunt.undealtBoardCards.length > 0
                      ? `+${hand.rabbitHunt.undealtBoardCards.length} card${hand.rabbitHunt.undealtBoardCards.length === 1 ? '' : 's'}`
                      : 'Unshown'}
                  </span>
                </div>
                <div className="llm-villain-range-list">
                  <div className="llm-villain-range-item llm-rabbit-hero-row">
                    <div className="llm-villain-range-head">
                      <span>
                        <strong>Hero</strong> ({hand.heroPosition})
                        {hand.rabbitHunt.hypotheticalWinnerSeats.includes(0) ? ' ★' : ''}
                      </span>
                      <span className="review-cards-inline">
                        {hand.heroCards.map((c, i) => (
                          <InlineCardPill key={i} card={c} />
                        ))}
                      </span>
                    </div>
                    <div className="muted-small">{hand.rabbitHunt.heroFinalHandName}</div>
                  </div>
                  {rabbitKeyVillains.map(v => (
                    <div key={v.seatIndex} className="llm-villain-range-item">
                      <div className="llm-villain-range-head">
                        <span>
                          <strong>{v.playerName}</strong> ({v.position})
                          {hand.rabbitHunt!.hypotheticalWinnerSeats.includes(v.seatIndex) ? ' ★' : ''}
                        </span>
                        <span className="review-cards-inline">
                          {v.holeCards.map((c, i) => (
                            <InlineCardPill key={i} card={c} />
                          ))}
                        </span>
                      </div>
                      <div className="muted-small">
                        {v.handNameOnFullBoard} ·{' '}
                        {v.isActualWinner
                          ? 'Won uncontested'
                          : `Folded ${v.foldedOnStreet ?? 'early'}`}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </aside>

          {/* ======================== RIGHT PANE: SPACIOUS LLM RESPONSE FEED ======================== */}
          <section className="llm-right-pane">
            <div className="llm-feed">
              {totalDecisions === 0 ? (
                <div className="llm-empty-state">
                  <p>No manual Hero decisions were recorded for this hand (e.g., Auto-Play Hero was enabled).</p>
                </div>
              ) : completedTurns.length === 0 ? (
                <div className="llm-empty-state">
                  <Sparkles size={28} style={{ color: 'var(--accent-cyan)', marginBottom: '6px' }} />
                  <h3>Ready for Multi-Turn +EV Limit Review</h3>
                  <p>
                    This hand has <strong>{totalDecisions} Hero decision{totalDecisions === 1 ? '' : 's'}</strong>.
                    Click <strong>{nextActionLabel}</strong> below to feed Turn 1 to OpenRouter without future-street spoilers.
                    Your generated turns are saved automatically so you can close and reopen this review anytime.
                  </p>
                </div>
              ) : (
                completedTurns.map(turn => {
                  const promptExpanded = Boolean(expandedPromptIds[turn.id]);
                  return (
                    <div
                      key={turn.id}
                      ref={el => {
                        turnCardRefs.current[turn.id] = el;
                      }}
                      className={`llm-turn-card ${turn.isWrapUp ? 'is-wrapup' : ''} ${turn.isFollowUp ? 'is-followup' : ''}`}
                    >
                      <div className="llm-turn-card-header">
                        <div>
                          <div className="llm-turn-title">{turn.title}</div>
                          <div className="llm-turn-subtitle">{turn.subtitle}</div>
                        </div>
                        <div className="llm-turn-meta">
                          {turn.totalTokens && (
                            <span className="muted-small">{turn.totalTokens} tok</span>
                          )}
                          {!turn.isFollowUp && (
                            <button
                              type="button"
                              className="llm-text-btn"
                              onClick={() =>
                                setExpandedPromptIds(prev => ({ ...prev, [turn.id]: !prev[turn.id] }))
                              }
                            >
                              {promptExpanded ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
                              <span>{promptExpanded ? 'Hide Prompt' : 'Prompt Sent'}</span>
                            </button>
                          )}
                        </div>
                      </div>

                      {promptExpanded && (
                        <pre className="llm-prompt-pre">{turn.userPrompt}</pre>
                      )}

                      <div className="llm-turn-body">
                        {renderSafeMarkdown(stripLeakTagsBlock(turn.assistantReply))}
                      </div>

                      {turn.appliedLeaks && (
                        <div className="llm-turn-leaks-strip">
                          {turn.appliedLeaks.length > 0 ? (
                            <>
                              <span className="muted-small">AI Leak Tags:</span>
                              {turn.appliedLeaks.map((f, idx) => (
                                <span
                                  key={`${f.street}-${f.category}-${idx}`}
                                  className={`review-flag-pill ${f.severity === 'major' ? 'flag-major' : 'flag-notable'}`}
                                  title={f.detail}
                                >
                                  {f.street.toUpperCase()} · {LEAK_LABELS[f.category]}
                                </span>
                              ))}
                            </>
                          ) : turn.isWrapUp ? (
                            <span className="review-flag-pill flag-clean">
                              AI Verdict: No Clear Leaks
                            </span>
                          ) : null}
                        </div>
                      )}
                    </div>
                  );
                })
              )}

              {isLoading && (
                <div className="llm-loading-card">
                  <Loader2 size={18} className="llm-spin" />
                  <span>Analyzing with {model}...</span>
                </div>
              )}

              {errorMsg && (
                <div className="llm-error-banner" role="alert">
                  {errorMsg}
                </div>
              )}

              <div ref={feedEndRef} />
            </div>

            {/* Right-Pane Pinned Footer: Follow-Up + Next Turn Button */}
            <div className="llm-modal-footer">
              {completedTurns.length > 0 && (
                <form className="llm-followup-form" onSubmit={handleSendFollowUp}>
                  <MessageSquare size={15} style={{ color: 'var(--text-muted)', flexShrink: 0 }} />
                  <input
                    type="text"
                    className="llm-followup-input"
                    placeholder="Ask a follow-up question about this street or line..."
                    value={followUpText}
                    onChange={e => setFollowUpText(e.target.value)}
                    disabled={isLoading}
                  />
                  <button
                    type="submit"
                    className="llm-followup-btn"
                    disabled={isLoading || !followUpText.trim()}
                  >
                    <Send size={13} />
                    <span>Ask</span>
                  </button>
                </form>
              )}

              <div className="llm-footer-main-row">
                <span className="muted-small">
                  Model: <strong style={{ color: 'var(--text-secondary)' }}>{model}</strong>
                </span>

                {totalDecisions > 0 && (!wrapUpCompleted || nextDecisionIdx < totalDecisions) ? (
                  <button
                    type="button"
                    className="btn btn-primary llm-next-btn"
                    onClick={handleNextTurn}
                    disabled={isLoading}
                  >
                    {isLoading ? (
                      <>
                        <Loader2 size={15} className="llm-spin" />
                        <span>Thinking...</span>
                      </>
                    ) : (
                      <>
                        <span>{nextActionLabel}</span>
                        <ArrowRight size={15} />
                      </>
                    )}
                  </button>
                ) : (
                  <button
                    type="button"
                    className="btn btn-call llm-next-btn"
                    onClick={onClose}
                  >
                    <span>Done Reviewing</span>
                  </button>
                )}
              </div>
            </div>
          </section>
        </div>
      </div>
    </div>
  );
};
