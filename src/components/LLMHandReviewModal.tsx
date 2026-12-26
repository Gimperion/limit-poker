import type React from 'react';
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowRight,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  KeyRound,
  Loader2,
  MessageSquare,
  RotateCcw,
  Send,
  Settings2,
  Sparkles,
  X,
} from 'lucide-react';
import type { Suit } from '../poker/deck';
import type { HeroDecisionSnapshot, ReviewedHand } from '../poker/handReview';
import type { LLMChatMessage, OpenRouterStatus } from '../poker/llmReview';
import {
  OPENROUTER_MODEL_PRESETS,
  buildDecisionTurnPrompt,
  buildFinalWrapUpPrompt,
  buildHandReviewSystemPrompt,
  fetchOpenRouterStatus,
  formatHeroActionLabel,
  loadSavedOpenRouterModel,
  saveOpenRouterModel,
  sendOpenRouterChat,
} from '../poker/llmReview';
import { InlineCardPill, SuitIcon } from './PlayingCard';

interface LLMHandReviewModalProps {
  hand: ReviewedHand;
  sessionApiKey: string;
  onChangeSessionApiKey: (key: string) => void;
  onClose: () => void;
}

interface CompletedReviewTurn {
  id: string;
  title: string;
  subtitle: string;
  userPrompt: string;
  assistantReply: string;
  snapshot?: HeroDecisionSnapshot;
  isWrapUp?: boolean;
  isFollowUp?: boolean;
  modelUsed?: string;
  totalTokens?: number;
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
  sessionApiKey,
  onChangeSessionApiKey,
  onClose,
}) => {
  const [status, setStatus] = useState<OpenRouterStatus | null>(null);
  const [model, setModel] = useState<string>(() => loadSavedOpenRouterModel());
  const [blindMode, setBlindMode] = useState<boolean>(false);
  const [showSettings, setShowSettings] = useState<boolean>(false);
  const [showSystemPrompt, setShowSystemPrompt] = useState<boolean>(false);
  const [expandedPromptIds, setExpandedPromptIds] = useState<Record<string, boolean>>({});

  const [completedTurns, setCompletedTurns] = useState<CompletedReviewTurn[]>([]);
  const [nextDecisionIdx, setNextDecisionIdx] = useState<number>(0);
  const [wrapUpCompleted, setWrapUpCompleted] = useState<boolean>(false);
  const [isLoading, setIsLoading] = useState<boolean>(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [followUpText, setFollowUpText] = useState<string>('');

  const feedEndRef = useRef<HTMLDivElement>(null);

  const systemPrompt = useMemo(() => buildHandReviewSystemPrompt(hand), [hand]);
  const snapshots = hand.decisionSnapshots;
  const totalDecisions = snapshots.length;
  const hasKeyAvailable = Boolean(status?.serverKeyConfigured || sessionApiKey.trim());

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

  const handleRestart = () => {
    setCompletedTurns([]);
    setNextDecisionIdx(0);
    setWrapUpCompleted(false);
    setErrorMsg(null);
    setFollowUpText('');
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

  const handleNextTurn = async () => {
    if (isLoading) return;
    setErrorMsg(null);

    if (!hasKeyAvailable) {
      setShowSettings(true);
      setErrorMsg('Configure OPENROUTER_API_KEY in .env.local or enter a session API key below.');
      return;
    }

    // Determine whether we are analyzing the next Hero decision or running the Final Wrap-Up
    const isDecisionTurn = nextDecisionIdx < totalDecisions;
    const isWrapUpTurn = !isDecisionTurn && !wrapUpCompleted;
    if (!isDecisionTurn && !isWrapUpTurn) return;

    let userPrompt: string;
    let turnTitle: string;
    let turnSubtitle: string;
    let snapshot: HeroDecisionSnapshot | undefined;

    if (isDecisionTurn) {
      snapshot = snapshots[nextDecisionIdx];
      const prevSnapshot = nextDecisionIdx > 0 ? snapshots[nextDecisionIdx - 1] : undefined;
      userPrompt = buildDecisionTurnPrompt({
        hand,
        snapshot,
        blindMode,
        prevSnapshot,
      });
      turnTitle = `Turn ${snapshot.turnIndex} · ${snapshot.street.toUpperCase()}`;
      turnSubtitle = blindMode
        ? 'Blind spot analysis (action hidden)'
        : `Hero chose: ${formatHeroActionLabel(snapshot)}`;
    } else {
      userPrompt = buildFinalWrapUpPrompt(hand, blindMode);
      turnTitle = 'Final Wrap-Up · Outcome & Takeaways';
      turnSubtitle = hand.reachedShowdown
        ? `Showdown · Pot $${hand.finalPot.toFixed(0)}`
        : `Hand Result · Pot $${hand.finalPot.toFixed(0)}`;
    }

    setIsLoading(true);
    try {
      const res = await sendOpenRouterChat({
        messages: buildConversationMessages(userPrompt),
        model,
        sessionApiKey,
      });

      const newTurn: CompletedReviewTurn = {
        id: isDecisionTurn ? `turn-${snapshot!.turnIndex}` : 'wrap-up',
        title: turnTitle,
        subtitle: turnSubtitle,
        userPrompt,
        assistantReply: res.content,
        snapshot,
        isWrapUp: isWrapUpTurn,
        modelUsed: res.model,
        totalTokens: res.usage?.total_tokens,
      };

      setCompletedTurns(prev => [...prev, newTurn]);
      if (isDecisionTurn) {
        setNextDecisionIdx(idx => idx + 1);
      } else {
        setWrapUpCompleted(true);
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to reach OpenRouter.');
    } finally {
      setIsLoading(false);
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
        id: `followup-${Date.now()}`,
        title: 'Follow-Up Question',
        subtitle: question,
        userPrompt: question,
        assistantReply: res.content,
        isFollowUp: true,
        modelUsed: res.model,
        totalTokens: res.usage?.total_tokens,
      };
      setCompletedTurns(prev => [...prev, newTurn]);
      setFollowUpText('');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to reach OpenRouter.');
    } finally {
      setIsLoading(false);
    }
  };

  // Progressive context card: displays state up to the latest analyzed turn (or Turn 1 preview before starting)
  const activeContextSnapshot: HeroDecisionSnapshot | undefined =
    completedTurns.length > 0
      ? [...completedTurns].reverse().find(t => t.snapshot)?.snapshot
      : snapshots[0];

  const visibleBoard = wrapUpCompleted
    ? hand.finalBoard
    : activeContextSnapshot?.communityCards ?? [];

  const nextActionLabel =
    nextDecisionIdx < totalDecisions
      ? nextDecisionIdx === 0
        ? `Start Turn 1 (${snapshots[0].street.toUpperCase()})`
        : `Next Turn → Turn ${snapshots[nextDecisionIdx].turnIndex} (${snapshots[nextDecisionIdx].street.toUpperCase()})`
      : !wrapUpCompleted
        ? 'Final Wrap-Up (Showdown & Takeaways)'
        : 'All Turns Complete';

  const netStr = `${hand.heroNet > 0 ? '+' : hand.heroNet < 0 ? '-' : ''}$${Math.abs(hand.heroNet).toFixed(hand.heroNet % 1 === 0 ? 0 : 2)}`;

  return (
    <div className="llm-modal-backdrop" onClick={onClose} role="dialog" aria-modal="true" aria-label={`AI Hand Review for Hand #${hand.handCount}`}>
      <div className="llm-modal-shell" onClick={e => e.stopPropagation()}>
        {/* Header */}
        <div className="llm-modal-header">
          <div className="llm-header-left">
            <Sparkles size={18} style={{ color: 'var(--accent-cyan)', flexShrink: 0 }} />
            <div className="llm-header-title-group">
              <span className="llm-header-title">AI Hand Coach · Hand #{hand.handCount}</span>
              <div className="llm-header-meta">
                <span className="pos-badge-inline">{hand.heroPosition}</span>
                <span className="review-cards-inline">
                  {hand.heroCards.map((c, i) => (
                    <InlineCardPill key={i} card={c} />
                  ))}
                </span>
                <span className={`review-net-val ${hand.heroNet > 0 ? 'plus' : hand.heroNet < 0 ? 'minus' : ''}`}>
                  {netStr}
                </span>
                {hand.heroImageBeforeHand.handsBeforeHand > 0 && (
                  <span className="muted-small" title="Hero's session table image entering this hand">
                    · Image ({hand.heroImageBeforeHand.handsBeforeHand}h): ~
                    {Math.round(hand.heroImageBeforeHand.vpipPct ?? 0)}% VPIP
                    {hand.heroImageBeforeHand.aggressionFactor !== null
                      ? ` / ${hand.heroImageBeforeHand.aggressionFactor.toFixed(1)} AF`
                      : ''}
                  </span>
                )}
              </div>
            </div>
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
                title="Restart review from Turn 1"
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

        {/* Turn Progress Stepper */}
        <div className="llm-stepper-bar">
          {snapshots.map((snap, idx) => {
            const isDone = idx < nextDecisionIdx;
            const isCurrent = idx === nextDecisionIdx;
            return (
              <div
                key={snap.turnIndex}
                className={`llm-step-pill ${isDone ? 'done' : isCurrent ? 'current' : 'upcoming'}`}
              >
                {isDone && <CheckCircle2 size={12} />}
                <span>
                  {snap.turnIndex}. {snap.street.charAt(0).toUpperCase() + snap.street.slice(1)}
                </span>
              </div>
            );
          })}
          <div
            className={`llm-step-pill ${
              wrapUpCompleted ? 'done' : nextDecisionIdx >= totalDecisions ? 'current' : 'upcoming'
            }`}
          >
            {wrapUpCompleted && <CheckCircle2 size={12} />}
            <span>Wrap-Up</span>
          </div>
        </div>

        {/* Collapsible OpenRouter Config Drawer */}
        {showSettings && (
          <div className="llm-settings-drawer">
            <div className="llm-settings-grid">
              <div className="llm-field">
                <label className="llm-field-label">
                  <KeyRound size={12} />
                  <span>OpenRouter API Key</span>
                </label>
                {status?.serverKeyConfigured ? (
                  <div className="llm-env-connected">
                    <CheckCircle2 size={14} />
                    <span>Connected securely via server-side OPENROUTER_API_KEY (.env.local)</span>
                  </div>
                ) : (
                  <>
                    <input
                      type="password"
                      className="llm-input"
                      placeholder="sk-or-v1-... (held in memory only, never saved to disk)"
                      value={sessionApiKey}
                      onChange={e => onChangeSessionApiKey(e.target.value)}
                      autoComplete="off"
                    />
                    <span className="llm-field-hint">
                      Tip: Set <code>OPENROUTER_API_KEY</code> in <code>.env.local</code> so your key stays strictly server-side.
                    </span>
                  </>
                )}
              </div>

              <div className="llm-field">
                <label className="llm-field-label">
                  <span>OpenRouter Model</span>
                </label>
                <div className="llm-model-row">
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
                    <option value="__custom__">Custom OpenRouter Slug...</option>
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
              </div>
            </div>

            <div className="llm-settings-footer">
              <label className="llm-checkbox-label">
                <input
                  type="checkbox"
                  checked={blindMode}
                  disabled={completedTurns.length > 0}
                  onChange={e => setBlindMode(e.target.checked)}
                />
                <span>
                  Blind Mode — hide Hero&apos;s actual action until the next turn (test the coach before revealing your play)
                </span>
              </label>

              <button
                type="button"
                className="llm-text-btn"
                onClick={() => setShowSystemPrompt(s => !s)}
              >
                {showSystemPrompt ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                <span>{showSystemPrompt ? 'Hide' : 'Inspect'} System Prompt</span>
              </button>
            </div>

            {showSystemPrompt && (
              <pre className="llm-prompt-pre">{systemPrompt}</pre>
            )}
          </div>
        )}

        {/* Progressive Table & Opponent Ranges Context Banner */}
        {activeContextSnapshot && (
          <div className="llm-context-strip">
            <div className="llm-context-top">
              <div className="llm-context-item">
                <span className="metric-eyebrow">Current Stage</span>
                <strong style={{ color: 'var(--accent-cyan)' }}>
                  {wrapUpCompleted
                    ? 'Final Showdown / Outcome'
                    : `Turn ${activeContextSnapshot.turnIndex} · ${activeContextSnapshot.street.toUpperCase()}`}
                </strong>
              </div>
              <div className="llm-context-item">
                <span className="metric-eyebrow">Board</span>
                {visibleBoard.length > 0 ? (
                  <span className="review-cards-inline">
                    {visibleBoard.map((c, idx) => (
                      <InlineCardPill key={idx} card={c} />
                    ))}
                  </span>
                ) : (
                  <span className="muted-small">Preflop (no board yet)</span>
                )}
              </div>
              <div className="llm-context-item">
                <span className="metric-eyebrow">Pot / Facing</span>
                <span className="mono-small">
                  ${activeContextSnapshot.potBefore.toFixed(0)} ({(activeContextSnapshot.potBefore / activeContextSnapshot.betUnit).toFixed(1)} {activeContextSnapshot.betUnitLabel})
                  {' · '}
                  {activeContextSnapshot.toCall === 0 ? 'Checked to Hero' : `To call $${activeContextSnapshot.toCall}`}
                </span>
              </div>
            </div>

            {/* Opponent Estimated Ranges shown once flop is reached (or acted preflop) */}
            {activeContextSnapshot.street !== 'preflop' && activeContextSnapshot.activeOpponents.length > 0 && (
              <div className="llm-ranges-row">
                <span className="metric-eyebrow" style={{ marginRight: '6px' }}>
                  Opponent Ranges Fed to LLM:
                </span>
                {activeContextSnapshot.activeOpponents.map(opp => (
                  <span
                    key={opp.seatIndex}
                    className="llm-opp-range-chip"
                    title={`${opp.preflopLine} — ${opp.shorthandSummary}`}
                  >
                    <strong>{opp.playerName}</strong> ({opp.position}): {opp.percentOfHands.toFixed(0)}% · {opp.shorthandSummary}
                  </span>
                ))}
              </div>
            )}
          </div>
        )}

        {/* Main Multi-Turn Conversation Feed */}
        <div className="llm-feed">
          {totalDecisions === 0 ? (
            <div className="llm-empty-state">
              <p>No manual Hero decisions were recorded for this hand (e.g., Auto-Play Hero was enabled).</p>
            </div>
          ) : completedTurns.length === 0 ? (
            <div className="llm-empty-state">
              <Sparkles size={26} style={{ color: 'var(--accent-cyan)', marginBottom: '6px' }} />
              <h3>Ready for Multi-Turn +EV Limit Review</h3>
              <p>
                This hand has <strong>{totalDecisions} Hero decision{totalDecisions === 1 ? '' : 's'}</strong>.
                Click <strong>{nextActionLabel}</strong> below to feed Turn 1 to OpenRouter without future-street spoilers.
                Once the flop arrives, estimated opponent preflop ranges and range-weighted equity are included automatically.
              </p>
            </div>
          ) : (
            completedTurns.map(turn => {
              const promptExpanded = Boolean(expandedPromptIds[turn.id]);
              return (
                <div
                  key={turn.id}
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
                    {renderSafeMarkdown(turn.assistantReply)}
                  </div>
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

        {/* Footer Action Bar: Next Turn CTA + Optional Follow-Up */}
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
              {' · '}
              {Math.min(nextDecisionIdx, totalDecisions)}/{totalDecisions} decisions analyzed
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
      </div>
    </div>
  );
};
