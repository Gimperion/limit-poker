import type React from 'react';
import { useState } from 'react';
import type { AnalysisHand } from '../../poker/analysis';
import { formatMoney, signClass } from '../../poker/analysis';
import { fetchHandDetailFromDb } from '../../poker/handHistoryDb';
import { InlineCardPill } from '../PlayingCard';

const PAGE = 50;

/** Individual hands, newest first, each expandable into its action log. */
export const HandList: React.FC<{ hands: AnalysisHand[] }> = ({ hands }) => {
  const [openId, setOpenId] = useState<number | null>(null);
  const [logs, setLogs] = useState<Record<number, string[]>>({});
  const [limit, setLimit] = useState(PAGE);

  const toggle = (id: number) => {
    if (openId === id) {
      setOpenId(null);
      return;
    }
    setOpenId(id);
    if (logs[id]) return;
    void fetchHandDetailFromDb(id).then(detail => {
      if (!detail) {
        setOpenId(null); // collapse so a second click retries
        return;
      }
      const lines = detail.handLogLines.length > 0 ? detail.handLogLines : detail.reviewedHand.actionSummary;
      setLogs(prev => ({ ...prev, [id]: lines }));
    });
  };

  const newestFirst = [...hands].reverse();

  return (
    <div className="an-hand-list">
      {newestFirst.slice(0, limit).map(h => (
        <div key={h.id}>
          <button type="button" className="an-hand-row" aria-expanded={openId === h.id} onClick={() => toggle(h.id)}>
            <span className="an-muted">#{h.handNumber}</span>
            <span className="an-muted">{h.position}</span>
            <span>
              {h.cards.map((c, i) => (
                <InlineCardPill key={i} card={c} />
              ))}
            </span>
            <span>
              {h.board.map((c, i) => (
                <InlineCardPill key={i} card={c} />
              ))}
            </span>
            <strong className={signClass(h.net)}>{formatMoney(h.net)}</strong>
          </button>
          {openId === h.id && <pre className="an-log">{logs[h.id]?.join('\n') ?? 'Loading…'}</pre>}
        </div>
      ))}
      {newestFirst.length > limit && (
        <button type="button" className="llm-icon-btn" onClick={() => setLimit(l => l + PAGE)}>
          Show more ({newestFirst.length - limit} remaining)
        </button>
      )}
    </div>
  );
};
