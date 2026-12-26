import type React from 'react';
import type { OpponentRangeEstimate } from '../poker/rangeEstimator';
import { RANK_CHARS } from '../poker/preflopModel';

interface OpponentRangePopoverProps {
  estimate: OpponentRangeEstimate;
  debugMode: boolean;
  archetypeStyle?: string;
  anchorClass: string;
}

function getHeatmapCellColor(weight: number): string {
  if (weight >= 0.85) return 'rgba(16, 185, 129, 0.92)'; // Emerald strong
  if (weight >= 0.60) return 'rgba(6, 182, 212, 0.82)';  // Cyan solid
  if (weight >= 0.35) return 'rgba(59, 130, 246, 0.65)'; // Blue medium
  if (weight >= 0.15) return 'rgba(59, 130, 246, 0.28)'; // Faint fringe
  return 'rgba(255, 255, 255, 0.04)';                    // Out of range
}

export const OpponentRangePopover: React.FC<OpponentRangePopoverProps> = ({
  estimate,
  debugMode,
  archetypeStyle,
  anchorClass,
}) => {
  return (
    <div className={`range-popover ${anchorClass}`} role="tooltip">
      <div className="range-popover-header">
        <div className="range-popover-title">
          <span className="range-popover-name">{estimate.playerName}</span>
          <span className="pos-badge-inline">{estimate.position}</span>
          {debugMode && archetypeStyle && (
            <span className="debug-archetype-pill">{archetypeStyle}</span>
          )}
        </div>
        <div className="range-popover-metrics">
          <span>{estimate.percentOfHands.toFixed(1)}%</span>
          <span className="muted-sep">·</span>
          <span>~{estimate.estimatedCombos} combos</span>
        </div>
      </div>

      <div className="range-popover-line">{estimate.preflopLine}</div>

      <div className="mini-heatmap-grid" aria-label="13 by 13 preflop range heatmap">
        {estimate.rangeGrid.map((row, rIdx) =>
          row.map((weight, cIdx) => {
            const label =
              rIdx === cIdx
                ? `${RANK_CHARS[rIdx]}${RANK_CHARS[cIdx]}`
                : rIdx < cIdx
                  ? `${RANK_CHARS[rIdx]}${RANK_CHARS[cIdx]}s`
                  : `${RANK_CHARS[cIdx]}${RANK_CHARS[rIdx]}o`;
            return (
              <div
                key={`${rIdx}-${cIdx}`}
                className="mini-heatmap-cell"
                style={{ backgroundColor: getHeatmapCellColor(weight) }}
                title={`${label}: ${Math.round(weight * 100)}%`}
              >
                {rIdx === cIdx ? RANK_CHARS[rIdx] : ''}
              </div>
            );
          })
        )}
      </div>

      <div className="range-popover-shorthand">{estimate.shorthandSummary}</div>
    </div>
  );
};
