import { useId, useState, type PointerEvent } from 'react';
import type { Reading, TimeRange } from './api.js';

interface TrendChartProps {
  title: string;
  unit: string;
  color: string;
  range: TimeRange;
  readings: Reading[];
  valueOf: (r: Reading) => number;
  fixedMin?: number;
  fixedMax?: number;
  thresholds?: { low?: number; high?: number };
}

export function TrendChart({
  title,
  unit,
  color,
  range,
  readings,
  valueOf,
  fixedMin,
  fixedMax,
  thresholds,
}: TrendChartProps) {
  const gradId = useId().replaceAll(':', '');
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);

  const width = 560;
  const height = 190;
  const padL = 42;
  const padR = 14;
  const padT = 14;
  const padB = 26;

  const values = readings.map(valueOf);
  const rawMin = values.length ? Math.min(...values) : 0;
  const rawMax = values.length ? Math.max(...values) : 100;
  const min = fixedMin ?? Math.floor(rawMin - 1.5);
  const max = fixedMax ?? Math.ceil(rawMax + 1.5);
  const span = Math.max(1, max - min);

  const minVal = values.length ? Math.min(...values) : null;
  const maxVal = values.length ? Math.max(...values) : null;
  const avgVal = values.length ? values.reduce((a, b) => a + b, 0) / values.length : null;
  const latest = values.length ? values[values.length - 1] ?? null : null;

  const firstTs = readings[0] ? Date.parse(readings[0].ts) : 0;
  const lastTs = readings[readings.length - 1] ? Date.parse(readings[readings.length - 1]!.ts) : 1;
  const timeSpan = Math.max(1, lastTs - firstTs);

  const plotW = width - padL - padR;
  const plotH = height - padT - padB;

  const xOf = (ts: string) =>
    readings.length === 1 ? padL + plotW / 2 : padL + ((Date.parse(ts) - firstTs) / timeSpan) * plotW;
  const yAt = (val: number) => padT + (1 - (Math.min(max, Math.max(min, val)) - min) / span) * plotH;

  const coords = readings.map((r) => ({ x: xOf(r.ts), y: yAt(valueOf(r)) }));
  const linePoints = coords.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ');
  const areaPath = coords.length > 0
    ? `M ${coords[0]!.x.toFixed(1)},${(padT + plotH).toFixed(1)} `
      + coords.map((p) => `L ${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ')
      + ` L ${coords[coords.length - 1]!.x.toFixed(1)},${(padT + plotH).toFixed(1)} Z`
    : '';

  const formatAxisTime = (iso: string) => {
    const d = new Date(iso);
    if (range === '24h') return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    return d.toLocaleDateString([], { month: 'short', day: 'numeric' });
  };

  const formatTooltipTime = (iso: string) => {
    const d = new Date(iso);
    return d.toLocaleString([], {
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  };

  function handlePointerMove(e: PointerEvent<SVGSVGElement>) {
    if (coords.length === 0) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const relX = ((e.clientX - rect.left) / rect.width) * width;
    let best = 0;
    let bestDist = Infinity;
    for (let i = 0; i < coords.length; i++) {
      const dist = Math.abs(coords[i]!.x - relX);
      if (dist < bestDist) {
        bestDist = dist;
        best = i;
      }
    }
    setHoverIdx(best);
  }

  const activePoint = hoverIdx !== null ? coords[hoverIdx] : null;
  const activeReading = hoverIdx !== null ? readings[hoverIdx] : null;

  const hasTargetZone = thresholds?.low !== undefined && thresholds?.high !== undefined
    && thresholds.low < thresholds.high;
  const zoneTopY = hasTargetZone ? yAt(thresholds!.high!) : 0;
  const zoneBottomY = hasTargetZone ? yAt(thresholds!.low!) : 0;

  return (
    <div className="card chart-card">
      <div className="chart-head">
        <div>
          <span className="chart-title">{title}</span>
          {avgVal !== null && minVal !== null && maxVal !== null && (
            <div className="chart-meta tabular">
              <span>Min {minVal.toFixed(1)}</span>
              <span>Avg {avgVal.toFixed(1)}</span>
              <span>Max {maxVal.toFixed(1)}</span>
            </div>
          )}
        </div>
        <strong className="chart-latest tabular" style={{ color }}>
          {latest !== null ? `${latest.toFixed(1)}${unit}` : '—'}
        </strong>
      </div>

      {readings.length === 0 ? (
        <div className="chart-empty">No readings recorded in this window</div>
      ) : (
        <div className="chart-wrap">
          <svg
            viewBox={`0 0 ${width} ${height}`}
            className="chart-svg"
            role="img"
            aria-label={title}
            onPointerMove={handlePointerMove}
            onPointerLeave={() => setHoverIdx(null)}
          >
            <defs>
              <linearGradient id={gradId} x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor={color} stopOpacity="0.28" />
                <stop offset="100%" stopColor={color} stopOpacity="0.02" />
              </linearGradient>
            </defs>

            {hasTargetZone && (
              <rect
                x={padL}
                y={zoneTopY}
                width={plotW}
                height={Math.max(0, zoneBottomY - zoneTopY)}
                fill={color}
                fillOpacity="0.07"
              />
            )}

            <line x1={padL} y1={padT} x2={width - padR} y2={padT} className="grid-line" />
            <line x1={padL} y1={padT + plotH / 2} x2={width - padR} y2={padT + plotH / 2} className="grid-line" />
            <line x1={padL} y1={padT + plotH} x2={width - padR} y2={padT + plotH} className="grid-line" />

            {thresholds?.low !== undefined && (
              <line
                x1={padL}
                y1={yAt(thresholds.low)}
                x2={width - padR}
                y2={yAt(thresholds.low)}
                stroke={color}
                strokeOpacity="0.55"
                strokeWidth="1.2"
                strokeDasharray="4 4"
              />
            )}
            {thresholds?.high !== undefined && (
              <line
                x1={padL}
                y1={yAt(thresholds.high)}
                x2={width - padR}
                y2={yAt(thresholds.high)}
                stroke={color}
                strokeOpacity="0.55"
                strokeWidth="1.2"
                strokeDasharray="4 4"
              />
            )}

            <text x={padL - 8} y={padT + 4} className="axis-text tabular" textAnchor="end">{max.toFixed(0)}</text>
            <text x={padL - 8} y={padT + plotH / 2 + 4} className="axis-text tabular" textAnchor="end">{((min + max) / 2).toFixed(0)}</text>
            <text x={padL - 8} y={padT + plotH + 4} className="axis-text tabular" textAnchor="end">{min.toFixed(0)}</text>

            <path d={areaPath} fill={`url(#${gradId})`} />
            <polyline
              fill="none"
              stroke={color}
              strokeWidth="2.2"
              strokeLinejoin="round"
              strokeLinecap="round"
              points={linePoints}
            />

            {activePoint && (
              <>
                <line
                  x1={activePoint.x}
                  y1={padT}
                  x2={activePoint.x}
                  y2={padT + plotH}
                  className="crosshair-line"
                />
                <circle
                  cx={activePoint.x}
                  cy={activePoint.y}
                  r="4.5"
                  fill={color}
                  stroke="var(--surface)"
                  strokeWidth="2"
                />
              </>
            )}

            <text x={padL} y={height - 6} className="axis-text tabular">
              {formatAxisTime(readings[0]!.ts)}
            </text>
            <text x={width - padR} y={height - 6} className="axis-text tabular" textAnchor="end">
              {formatAxisTime(readings[readings.length - 1]!.ts)}
            </text>
          </svg>

          {activePoint && activeReading && (
            <div
              className="chart-tooltip tabular"
              style={{
                left: `${Math.min(82, Math.max(18, (activePoint.x / width) * 100))}%`,
              }}
            >
              <strong>{valueOf(activeReading).toFixed(1)}{unit}</strong>
              <span>{formatTooltipTime(activeReading.ts)}</span>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
