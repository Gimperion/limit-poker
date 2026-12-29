import type React from 'react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Bookmark,
  Check,
  ChevronLeft,
  ChevronRight,
  Copy,
  Database,
  Download,
  FileCode2,
  Loader2,
  NotebookPen,
  Search,
  Sparkles,
  Trash2,
  Users,
  X,
} from 'lucide-react';
import type { ActionEvent, BettingStreet } from '../poker/gameEngine';
import type { ReviewedHand } from '../poker/handReview';
import { LEAK_LABELS } from '../poker/handReview';
import type {
  HandDbDetail,
  HandDbFilter,
  HandDbListResponse,
  HandDbSessionSummary,
  HandDbSort,
  HandDbSummary,
} from '../poker/handHistoryDb';
import {
  deleteHandFromDb,
  exportHandsFromDb,
  fetchHandDetailFromDb,
  fetchHandsFromDb,
  setHandBookmarkInDb,
  updateHandNotesInDb,
} from '../poker/handHistoryDb';
import { formatHeroActionLabel } from '../poker/llmReview';
import { InlineCardPill } from './PlayingCard';

interface HandHistoryDatabaseModalProps {
  currentSessionId: string;
  isAiModalOpen: boolean;
  onOpenAIReview: (hand: ReviewedHand) => void;
  onBookmarkChanged?: (sessionId: string, handNumber: number, isBookmarked: boolean) => void;
  onTotalHandsChanged?: (totalAllHands: number) => void;
  onClose: () => void;
}

type DetailTab = 'replay' | 'math' | 'raw';

const FILTER_OPTIONS: { id: HandDbFilter; label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'leaks', label: 'Leaks' },
  { id: 'big-pots', label: 'Big Pots' },
  { id: 'bookmarked', label: 'Saved' },
  { id: 'ai-reviewed', label: 'AI Reviewed' },
  { id: 'showdown', label: 'Showdown' },
  { id: 'won', label: 'Won' },
  { id: 'lost', label: 'Lost' },
  { id: 'manual', label: 'Manual' },
];

function formatSessionDate(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}

function formatNet(val: number): string {
  const abs = Math.abs(val);
  const formatted = abs % 1 === 0 ? abs.toFixed(0) : abs.toFixed(2);
  if (val > 0) return `+$${formatted}`;
  if (val < 0) return `-$${formatted}`;
  return `$0`;
}

function formatSessionOptionLabel(s: HandDbSessionSummary, currentSessionId: string): string {
  const prefix =
    s.id === currentSessionId
      ? 'Current Session'
      : s.id === 'legacy-ai-reviews'
        ? 'Imported AI Reviews'
        : formatSessionDate(s.startedAt);
  return `${prefix} · ${s.handCount}h · ${formatNet(s.totalNet)}`;
}

function formatActionText(ev: ActionEvent): string {
  if (ev.action === 'sb') return `posts SB $${ev.amount}`;
  if (ev.action === 'bb') return `posts BB $${ev.amount}`;
  if (ev.action === 'fold') return 'folds';
  if (ev.action === 'check') return 'checks';
  if (ev.action === 'call') return `calls $${ev.amount}`;
  if (ev.action === 'bet') return `bets $${ev.amount}${ev.isDonkBet ? ' [donk]' : ''}`;
  const targetBet = ev.currentBetBefore - ev.facingToCall + ev.amount;
  const tag = ev.isCheckRaise ? ' [check-raise]' : ev.raisesCountAfter >= 4 ? ' [CAP]' : '';
  return `raises to $${targetBet}${tag}`;
}

export const HandHistoryDatabaseModal: React.FC<HandHistoryDatabaseModalProps> = ({
  currentSessionId,
  isAiModalOpen,
  onOpenAIReview,
  onBookmarkChanged,
  onTotalHandsChanged,
  onClose,
}) => {
  const [sessionId, setSessionId] = useState<string>('all');
  const [position, setPosition] = useState<string>('all');
  const [filter, setFilter] = useState<HandDbFilter>('all');
  const [sortBy, setSortBy] = useState<HandDbSort>('newest');
  const [searchInput, setSearchInput] = useState<string>('');
  const [debouncedSearch, setDebouncedSearch] = useState<string>('');
  const [page, setPage] = useState<number>(1);

  const [listData, setListData] = useState<HandDbListResponse | null>(null);
  const [loadingList, setLoadingList] = useState<boolean>(true);
  const [listError, setListError] = useState<string | null>(null);
  const [reloadToken, setReloadToken] = useState<number>(0);

  const [selectedHandId, setSelectedHandId] = useState<number | null>(null);
  const [loadedDetail, setLoadedDetail] = useState<HandDbDetail | null>(null);
  const [detailTab, setDetailTab] = useState<DetailTab>('replay');

  const [notesDraft, setNotesDraft] = useState<string>('');
  const [tagsDraft, setTagsDraft] = useState<string>('');
  const [savingNotes, setSavingNotes] = useState<boolean>(false);
  const [notesSavedToast, setNotesSavedToast] = useState<boolean>(false);

  const [confirmDeleteId, setConfirmDeleteId] = useState<number | null>(null);
  const [deleting, setDeleting] = useState<boolean>(false);
  const [copiedLog, setCopiedLog] = useState<boolean>(false);
  const [exporting, setExporting] = useState<boolean>(false);
  const [showRawJson, setShowRawJson] = useState<boolean>(false);

  // Debounce search input
  useEffect(() => {
    const t = setTimeout(() => {
      setDebouncedSearch(searchInput.trim());
      setPage(1);
    }, 220);
    return () => clearTimeout(t);
  }, [searchInput]);

  // Close on Escape (only when AI Coach modal is not stacked on top)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !isAiModalOpen) {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isAiModalOpen, onClose]);

  const detail =
    selectedHandId !== null && loadedDetail?.id === selectedHandId ? loadedDetail : null;
  const loadingDetail = selectedHandId !== null && detail === null;

  const triggerReload = useCallback(() => {
    setReloadToken(t => t + 1);
  }, []);

  // Fetch filtered hand list from SQLite whenever filters, pagination, or AI modal state change
  useEffect(() => {
    if (isAiModalOpen) return;
    let active = true;
    fetchHandsFromDb({
      sessionId,
      position,
      filter,
      search: debouncedSearch,
      sortBy,
      page,
      pageSize: 40,
    }).then(res => {
      if (!active) return;
      if (!res) {
        setListError('Could not load hands from local SQLite database.');
        setLoadingList(false);
        return;
      }
      setListError(null);
      setListData(res);
      onTotalHandsChanged?.(res.totalAllHands);
      setSelectedHandId(prev => {
        if (prev !== null && res.hands.some(h => h.id === prev)) return prev;
        return res.hands[0]?.id ?? null;
      });
      setLoadingList(false);
    });
    return () => {
      active = false;
    };
  }, [sessionId, position, filter, debouncedSearch, sortBy, page, isAiModalOpen, reloadToken, onTotalHandsChanged]);

  // Load selected hand detail (also refreshes after closing AI Hand Review so newly applied LLM leaks appear immediately)
  useEffect(() => {
    if (selectedHandId === null || isAiModalOpen) return;
    let active = true;
    fetchHandDetailFromDb(selectedHandId).then(res => {
      if (!active) return;
      setLoadedDetail(res);
      setNotesDraft(res?.notes ?? '');
      setTagsDraft(res?.tags.join(', ') ?? '');
      setConfirmDeleteId(null);
      setNotesSavedToast(false);
    });
    return () => {
      active = false;
    };
  }, [selectedHandId, isAiModalOpen, reloadToken]);

  const handleToggleBookmark = async (hand: Pick<HandDbSummary, 'id' | 'sessionId' | 'handNumber' | 'isBookmarked'>) => {
    const nextVal = !hand.isBookmarked;
    const res = await setHandBookmarkInDb({ id: hand.id, isBookmarked: nextVal });
    if (!res) return;

    setListData(prev => {
      if (!prev) return prev;
      return {
        ...prev,
        hands: prev.hands.map(h =>
          h.id === hand.id ? { ...h, isBookmarked: res.isBookmarked } : h
        ),
      };
    });
    setLoadedDetail(prev =>
      prev && prev.id === hand.id
        ? {
            ...prev,
            isBookmarked: res.isBookmarked,
            reviewedHand: { ...prev.reviewedHand, isBookmarked: res.isBookmarked },
          }
        : prev
    );
    onBookmarkChanged?.(hand.sessionId, hand.handNumber, res.isBookmarked);
  };

  const handleSaveNotes = async () => {
    if (!detail || savingNotes) return;
    setSavingNotes(true);
    const parsedTags = tagsDraft
      .split(',')
      .map(t => t.trim())
      .filter(Boolean);
    const res = await updateHandNotesInDb({
      id: detail.id,
      notes: notesDraft,
      tags: parsedTags,
    });
    setSavingNotes(false);
    if (!res) return;

    setLoadedDetail(prev =>
      prev && prev.id === res.id ? { ...prev, notes: res.notes, tags: res.tags } : prev
    );
    setListData(prev => {
      if (!prev) return prev;
      return {
        ...prev,
        hands: prev.hands.map(h =>
          h.id === res.id
            ? {
                ...h,
                hasNotes: res.notes.trim().length > 0,
                notesPreview: res.notes.trim().slice(0, 90),
                tags: res.tags,
              }
            : h
        ),
      };
    });
    setNotesSavedToast(true);
    setTimeout(() => setNotesSavedToast(false), 2000);
  };

  const handleConfirmDelete = async (id: number) => {
    if (deleting) return;
    setDeleting(true);
    const res = await deleteHandFromDb(id);
    setDeleting(false);
    setConfirmDeleteId(null);
    if (res?.deleted) {
      onTotalHandsChanged?.(res.totalAllHands);
      setSelectedHandId(null);
      setLoadedDetail(null);
      triggerReload();
    }
  };

  const handleExportJson = async () => {
    if (exporting) return;
    setExporting(true);
    const data = await exportHandsFromDb({
      sessionId,
      position,
      filter,
      search: debouncedSearch,
      sortBy,
    });
    setExporting(false);
    if (!data) return;

    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    const stamp = new Date().toISOString().slice(0, 10);
    a.download = `limit-poker-hands-${stamp}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  };

  const handleCopyLog = async () => {
    if (!detail) return;
    const lines =
      detail.handLogLines.length > 0
        ? detail.handLogLines
        : detail.reviewedHand.actionSummary;
    if (lines.length === 0) return;
    try {
      await navigator.clipboard.writeText(lines.join('\n'));
      setCopiedLog(true);
      setTimeout(() => setCopiedLog(false), 1800);
    } catch {
      // Ignore clipboard failures
    }
  };

  // Group structured actionLog by street for crisp replay
  const replayByStreet = useMemo(() => {
    if (!detail) return [];
    const streets: BettingStreet[] = ['preflop', 'flop', 'turn', 'river'];
    const result: { street: BettingStreet; events: ActionEvent[] }[] = [];
    for (const st of streets) {
      const evs = detail.actionLog.filter(e => e.street === st);
      if (evs.length > 0) {
        result.push({ street: st, events: evs });
      }
    }
    return result;
  }, [detail]);

  const stats = listData?.stats;

  return (
    <div
      className="db-modal-backdrop"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label="Hand History Database"
    >
      <div className="db-modal-shell" onClick={e => e.stopPropagation()}>
        {/* Header */}
        <div className="llm-modal-header">
          <div className="llm-header-left">
            <Database size={18} style={{ color: 'var(--accent-cyan)', flexShrink: 0 }} />
            <span className="llm-header-title">Hand History Database</span>
            <span className="db-sqlite-badge">
              SQLite · {listData ? `${listData.totalAllHands} hands · ${listData.totalSessions} session${listData.totalSessions === 1 ? '' : 's'}` : 'Loading...'}
            </span>
          </div>

          <div className="llm-header-actions">
            <button
              type="button"
              className="llm-icon-btn"
              onClick={handleExportJson}
              disabled={exporting || !listData || listData.totalFiltered === 0}
              title="Export currently filtered hands as JSON"
            >
              {exporting ? <Loader2 size={14} className="llm-spin" /> : <Download size={14} />}
              <span>Export JSON</span>
            </button>
            <button
              type="button"
              className="llm-close-btn"
              onClick={onClose}
              aria-label="Close Hand History Database"
            >
              <X size={18} />
            </button>
          </div>
        </div>

        {/* Aggregate Filtered Stats Bar */}
        {stats && (
          <div className="db-stats-strip">
            <div className="db-stat-chip">
              <span className="metric-eyebrow">Matching</span>
              <span className="db-stat-val">{stats.handsCount}h</span>
            </div>
            <div className="db-stat-chip">
              <span className="metric-eyebrow">Net P/L</span>
              <span className={`db-stat-val ${stats.totalNet > 0 ? 'plus' : stats.totalNet < 0 ? 'minus' : ''}`}>
                {formatNet(stats.totalNet)}
              </span>
            </div>
            <div className="db-stat-chip">
              <span className="metric-eyebrow">BB / 100</span>
              <span className={`db-stat-val ${stats.bbPer100 > 0 ? 'plus' : stats.bbPer100 < 0 ? 'minus' : ''}`}>
                {stats.bbPer100 >= 0 ? '+' : ''}{stats.bbPer100.toFixed(1)}
              </span>
            </div>
            <div className="db-stat-chip">
              <span className="metric-eyebrow">VPIP / PFR</span>
              <span className="db-stat-val">
                {stats.vpipPct.toFixed(0)}% / {stats.pfrPct.toFixed(0)}%
              </span>
            </div>
            <div className="db-stat-chip">
              <span className="metric-eyebrow">Saw Flop</span>
              <span className="db-stat-val">{stats.sawFlopPct.toFixed(0)}%</span>
            </div>
            <div className="db-stat-chip">
              <span className="metric-eyebrow">Showdown</span>
              <span className="db-stat-val">{stats.showdownPct.toFixed(0)}%</span>
            </div>
            <div className="db-stat-chip">
              <span className="metric-eyebrow">Avg Pot</span>
              <span className="db-stat-val">${stats.avgPot.toFixed(1)}</span>
            </div>
            <div className="db-stat-chip">
              <span className="metric-eyebrow">AI Leaks</span>
              <span className="db-stat-val" style={{ color: stats.totalLeaks > 0 ? 'var(--accent-gold)' : 'var(--accent-emerald)' }}>
                {stats.totalLeaks}
              </span>
            </div>
          </div>
        )}

        {/* Filter & Search Toolbar */}
        <div className="db-toolbar">
          <div className="db-toolbar-controls">
            <div className="db-search-box">
              <Search size={14} style={{ color: 'var(--text-muted)', flexShrink: 0 }} />
              <input
                type="text"
                className="db-search-input"
                placeholder="Search hand (AKs, QQ), board, hand name, notes, #..."
                value={searchInput}
                onChange={e => setSearchInput(e.target.value)}
              />
              {searchInput && (
                <button
                  type="button"
                  className="db-clear-search-btn"
                  onClick={() => setSearchInput('')}
                  aria-label="Clear search"
                >
                  <X size={12} />
                </button>
              )}
            </div>

            <select
              className="db-select"
              aria-label="Filter by session"
              value={sessionId}
              onChange={e => {
                setSessionId(e.target.value);
                setPage(1);
              }}
            >
              <option value="all">All Sessions ({listData?.sessions.length ?? 0})</option>
              {(listData?.sessions ?? []).map(s => (
                <option key={s.id} value={s.id}>
                  {formatSessionOptionLabel(s, currentSessionId)}
                </option>
              ))}
            </select>

            <select
              className="db-select"
              aria-label="Filter by position"
              value={position}
              onChange={e => {
                setPosition(e.target.value);
                setPage(1);
              }}
            >
              <option value="all">All Positions</option>
              <optgroup label="Position Groups">
                <option value="early">Early (UTG / UTG+1)</option>
                <option value="mid">Mid (MP1 / MP2)</option>
                <option value="late">Late (CO / BTN)</option>
                <option value="blinds">Blinds (SB / BB)</option>
              </optgroup>
              <optgroup label="Exact Seat">
                <option value="UTG">UTG</option>
                <option value="UTG+1">UTG+1</option>
                <option value="MP1">MP1</option>
                <option value="MP2">MP2</option>
                <option value="CO">CO</option>
                <option value="BTN">BTN</option>
                <option value="SB">SB</option>
                <option value="BB">BB</option>
              </optgroup>
            </select>

            <select
              className="db-select"
              aria-label="Sort hands"
              value={sortBy}
              onChange={e => {
                setSortBy(e.target.value as HandDbSort);
                setPage(1);
              }}
            >
              <option value="newest">Newest First</option>
              <option value="oldest">Oldest First</option>
              <option value="biggest-pot">Biggest Pot</option>
              <option value="biggest-win">Biggest Win</option>
              <option value="biggest-loss">Biggest Loss</option>
            </select>
          </div>

          <div className="db-filter-pills">
            {FILTER_OPTIONS.map(opt => (
              <button
                key={opt.id}
                type="button"
                className={`db-filter-pill ${filter === opt.id ? 'active' : ''}`}
                onClick={() => {
                  setFilter(opt.id);
                  setPage(1);
                }}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>

        {/* Split-Screen Body */}
        <div className="db-split-body">
          {/* Left Pane: Paginated Hand List */}
          <aside className="db-list-pane">
            <div className="db-list-scroll">
              {loadingList && !listData ? (
                <div className="db-center-msg">
                  <Loader2 size={18} className="llm-spin" />
                  <span>Loading hand history...</span>
                </div>
              ) : listError ? (
                <div className="llm-error-banner">{listError}</div>
              ) : listData && listData.hands.length === 0 ? (
                <div className="db-center-msg">
                  <Database size={24} style={{ color: 'var(--text-muted)' }} />
                  <strong style={{ color: 'var(--text-primary)' }}>No hands match these filters</strong>
                  <span className="muted-small">
                    {listData.totalAllHands === 0
                      ? 'Play a hand at the table and it will automatically be saved to your local SQLite database.'
                      : 'Try clearing the search query or switching filters.'}
                  </span>
                </div>
              ) : (
                (listData?.hands ?? []).map(hand => {
                  const isSelected = hand.id === selectedHandId;
                  const netClass = hand.heroNet > 0 ? 'plus' : hand.heroNet < 0 ? 'minus' : '';
                  return (
                    <div
                      key={hand.id}
                      className={`db-hand-row ${isSelected ? 'selected' : ''} ${hand.hasMajorLeak ? 'has-major' : ''}`}
                      onClick={() => setSelectedHandId(hand.id)}
                      role="button"
                      tabIndex={0}
                      onKeyDown={e => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          setSelectedHandId(hand.id);
                        }
                      }}
                    >
                      <div className="db-hand-row-top">
                        <div className="review-hand-id-group">
                          <span className="review-hand-num">#{hand.handNumber}</span>
                          <span className="pos-badge-inline">{hand.heroPosition}</span>
                          <span className="review-cards-inline">
                            {hand.heroCardsRaw.map((c, idx) => (
                              <InlineCardPill key={idx} card={c} />
                            ))}
                          </span>
                        </div>
                        <div className="review-hand-right-group">
                          <span className={`review-net-val ${netClass}`}>{formatNet(hand.heroNet)}</span>
                          <button
                            type="button"
                            className={`review-bookmark-icon ${hand.isBookmarked ? 'is-saved' : ''}`}
                            title={hand.isBookmarked ? 'Remove bookmark' : 'Bookmark hand'}
                            onClick={e => {
                              e.stopPropagation();
                              void handleToggleBookmark(hand);
                            }}
                          >
                            <Bookmark size={12} fill={hand.isBookmarked ? 'currentColor' : 'none'} />
                          </button>
                        </div>
                      </div>

                      <div className="db-hand-row-mid">
                        {hand.finalBoardRaw.length > 0 ? (
                          <span className="review-cards-inline">
                            {hand.finalBoardRaw.map((c, idx) => (
                              <InlineCardPill key={idx} card={c} />
                            ))}
                          </span>
                        ) : (
                          <span className="muted-small">Preflop end</span>
                        )}
                        <span className="muted-small">
                          Pot ${hand.finalPot.toFixed(0)} · {formatSessionDate(hand.playedAt)}
                        </span>
                      </div>

                      <div className="tag-row" style={{ marginTop: '4px' }}>
                        {hand.leakCategories.map(cat => (
                          <span
                            key={cat}
                            className={`review-flag-pill ${hand.hasMajorLeak ? 'flag-major' : 'flag-notable'}`}
                          >
                            {LEAK_LABELS[cat] ?? cat}
                          </span>
                        ))}
                        {hand.isBigPot && <span className="review-flag-pill flag-bigpot">Big Pot</span>}
                        {hand.hasAiReview && <span className="review-flag-pill flag-ai">AI</span>}
                        {hand.hasNotes && <span className="review-flag-pill flag-saved">Note</span>}
                        {hand.isAutoHero && <span className="db-auto-pill">Auto</span>}
                        {hand.tags.map(t => (
                          <span key={t} className="db-tag-pill">#{t}</span>
                        ))}
                      </div>
                    </div>
                  );
                })
              )}
            </div>

            {/* Pagination Footer */}
            {listData && listData.totalFiltered > 0 && (
              <div className="db-pagination-bar">
                <span className="muted-small">
                  Page {listData.page} / {listData.totalPages} ({listData.totalFiltered} hands)
                </span>
                <div style={{ display: 'flex', gap: '6px' }}>
                  <button
                    type="button"
                    className="llm-icon-btn"
                    disabled={listData.page <= 1 || loadingList}
                    onClick={() => setPage(p => Math.max(1, p - 1))}
                  >
                    <ChevronLeft size={14} />
                    <span>Prev</span>
                  </button>
                  <button
                    type="button"
                    className="llm-icon-btn"
                    disabled={listData.page >= listData.totalPages || loadingList}
                    onClick={() => setPage(p => Math.min(listData.totalPages, p + 1))}
                  >
                    <span>Next</span>
                    <ChevronRight size={14} />
                  </button>
                </div>
              </div>
            )}
          </aside>

          {/* Right Pane: Selected Hand Inspector */}
          <section className="db-detail-pane">
            {loadingDetail ? (
              <div className="db-center-msg" style={{ margin: 'auto' }}>
                <Loader2 size={20} className="llm-spin" />
                <span>Loading hand details...</span>
              </div>
            ) : !detail ? (
              <div className="db-center-msg" style={{ margin: 'auto' }}>
                <Database size={28} style={{ color: 'var(--text-muted)' }} />
                <strong style={{ color: 'var(--text-primary)' }}>Select a hand to inspect</strong>
                <span className="muted-small">
                  Full street-by-street action, showdown/rabbit-hunt cards, decision math, notes, and AI Coach launch.
                </span>
              </div>
            ) : (
              <div className="db-detail-scroll">
                {/* Detail Hero Card */}
                <div className="db-detail-hero">
                  <div className="db-detail-hero-top">
                    <div className="llm-header-left">
                      <span className="db-detail-title">Hand #{detail.handNumber}</span>
                      <span className="pos-badge-inline">{detail.heroPosition}</span>
                      <span className="review-cards-inline">
                        {detail.heroCardsRaw.map((c, idx) => (
                          <InlineCardPill key={idx} card={c} />
                        ))}
                      </span>
                      <span className="muted-small">({detail.heroHandKey})</span>
                      {detail.finalBoardRaw.length > 0 && (
                        <>
                          <span className="muted-small">on</span>
                          <span className="review-cards-inline">
                            {detail.finalBoardRaw.map((c, idx) => (
                              <InlineCardPill key={idx} card={c} />
                            ))}
                          </span>
                        </>
                      )}
                    </div>

                    <div className="db-detail-actions">
                      {detail.reviewedHand.decisionSnapshots.length > 0 && (
                        <button
                          type="button"
                          className="review-ai-launch-btn"
                          style={{ width: 'auto', padding: '5px 11px' }}
                          onClick={() => onOpenAIReview(detail.reviewedHand)}
                        >
                          <Sparkles size={13} />
                          <span>{detail.hasAiReview ? 'View AI Review' : 'AI Coach'}</span>
                        </button>
                      )}
                      <button
                        type="button"
                        className={`llm-icon-btn ${detail.isBookmarked ? 'active' : ''}`}
                        onClick={() => void handleToggleBookmark(detail)}
                      >
                        <Bookmark size={13} fill={detail.isBookmarked ? 'currentColor' : 'none'} />
                        <span>{detail.isBookmarked ? 'Saved' : 'Save'}</span>
                      </button>

                      {confirmDeleteId === detail.id ? (
                        <div className="db-delete-confirm">
                          <button
                            type="button"
                            className="db-danger-btn"
                            disabled={deleting}
                            onClick={() => void handleConfirmDelete(detail.id)}
                          >
                            {deleting ? 'Deleting...' : 'Confirm'}
                          </button>
                          <button
                            type="button"
                            className="llm-icon-btn"
                            disabled={deleting}
                            onClick={() => setConfirmDeleteId(null)}
                          >
                            Cancel
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          className="llm-icon-btn"
                          title="Delete hand from database"
                          onClick={() => setConfirmDeleteId(detail.id)}
                        >
                          <Trash2 size={13} />
                        </button>
                      )}
                    </div>
                  </div>

                  <div className="db-detail-metrics-grid">
                    <div className="math-cell">
                      <span className="metric-eyebrow">Hero Net</span>
                      <span className={`math-val ${detail.heroNet > 0 ? 'plus' : detail.heroNet < 0 ? 'minus' : ''}`}>
                        {formatNet(detail.heroNet)}
                      </span>
                    </div>
                    <div className="math-cell">
                      <span className="metric-eyebrow">Final Pot</span>
                      <span className="math-val">
                        ${detail.finalPot.toFixed(2)}{' '}
                        <span className="muted-small">(rake ${detail.rake.toFixed(2)})</span>
                      </span>
                    </div>
                    <div className="math-cell">
                      <span className="metric-eyebrow">Hero Put In</span>
                      <span className="math-val">${detail.heroInvested.toFixed(2)}</span>
                    </div>
                    <div className="math-cell">
                      <span className="metric-eyebrow">Played</span>
                      <span className="math-val" style={{ fontSize: '0.76rem' }}>
                        {formatSessionDate(detail.playedAt)}
                      </span>
                    </div>
                  </div>

                  {detail.reviewedHand.winnerSummaries.length > 0 && (
                    <div className="db-winner-bar">
                      <span className="metric-eyebrow">Result</span>
                      <span>{detail.reviewedHand.winnerSummaries.join(' | ')}</span>
                    </div>
                  )}
                </div>

                {/* Sub-tabs */}
                <div className="db-detail-tabs">
                  <button
                    type="button"
                    className={`db-detail-tab-btn ${detailTab === 'replay' ? 'active' : ''}`}
                    onClick={() => setDetailTab('replay')}
                  >
                    Replay &amp; Notes
                  </button>
                  <button
                    type="button"
                    className={`db-detail-tab-btn ${detailTab === 'math' ? 'active' : ''}`}
                    onClick={() => setDetailTab('math')}
                  >
                    Decision Math ({detail.reviewedHand.decisionSnapshots.length})
                  </button>
                  <button
                    type="button"
                    className={`db-detail-tab-btn ${detailTab === 'raw' ? 'active' : ''}`}
                    onClick={() => setDetailTab('raw')}
                  >
                    Raw Log &amp; JSON
                  </button>
                </div>

                {/* TAB 1: REPLAY & NOTES */}
                {detailTab === 'replay' && (
                  <div className="db-tab-content">
                    {/* AI-Classified Leaks */}
                    {detail.reviewedHand.flags.length > 0 && (
                      <div className="llm-left-card">
                        <div className="llm-left-card-title">
                          <span style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
                            <AlertTriangle size={13} style={{ color: 'var(--accent-gold)' }} />
                            AI-Classified Leaks ({detail.reviewedHand.flags.length})
                          </span>
                        </div>
                        {detail.reviewedHand.flags.map((f, idx) => (
                          <div key={idx} className={`review-flag-detail-box ${f.severity}`}>
                            <div className="review-flag-headline">
                              <span className="review-street-chip">{f.street.toUpperCase()}</span>
                              <span className={`review-flag-pill ${f.severity === 'major' ? 'flag-major' : 'flag-notable'}`}>
                                {LEAK_LABELS[f.category] ?? f.category}
                              </span>
                              <span>{f.headline}</span>
                            </div>
                            <div className="review-flag-sub">{f.detail}</div>
                          </div>
                        ))}
                      </div>
                    )}

                    {/* Street-by-Street Action Replay */}
                    <div className="llm-left-card">
                      <div className="llm-left-card-title">
                        <span>Street-by-Street Action</span>
                        <span className="muted-small">
                          {detail.reachedShowdown ? 'Reached Showdown' : `Ended on ${detail.finalStreet}`}
                        </span>
                      </div>

                      {replayByStreet.length > 0 ? (
                        <div className="db-streets-stack">
                          {replayByStreet.map(({ street, events }) => {
                            const streetCards =
                              street === 'flop'
                                ? detail.finalBoardRaw.slice(0, 3)
                                : street === 'turn'
                                  ? detail.finalBoardRaw.slice(3, 4)
                                  : street === 'river'
                                    ? detail.finalBoardRaw.slice(4, 5)
                                    : [];
                            return (
                              <div key={street} className="db-street-block">
                                <div className="db-street-header">
                                  <span className="review-street-chip">{street.toUpperCase()}</span>
                                  {streetCards.length > 0 && (
                                    <span className="review-cards-inline">
                                      {streetCards.map((c, idx) => (
                                        <InlineCardPill key={idx} card={c} />
                                      ))}
                                    </span>
                                  )}
                                </div>
                                <div className="db-street-events">
                                  {events.map((ev, idx) => {
                                    const isHero = ev.seatIndex === 0;
                                    const isAggro = ev.action === 'bet' || ev.action === 'raise';
                                    const isFold = ev.action === 'fold';
                                    return (
                                      <div
                                        key={idx}
                                        className={`db-action-line ${isHero ? 'is-hero' : ''} ${isAggro ? 'is-aggro' : ''} ${isFold ? 'is-fold' : ''}`}
                                      >
                                        <span className="db-action-actor">
                                          {isHero ? 'Hero' : ev.playerName.split(' ')[0]} ({ev.position})
                                        </span>
                                        <span className="db-action-verb">{formatActionText(ev)}</span>
                                      </div>
                                    );
                                  })}
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      ) : detail.reviewedHand.actionSummary.length > 0 ? (
                        <div className="db-streets-stack">
                          {detail.reviewedHand.actionSummary.map((line, idx) => (
                            <div key={idx} className="review-replay-line">
                              {line}
                            </div>
                          ))}
                        </div>
                      ) : (
                        <div className="muted-small">No structured action events stored for this hand.</div>
                      )}
                    </div>

                    {/* Showdown or Rabbit Hunt Reveal */}
                    {(detail.reviewedHand.showdownHands.length > 0 || detail.reviewedHand.rabbitHunt) && (
                      <div className="llm-left-card">
                        <div className="llm-left-card-title">
                          <span>
                            {detail.reviewedHand.showdownHands.length > 0
                              ? 'Showdown Hands'
                              : 'Rabbit Hunt & Unshown Cards'}
                          </span>
                          {detail.reviewedHand.rabbitHunt &&
                            detail.reviewedHand.rabbitHunt.undealtBoardCards.length > 0 && (
                              <span className="review-cards-inline llm-rabbit-cards-group">
                                <span className="llm-rabbit-tag">Runout</span>
                                {detail.reviewedHand.rabbitHunt.undealtBoardCards.map((c, i) => (
                                  <InlineCardPill key={i} card={c} />
                                ))}
                              </span>
                            )}
                        </div>

                        {detail.reviewedHand.showdownHands.length > 0 ? (
                          <div className="db-showdown-grid">
                            {detail.reviewedHand.showdownHands.map(sh => (
                              <div key={sh.seatIndex} className="llm-villain-range-item">
                                <div className="llm-villain-range-head">
                                  <span>
                                    <strong>{sh.playerName}</strong> ({sh.position}){sh.isWinner ? ' ★' : ''}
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
                          </div>
                        ) : detail.reviewedHand.rabbitHunt ? (
                          <div className="db-showdown-grid">
                            <div className="llm-villain-range-item llm-rabbit-hero-row">
                              <div className="llm-villain-range-head">
                                <span>
                                  <strong>Hero</strong> ({detail.heroPosition})
                                  {detail.reviewedHand.rabbitHunt.hypotheticalWinnerSeats.includes(0) ? ' ★' : ''}
                                </span>
                                <span className="review-cards-inline">
                                  {detail.heroCardsRaw.map((c, i) => (
                                    <InlineCardPill key={i} card={c} />
                                  ))}
                                </span>
                              </div>
                              <div className="muted-small">
                                {detail.reviewedHand.rabbitHunt.heroFinalHandName}
                              </div>
                            </div>
                            {detail.reviewedHand.rabbitHunt.villainHands
                              .filter(v =>
                                detail.reviewedHand.rabbitHunt!.keyVillainSeats.includes(v.seatIndex)
                              )
                              .map(v => (
                                <div key={v.seatIndex} className="llm-villain-range-item">
                                  <div className="llm-villain-range-head">
                                    <span>
                                      <strong>{v.playerName}</strong> ({v.position})
                                      {detail.reviewedHand.rabbitHunt!.hypotheticalWinnerSeats.includes(
                                        v.seatIndex
                                      )
                                        ? ' ★'
                                        : ''}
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
                        ) : null}
                      </div>
                    )}

                    {/* 8-Player Table Lineup */}
                    {detail.players.length > 0 && (
                      <div className="llm-left-card">
                        <div className="llm-left-card-title">
                          <span style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
                            <Users size={13} style={{ color: 'var(--accent-blue)' }} />
                            Table Lineup ({detail.players.length} seats)
                          </span>
                        </div>
                        <div className="db-players-table">
                          {detail.players.map(p => (
                            <div
                              key={p.seatIndex}
                              className={`db-player-row ${p.isHero ? 'is-hero' : ''} ${p.isWinner ? 'is-winner' : ''}`}
                            >
                              <span className="pos-badge-inline">{p.position}</span>
                              <span className="db-player-name">
                                {p.isHero ? 'Hero' : p.name.split(' ')[0]}
                                <span className="muted-small"> · {p.style}</span>
                              </span>
                              <span className="review-cards-inline">
                                {p.holeCards.map((c, i) => (
                                  <InlineCardPill key={i} card={c} />
                                ))}
                              </span>
                              <span className="mono-small" style={{ color: 'var(--text-secondary)' }}>
                                In ${p.totalHandBet.toFixed(0)}
                              </span>
                              <span className="mono-small" style={{ color: 'var(--accent-emerald)' }}>
                                ${p.endingChips.toFixed(0)}
                              </span>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}

                    {/* Personal Notes & Tags */}
                    <div className="llm-left-card">
                      <div className="llm-left-card-title">
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
                          <NotebookPen size={13} style={{ color: 'var(--accent-cyan)' }} />
                          Study Notes &amp; Tags
                        </span>
                        {notesSavedToast && (
                          <span className="llm-saved-badge">Saved to SQLite</span>
                        )}
                      </div>
                      <textarea
                        className="db-notes-textarea"
                        rows={3}
                        placeholder="Add personal study notes about this spot, reads, or alternative lines..."
                        value={notesDraft}
                        onChange={e => setNotesDraft(e.target.value)}
                      />
                      <div className="db-notes-footer">
                        <input
                          type="text"
                          className="llm-input"
                          style={{ flex: 1 }}
                          placeholder="Tags (comma-separated, e.g. check-raise, river-call, multiway)"
                          value={tagsDraft}
                          onChange={e => setTagsDraft(e.target.value)}
                        />
                        <button
                          type="button"
                          className="llm-followup-btn"
                          disabled={savingNotes}
                          onClick={() => void handleSaveNotes()}
                        >
                          {savingNotes ? <Loader2 size={12} className="llm-spin" /> : <Check size={12} />}
                          <span>Save Notes</span>
                        </button>
                      </div>
                    </div>
                  </div>
                )}

                {/* TAB 2: DECISION MATH */}
                {detailTab === 'math' && (
                  <div className="db-tab-content">
                    {detail.reviewedHand.decisionSnapshots.length === 0 ? (
                      <div className="compact-info-card" style={{ textAlign: 'center', padding: '18px' }}>
                        <span className="muted-small">
                          No manual Hero decision snapshots were captured for this hand (e.g., Auto-Play Hero was enabled).
                        </span>
                      </div>
                    ) : (
                      detail.reviewedHand.decisionSnapshots.map(snap => (
                        <div key={snap.turnIndex} className="llm-left-card">
                          <div className="llm-left-card-title">
                            <span>
                              Turn {snap.turnIndex} · {snap.street.toUpperCase()}
                            </span>
                            <span className="pos-badge-inline">{formatHeroActionLabel(snap)}</span>
                          </div>

                          <div className="llm-stat-row">
                            <span className="muted-small">
                              Pot ${snap.potBefore.toFixed(0)} ({(snap.potBefore / snap.betUnit).toFixed(1)} {snap.betUnitLabel}) · Facing ${snap.toCall}
                            </span>
                            {snap.communityCards.length > 0 && (
                              <span className="review-cards-inline">
                                {snap.communityCards.map((c, idx) => (
                                  <InlineCardPill key={idx} card={c} />
                                ))}
                              </span>
                            )}
                          </div>

                          {snap.preflopMath && (
                            <div className="llm-math-subcard">
                              <div className="llm-stat-row">
                                <span className="muted-small">{snap.preflopMath.spotLabel}</span>
                                <span className="mono-small">
                                  Top {snap.preflopMath.contextPercentile.toFixed(1)}% (Raise ≤{snap.preflopMath.effectiveTargetPfr}% · Play ≤{snap.preflopMath.effectiveTargetVpip}%)
                                </span>
                              </div>
                            </div>
                          )}

                          {snap.postflopMath && (
                            <div className="llm-math-subcard">
                              <div className="llm-stat-row">
                                <span className="hand-badge-primary">{snap.postflopMath.madeLabel}</span>
                                <span className="mono-small" style={{ color: 'var(--accent-cyan)' }}>
                                  Est. Eq {snap.postflopMath.equity.toFixed(1)}%
                                  {snap.toCall > 0
                                    ? ` vs ${snap.postflopMath.requiredEquity.toFixed(1)}% req (${snap.postflopMath.potOddsRatio.toFixed(1)}:1)`
                                    : ''}
                                </span>
                              </div>
                              {(snap.postflopMath.cleanOuts > 0 || snap.postflopMath.dirtyOuts > 0) &&
                                snap.street !== 'river' && (
                                  <div className="muted-small">
                                    Outs: {snap.postflopMath.cleanOuts} clean, {snap.postflopMath.dirtyOuts} dirty ({snap.postflopMath.nextCardHitPct.toFixed(1)}% next card)
                                  </div>
                                )}
                            </div>
                          )}

                          {snap.activeOpponents.length > 0 && (
                            <div className="db-opp-ranges-compact">
                              {snap.activeOpponents.map(opp => (
                                <div key={opp.seatIndex} className="db-opp-range-chip">
                                  <strong>{opp.playerName}</strong> ({opp.position}):{' '}
                                  <span className="muted-small">
                                    {opp.hasActedPreflop ? `${opp.preflopLine} (~${opp.percentOfHands.toFixed(0)}%)` : 'Yet to act'}
                                  </span>
                                </div>
                              ))}
                            </div>
                          )}
                        </div>
                      ))
                    )}
                  </div>
                )}

                {/* TAB 3: RAW LOG & JSON */}
                {detailTab === 'raw' && (
                  <div className="db-tab-content">
                    <div className="llm-left-card">
                      <div className="llm-left-card-title">
                        <span>Text Hand History Log</span>
                        <button type="button" className="llm-text-btn" onClick={() => void handleCopyLog()}>
                          {copiedLog ? <Check size={12} /> : <Copy size={12} />}
                          <span>{copiedLog ? 'Copied!' : 'Copy Log'}</span>
                        </button>
                      </div>
                      <pre className="llm-prompt-pre" style={{ maxHeight: '300px' }}>
                        {detail.handLogLines.length > 0
                          ? detail.handLogLines.join('\n')
                          : detail.reviewedHand.actionSummary.join('\n') || 'No text log stored.'}
                      </pre>
                    </div>

                    <div className="llm-left-card">
                      <div className="llm-left-card-title">
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
                          <FileCode2 size={13} style={{ color: 'var(--accent-cyan)' }} />
                          Stored SQLite Record (Schema v{detail.schemaVersion})
                        </span>
                        <button
                          type="button"
                          className="llm-text-btn"
                          onClick={() => setShowRawJson(v => !v)}
                        >
                          {showRawJson ? 'Hide JSON' : 'Inspect Full JSON'}
                        </button>
                      </div>
                      <div className="muted-small">
                        DB ID: <code>{detail.id}</code> · UUID: <code>{detail.handUuid}</code> · Session: <code>{detail.sessionId}</code> · Review Key: <code>{detail.reviewKey}</code>
                      </div>
                      {showRawJson && (
                        <pre className="llm-prompt-pre" style={{ maxHeight: '380px' }}>
                          {JSON.stringify(detail, null, 2)}
                        </pre>
                      )}
                    </div>
                  </div>
                )}
              </div>
            )}
          </section>
        </div>
      </div>
    </div>
  );
};
