import type React from 'react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { ChartColumn, Loader2, RefreshCw, X } from 'lucide-react';

import type { AnalysisHand, StatsRow } from '../../poker/analysis';
import {
  BIG_BET,
  POSITION_ORDER,
  computeStats,
  formatMoney,
  groupBy,
  handTypeRows,
  positionRows,
  signClass,
} from '../../poker/analysis';
import type { PositionName } from '../../poker/gameEngine';
import { fetchAnalysisHands } from '../../poker/handHistoryDb';
import { HandList } from './HandList';
import { ProfitChart } from './ProfitChart';
import { StartingHandMatrix } from './StartingHandMatrix';
import { StatsTable } from './StatsTable';
import './analysis.css';

type Tab = 'overview' | 'hands' | 'positions';
type PlayedBy = 'me' | 'auto' | 'all';

const TABS: { id: Tab; label: string }[] = [
  { id: 'overview', label: 'Overview' },
  { id: 'hands', label: 'Starting Hands' },
  { id: 'positions', label: 'Positions' },
];

function sessionLabel(id: string, first: AnalysisHand, currentSessionId: string): string {
  if (id === currentSessionId) return 'Current session';
  if (id === 'legacy-ai-reviews') return 'Imported AI reviews';
  return new Date(first.playedAt).toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}

/** Net result per hand per position as bars diverging from zero. */
const PositionBars: React.FC<{ rows: StatsRow[]; onSelect: (key: string) => void }> = ({ rows, onSelect }) => {
  const maxAbs = Math.max(0.01, ...rows.map(r => Math.abs(r.stats.avgNet)));
  return (
    <section className="an-card">
      <div className="an-card-head">
        <h3>Avg profit / loss per hand by position</h3>
        <span className="an-muted">Click a position to see its starting hands</span>
      </div>
      {rows.map(r => (
        <button key={r.key} type="button" className="an-bar-row" onClick={() => onSelect(r.key)}>
          <span>{r.label}</span>
          <span className="an-bar-track">
            {r.stats.avgNet !== 0 && (
              <i
                className={r.stats.avgNet > 0 ? 'plus' : 'minus'}
                style={{ width: `${(Math.abs(r.stats.avgNet) / maxAbs) * 50}%` }}
              />
            )}
          </span>
          <strong className={signClass(r.stats.avgNet)}>
            {r.stats.hands === 0 ? '–' : formatMoney(r.stats.avgNet)}
          </strong>
        </button>
      ))}
    </section>
  );
};

export const AnalysisDashboard: React.FC<{ currentSessionId: string; onClose: () => void }> = ({
  currentSessionId,
  onClose,
}) => {
  const [allHands, setAllHands] = useState<AnalysisHand[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const [tab, setTab] = useState<Tab>('overview');
  const [sessionId, setSessionId] = useState('all');
  const [playedBy, setPlayedBy] = useState<PlayedBy>('me');
  const [position, setPosition] = useState<PositionName | 'all'>('all');
  const [handKey, setHandKey] = useState<string | null>(null);

  const load = useCallback(() => {
    void fetchAnalysisHands().then(res => {
      setFailed(res === null);
      if (res) setAllHands(res);
      setLoading(false);
    });
  }, []);

  useEffect(load, [load]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  const sessions = useMemo(
    () =>
      Array.from(groupBy(allHands ?? [], h => h.sessionId), ([id, group]) => ({
        id,
        label: sessionLabel(id, group[0], currentSessionId),
      })).reverse(),
    [allHands, currentSessionId]
  );

  const inSession = useMemo(
    () => (allHands ?? []).filter(h => sessionId === 'all' || h.sessionId === sessionId),
    [allHands, sessionId]
  );
  const hands = useMemo(
    () => inSession.filter(h => playedBy === 'all' || h.isAuto === (playedBy === 'auto')),
    [inSession, playedBy]
  );
  const autoHidden = playedBy === 'me' ? inSession.length - hands.length : 0;

  const overall = useMemo(() => computeStats(hands), [hands]);
  const byPosition = useMemo(() => positionRows(hands), [hands]);
  const sessionRows: StatsRow[] = useMemo(() => {
    const groups = groupBy(hands, h => h.sessionId);
    return sessions.flatMap(s => {
      const group = groups.get(s.id);
      return group ? [{ key: s.id, label: s.label, stats: computeStats(group) }] : [];
    });
  }, [hands, sessions]);

  const atPosition = useMemo(
    () => hands.filter(h => position === 'all' || h.position === position),
    [hands, position]
  );
  const handRows = useMemo(
    () => handTypeRows(atPosition).sort((a, b) => b.stats.avgNet - a.stats.avgNet),
    [atPosition]
  );
  const statsByKey = useMemo(() => new Map(handRows.map(r => [r.key, r.stats])), [handRows]);

  // The detail panel follows the position filter.
  const selectedHands = useMemo(
    () => atPosition.filter(h => h.handKey === handKey),
    [atPosition, handKey]
  );

  const openPosition = (key: string) => {
    setPosition(key as PositionName);
    setTab('hands');
  };

  const tiles: { label: string; value: string; tone?: string; help?: string }[] = [
    { label: 'Hands', value: String(overall.hands) },
    { label: 'Net', value: formatMoney(overall.net), tone: signClass(overall.net) },
    { label: 'Big bets', value: (overall.net / BIG_BET).toFixed(1), tone: signClass(overall.net), help: 'Net divided by $8' },
    { label: 'BB / 100', value: overall.bbPer100.toFixed(1), tone: signClass(overall.net) },
    { label: 'VPIP / PFR', value: `${overall.vpip.toFixed(0)}% / ${overall.pfr.toFixed(0)}%` },
    { label: 'WTSD', value: overall.wtsd === null ? '–' : `${overall.wtsd.toFixed(0)}%`, help: 'Went to showdown after seeing the flop' },
    { label: 'W$SD', value: overall.wsd === null ? '–' : `${overall.wsd.toFixed(0)}%`, help: 'Won money at showdown' },
    { label: 'Rake paid', value: `$${overall.rakePaid.toFixed(0)}`, help: 'Rake taken from pots you won' },
  ];

  let body: React.ReactNode;
  if (loading) {
    body = (
      <div className="db-center-msg">
        <Loader2 size={18} className="llm-spin" />
      </div>
    );
  } else if (failed) {
    body = <div className="llm-error-banner">Could not load hands from the local SQLite database.</div>;
  } else if (hands.length === 0) {
    body = (
      <div className="db-center-msg">
        <span>No hands match these filters.</span>
        {autoHidden > 0 && (
          <button type="button" className="llm-icon-btn" onClick={() => setPlayedBy('all')}>
            Include {autoHidden} auto-pilot hands
          </button>
        )}
      </div>
    );
  } else if (tab === 'overview') {
    body = (
      <>
        <ProfitChart hands={hands} />
        <PositionBars rows={byPosition} onSelect={openPosition} />
        <StatsTable title="Results by session" firstColumn="Session" rows={sessionRows} total={overall} />
      </>
    );
  } else if (tab === 'positions') {
    body = (
      <>
        <PositionBars rows={byPosition} onSelect={openPosition} />
        <StatsTable title="Statistics by position" firstColumn="Position" rows={byPosition} total={overall} onSelect={openPosition} />
        <p className="an-muted">
          Blinds are forced bets: folding every time would cost -25 BB/100 in the small blind and -50 BB/100 in the big blind.
        </p>
      </>
    );
  } else {
    body = (
      <>
        <div className="db-filter-pills" role="group" aria-label="Position">
          {(['all', ...POSITION_ORDER] as const).map(p => (
            <button
              key={p}
              type="button"
              className={`db-filter-pill ${position === p ? 'active' : ''}`}
              aria-pressed={position === p}
              onClick={() => setPosition(p)}
            >
              {p === 'all' ? 'All positions' : p}
            </button>
          ))}
        </div>
        <div className="an-split">
          <section className="an-card">
            <div className="an-card-head">
              <h3>Avg won / lost per hand by starting hand{position === 'all' ? '' : ` · ${position}`}</h3>
            </div>
            <StartingHandMatrix statsByKey={statsByKey} selectedKey={handKey} onSelect={setHandKey} />
          </section>
          <section className="an-card">
            {handKey && selectedHands.length > 0 ? (
              <>
                <div className="an-card-head">
                  <h3>
                    {handKey}{' '}
                    <span className={signClass(computeStats(selectedHands).avgNet)}>
                      {formatMoney(computeStats(selectedHands).avgNet)}/hand
                    </span>
                  </h3>
                  <span className="an-muted">
                    {selectedHands.length} {selectedHands.length === 1 ? 'hand' : 'hands'}
                  </span>
                </div>
                <div className="an-chips">
                  {positionRows(selectedHands)
                    .filter(r => r.stats.hands > 0)
                    .map(r => (
                      <span key={r.key}>
                        {r.label} ×{r.stats.hands}{' '}
                        <strong className={signClass(r.stats.avgNet)}>{formatMoney(r.stats.avgNet)}</strong>
                      </span>
                    ))}
                </div>
                <HandList key={`${handKey}:${position}`} hands={selectedHands} />
              </>
            ) : (
              <div className="db-center-msg">
                {handKey ? `No ${handKey} hands under these filters.` : 'Select a hand to see where you played it.'}
              </div>
            )}
          </section>
        </div>
        <StatsTable title="Statistics by starting hand" firstColumn="Hand" rows={handRows} selectedKey={handKey} onSelect={setHandKey} />
      </>
    );
  }

  return (
    <div className="db-modal-backdrop" onClick={onClose} role="dialog" aria-modal="true" aria-label="Hand analysis">
      <div className="db-modal-shell" onClick={e => e.stopPropagation()}>
        <div className="llm-modal-header">
          <div className="llm-header-left">
            <ChartColumn size={18} style={{ color: 'var(--accent-cyan)' }} />
            <span className="llm-header-title">Hand Analysis</span>
            <div className="db-filter-pills">
              {TABS.map(t => (
                <button
                  key={t.id}
                  type="button"
                  className={`db-filter-pill ${tab === t.id ? 'active' : ''}`}
                  aria-pressed={tab === t.id}
                  onClick={() => setTab(t.id)}
                >
                  {t.label}
                </button>
              ))}
            </div>
          </div>
          <div className="llm-header-actions">
            <select className="db-select" aria-label="Session" value={sessionId} onChange={e => setSessionId(e.target.value)}>
              <option value="all">All sessions</option>
              {sessions.map(s => (
                <option key={s.id} value={s.id}>
                  {s.label}
                </option>
              ))}
            </select>
            <select className="db-select" aria-label="Played by" value={playedBy} onChange={e => setPlayedBy(e.target.value as PlayedBy)}>
              <option value="me">My play</option>
              <option value="auto">Auto-pilot</option>
              <option value="all">All hands</option>
            </select>
            <button type="button" className="llm-icon-btn" onClick={load} title="Reload saved hands">
              <RefreshCw size={14} />
            </button>
            <button type="button" className="llm-close-btn" onClick={onClose} aria-label="Close analysis">
              <X size={16} />
            </button>
          </div>
        </div>

        {!loading && !failed && (
          <div className="db-stats-strip">
            {tiles.map(t => (
              <div key={t.label} className="db-stat-chip" title={t.help}>
                <span className="metric-eyebrow">{t.label}</span>
                <span className={`db-stat-val ${t.tone ?? ''}`}>{t.value}</span>
              </div>
            ))}
          </div>
        )}

        <div className="an-body">
          {autoHidden > 0 && hands.length > 0 && (
            <p className="an-muted">{autoHidden} auto-pilot hands are excluded.</p>
          )}
          {body}
        </div>
      </div>
    </div>
  );
};
