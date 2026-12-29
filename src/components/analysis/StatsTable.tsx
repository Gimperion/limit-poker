import type React from 'react';
import { useState } from 'react';
import type { LineStats, StatsRow } from '../../poker/analysis';
import { formatMoney, signClass } from '../../poker/analysis';

const pctText = (v: number | null) => (v === null ? '–' : `${v.toFixed(0)}%`);

const COLUMNS: {
  id: keyof LineStats;
  label: string;
  help: string;
  render: (s: LineStats) => React.ReactNode;
}[] = [
  { id: 'hands', label: 'Hands', help: 'Hands dealt', render: s => s.hands },
  { id: 'avgNet', label: 'Avg/Hand', help: 'Average won or lost per hand', render: s => <span className={signClass(s.avgNet)}>{formatMoney(s.avgNet)}</span> },
  { id: 'bbPer100', label: 'BB/100', help: 'Big bets ($8) won per 100 hands', render: s => <span className={signClass(s.bbPer100)}>{s.bbPer100.toFixed(1)}</span> },
  { id: 'vpip', label: 'VPIP', help: 'Voluntarily put money in preflop', render: s => pctText(s.vpip) },
  { id: 'pfr', label: 'PFR', help: 'Raised preflop', render: s => pctText(s.pfr) },
  { id: 'threeBet', label: '3-Bet', help: 'Re-raised when facing one preflop raise', render: s => pctText(s.threeBet) },
  { id: 'sawFlop', label: 'Flop', help: 'Saw the flop', render: s => pctText(s.sawFlop) },
  { id: 'wwsf', label: 'WWSF', help: 'Won when saw flop', render: s => pctText(s.wwsf) },
  { id: 'wtsd', label: 'WTSD', help: 'Went to showdown after seeing the flop', render: s => pctText(s.wtsd) },
  { id: 'wsd', label: 'W$SD', help: 'Won money at showdown', render: s => pctText(s.wsd) },
  { id: 'af', label: 'AF', help: 'Postflop aggression: (bets + raises) / calls. A dash means no calls yet.', render: s => (s.af === null ? '–' : s.af.toFixed(1)) },
];

interface StatsTableProps {
  title: string;
  firstColumn: string;
  rows: StatsRow[];
  total?: LineStats;
  selectedKey?: string | null;
  onSelect?: (key: string) => void;
}

export const StatsTable: React.FC<StatsTableProps> = ({
  title,
  firstColumn,
  rows,
  total,
  selectedKey,
  onSelect,
}) => {
  const [sort, setSort] = useState<{ id: keyof LineStats; dir: 1 | -1 } | null>(null);

  // Unsorted keeps the caller's order (position order, strongest session first, ...).
  const sorted = sort
    ? [...rows].sort((a, b) => {
        const av = a.stats[sort.id];
        const bv = b.stats[sort.id];
        if (av === null) return bv === null ? 0 : 1;
        if (bv === null) return -1;
        return (av - bv) * sort.dir;
      })
    : rows;

  const cells = (stats: LineStats) =>
    COLUMNS.map(c => (
      <td key={c.id}>{stats.hands === 0 && c.id !== 'hands' ? '–' : c.render(stats)}</td>
    ));

  return (
    <section className="an-card">
      <div className="an-card-head">
        <h3>{title}</h3>
      </div>
      <div className="an-table-scroll">
        <table className="an-table">
          <thead>
            <tr>
              <th>{firstColumn}</th>
              {COLUMNS.map(c => (
                <th key={c.id} title={c.help} aria-sort={sort?.id === c.id ? (sort.dir === 1 ? 'ascending' : 'descending') : 'none'}>
                  <button
                    type="button"
                    onClick={() => setSort(prev => ({ id: c.id, dir: prev?.id === c.id && prev.dir === -1 ? 1 : -1 }))}
                  >
                    {c.label}
                    {sort?.id === c.id ? (sort.dir === 1 ? ' ▲' : ' ▼') : ''}
                  </button>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {sorted.map(r => (
              <tr key={r.key} className={selectedKey === r.key ? 'selected' : ''}>
                <th scope="row">
                  {onSelect ? (
                    <button type="button" className="an-row-btn" onClick={() => onSelect(r.key)}>
                      {r.label}
                    </button>
                  ) : (
                    r.label
                  )}
                </th>
                {cells(r.stats)}
              </tr>
            ))}
          </tbody>
          {total && (
            <tfoot>
              <tr>
                <th scope="row">Total</th>
                {cells(total)}
              </tr>
            </tfoot>
          )}
        </table>
      </div>
    </section>
  );
};
