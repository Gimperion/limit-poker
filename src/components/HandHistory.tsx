import type React from 'react';
import { useEffect, useRef } from 'react';
import { Database, ScrollText } from 'lucide-react';
import type { Suit } from '../poker/deck';
import { SuitIcon } from './PlayingCard';

interface HandHistoryProps {
  logs: string[];
  totalDbHands: number;
  onOpenHandDb: () => void;
}

const SUIT_CHAR_MAP: Record<string, Suit> = {
  '♥': 'H',
  '♦': 'D',
  '♣': 'C',
  '♠': 'S',
};

const CARD_TOKEN_REGEX = /(\b(?:10|[2-9AJQK])[♥♦♣♠])/g;

function renderFormattedLogLine(line: string): React.ReactNode {
  const parts = line.split(CARD_TOKEN_REGEX);
  if (parts.length === 1) return line;
  return parts.map((part, i) => {
    const lastChar = part.slice(-1);
    const suit = SUIT_CHAR_MAP[lastChar];
    if (!suit) return <span key={i}>{part}</span>;
    const rank = part.slice(0, -1);
    const isRed = suit === 'H' || suit === 'D';
    return (
      <span key={i} className={`log-card-token ${isRed ? 'suit-red' : 'suit-black'}`}>
        <span>{rank}</span>
        <SuitIcon suit={suit} size={11} />
      </span>
    );
  });
}

export const HandHistory: React.FC<HandHistoryProps> = ({
  logs,
  totalDbHands,
  onOpenHandDb,
}) => {
  const scrollRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [logs]);

  const getLogClass = (log: string) => {
    if (log.startsWith('===') || log.startsWith('Dealer button')) return 'log-entry header';
    if (log.startsWith('--- Flop') || log.startsWith('--- Turn') || log.startsWith('--- River')) return 'log-entry street';
    if (log.startsWith('--- Showdown')) return 'log-entry showdown';
    if (log.includes('wins') && (log.includes('with') || log.includes('uncontested'))) return 'log-entry winner';
    return 'log-entry';
  };

  return (
    <div className="hand-history-container">
      <div className="sidebar-title" style={{ justifyContent: 'space-between' }}>
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: '8px' }}>
          <ScrollText size={18} style={{ color: 'var(--accent-cyan)' }} />
          <span>Hand History Log</span>
        </span>
        <button
          type="button"
          className="instinct-toggle-btn is-hidden"
          onClick={onOpenHandDb}
          title="Open local SQLite Hand History Database"
        >
          <Database size={12} />
          <span>All DB ({totalDbHands})</span>
        </button>
      </div>
      <div className="log-scroll" ref={scrollRef}>
        {logs.map((log, idx) => (
          <div key={idx} className={getLogClass(log)}>
            {renderFormattedLogLine(log)}
          </div>
        ))}
        {logs.length === 0 && (
          <div style={{ color: 'var(--text-muted)', textAlign: 'center', marginTop: '20px' }}>
            No hand log yet.
          </div>
        )}
      </div>
    </div>
  );
};
