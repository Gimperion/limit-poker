import type React from 'react';
import { useEffect, useRef } from 'react';
import { ScrollText } from 'lucide-react';

interface HandHistoryProps {
  logs: string[];
}

export const HandHistory: React.FC<HandHistoryProps> = ({ logs }) => {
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
      <div className="sidebar-title">
        <ScrollText size={18} style={{ color: 'var(--accent-cyan)' }} />
        <span>Hand History Log</span>
      </div>
      <div className="log-scroll" ref={scrollRef}>
        {logs.map((log, idx) => (
          <div key={idx} className={getLogClass(log)}>
            {log}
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
