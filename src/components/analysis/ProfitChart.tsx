import type React from 'react';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { AnalysisHand, ProfitPoint } from '../../poker/analysis';
import { formatMoney, profitSeries, signClass } from '../../poker/analysis';

/** Validated for colorblind separation against the dark panel surface. */
const SERIES: { key: keyof ProfitPoint; label: string; color: string }[] = [
  { key: 'total', label: 'Total', color: '#0891b2' },
  { key: 'showdown', label: 'Showdown', color: '#d97706' },
  { key: 'nonShowdown', label: 'Non-showdown', color: '#a855f7' },
];

const HEIGHT = 300;
const PAD = { top: 12, right: 16, bottom: 28, left: 62 };
const MAX_PATH_POINTS = 800;

function niceTicks(min: number, max: number): number[] {
  const rough = (max - min) / 5;
  const mag = 10 ** Math.floor(Math.log10(rough));
  const step = [1, 2, 5, 10].map(m => m * mag).find(s => s >= rough) ?? 10 * mag;
  const ticks: number[] = [];
  for (let t = Math.floor(min / step) * step; t < max + step; t += step) {
    ticks.push(Math.round(t * 100) / 100);
  }
  return ticks;
}

export const ProfitChart: React.FC<{ hands: AnalysisHand[] }> = ({ hands }) => {
  const wrapRef = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(800);
  const [hover, setHover] = useState<number | null>(null);

  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const observer = new ResizeObserver(([entry]) => setWidth(entry.contentRect.width));
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const points = useMemo(() => profitSeries(hands), [hands]);

  const { ticks, lo, hi } = useMemo(() => {
    let min = 0;
    let max = 0;
    for (const p of points) {
      min = Math.min(min, p.total, p.showdown, p.nonShowdown);
      max = Math.max(max, p.total, p.showdown, p.nonShowdown);
    }
    if (min === max) max = 8;
    const t = niceTicks(min, max);
    return { ticks: t, lo: t[0], hi: t[t.length - 1] };
  }, [points]);

  const last = points.length - 1;
  const plotW = Math.max(10, width - PAD.left - PAD.right);
  const plotH = HEIGHT - PAD.top - PAD.bottom;
  const x = (i: number) => PAD.left + (last > 0 ? (i / last) * plotW : 0);
  const y = (v: number) => PAD.top + ((hi - v) / (hi - lo)) * plotH;

  // Thin out very long histories; hover still reads the exact hand.
  const stride = Math.max(1, Math.ceil(points.length / MAX_PATH_POINTS));
  const drawn = points.map((_, i) => i).filter(i => i % stride === 0 || i === last);
  const path = (key: keyof ProfitPoint) =>
    drawn
      .map((i, n) => `${n === 0 ? 'M' : 'L'}${x(i).toFixed(1)},${y(points[i][key]).toFixed(1)}`)
      .join('');

  // Guard against a stale index after filters shrink the data.
  const active = hover !== null && hover <= last ? hover : null;

  const handlePointerMove = (e: React.PointerEvent<SVGSVGElement>) => {
    const px = e.clientX - e.currentTarget.getBoundingClientRect().left;
    const i = Math.round(((px - PAD.left) / plotW) * last);
    setHover(Math.max(0, Math.min(last, i)));
  };

  const handleKeyDown = (e: React.KeyboardEvent<SVGSVGElement>) => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    e.preventDefault();
    const delta = (e.key === 'ArrowLeft' ? -1 : 1) * (e.shiftKey ? 10 : 1);
    setHover(Math.max(0, Math.min(last, (active ?? last) + delta)));
  };

  const xTickCount = Math.min(last, Math.max(2, Math.floor(plotW / 110)));
  const xTicks = Array.from(
    new Set(
      Array.from({ length: xTickCount + 1 }, (_, i) => Math.round((i / Math.max(1, xTickCount)) * last))
    )
  );

  const readout = points[active ?? last];
  const hand = active !== null && active > 0 ? hands[active - 1] : null;

  return (
    <section className="an-card">
      <div className="an-card-head">
        <h3>Profit / loss over time</h3>
        <div className="an-legend">
          {SERIES.map(s => (
            <span key={s.key}>
              <i style={{ background: s.color }} />
              {s.label}{' '}
              <strong className={signClass(readout[s.key])}>{formatMoney(readout[s.key])}</strong>
            </span>
          ))}
        </div>
      </div>
      <div className="an-readout">
        {hand
          ? `After ${active} hands · ${new Date(hand.playedAt).toLocaleString()} · ${hand.handKey} in ${hand.position}: ${formatMoney(hand.net)}`
          : 'Hover the chart, or focus it and use the arrow keys, to inspect a hand.'}
      </div>
      <div ref={wrapRef}>
        <svg
          width={width}
          height={HEIGHT}
          className="an-chart"
          role="img"
          aria-label={`Cumulative profit over ${last} hands: ${formatMoney(points[last].total)}`}
          tabIndex={0}
          onPointerMove={handlePointerMove}
          onPointerLeave={() => setHover(null)}
          onKeyDown={handleKeyDown}
          onBlur={() => setHover(null)}
        >
          {ticks.map(t => (
            <g key={t}>
              <line x1={PAD.left} x2={PAD.left + plotW} y1={y(t)} y2={y(t)} className={t === 0 ? 'an-zero' : 'an-grid'} />
              <text x={PAD.left - 8} y={y(t) + 3} textAnchor="end">
                {formatMoney(t)}
              </text>
            </g>
          ))}
          {xTicks.map(i => (
            <text key={i} x={x(i)} y={HEIGHT - 8} textAnchor={i === last ? 'end' : 'middle'}>
              {i}
            </text>
          ))}
          {/* Total is drawn last so it stays on top. */}
          {[...SERIES].reverse().map(s => (
            <path key={s.key} d={path(s.key)} fill="none" stroke={s.color} strokeWidth={2} strokeLinejoin="round" />
          ))}
          {active !== null && (
            <g>
              <line x1={x(active)} x2={x(active)} y1={PAD.top} y2={PAD.top + plotH} className="an-crosshair" />
              {SERIES.map(s => (
                <circle key={s.key} cx={x(active)} cy={y(points[active][s.key])} r={4} fill={s.color} stroke="#0d131c" strokeWidth={2} />
              ))}
            </g>
          )}
        </svg>
      </div>
    </section>
  );
};
