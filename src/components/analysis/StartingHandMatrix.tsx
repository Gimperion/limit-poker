import type React from 'react';
import { useState } from 'react';
import type { LineStats } from '../../poker/analysis';
import { MATRIX_RANKS, formatMoney, matrixKey } from '../../poker/analysis';

interface StartingHandMatrixProps {
  statsByKey: Map<string, LineStats>;
  selectedKey: string | null;
  onSelect: (key: string) => void;
}

function formatCellAvg(val: number): string {
  const abs = Math.abs(val);
  if (abs >= 10) return `${val > 0 ? '+' : '-'}${Math.round(abs)}`;
  const body = abs.toFixed(1).replace(/\.0$/, '');
  if (body === '0') return '0';
  return `${val > 0 ? '+' : '-'}${body}`;
}

function describe(key: string, s: LineStats | undefined): string {
  if (!s) return `${key} · not dealt yet`;
  return `${key} · dealt ${s.hands}× · ${formatMoney(s.avgNet)}/hand · ${s.bbPer100.toFixed(0)} BB/100 · VPIP ${s.vpip.toFixed(0)}%`;
}

export const StartingHandMatrix: React.FC<StartingHandMatrixProps> = ({
  statsByKey,
  selectedKey,
  onSelect,
}) => {
  const [hovered, setHovered] = useState<string | null>(null);
  const maxAbs = Math.max(0.01, ...Array.from(statsByKey.values(), s => Math.abs(s.avgNet)));

  const background = (s: LineStats | undefined) => {
    if (!s) return undefined;
    if (s.avgNet === 0) return '#383838';
    // Square root keeps small results visible next to one huge pot.
    const alpha = 0.18 + 0.62 * Math.sqrt(Math.abs(s.avgNet) / maxAbs);
    return s.avgNet > 0 ? `rgba(16, 185, 129, ${alpha})` : `rgba(244, 63, 94, ${alpha})`;
  };

  const readoutKey = hovered ?? selectedKey;

  return (
    <div>
      <div className="an-readout">
        {readoutKey
          ? describe(readoutKey, statsByKey.get(readoutKey))
          : 'Suited hands are above the diagonal, offsuit below. Click a hand for detail.'}
      </div>
      <div className="an-matrix" onPointerLeave={() => setHovered(null)}>
        {MATRIX_RANKS.map((_, row) =>
          MATRIX_RANKS.map((__, col) => {
            const key = matrixKey(row, col);
            const s = statsByKey.get(key);
            return (
              <button
                key={key}
                type="button"
                className={`an-cell ${s ? '' : 'empty'} ${selectedKey === key ? 'selected' : ''}`}
                style={{ background: background(s) }}
                aria-label={describe(key, s)}
                aria-pressed={selectedKey === key}
                onPointerEnter={() => setHovered(key)}
                onFocus={() => setHovered(key)}
                onClick={() => onSelect(key)}
              >
                <span>{key}</span>
                {s && <small>{formatCellAvg(s.avgNet)}</small>}
              </button>
            );
          })
        )}
      </div>
    </div>
  );
};
