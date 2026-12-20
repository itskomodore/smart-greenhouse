import { useId, useState, type PointerEvent } from 'react';
import type { MetricKey, SeriesPoint } from './api.js';

interface TrendChartProps {
  metric: MetricKey;
  label: string;
  unit: string;
  hours: number;
  now: number;
  rows: SeriesPoint[];
  runs: { ts: string; n: number }[];
  thresholds?: { low: number; high: number };
}

const fmtNum = (n: number) => Number(n.toFixed(1)).toString();

export function TrendChart({ metric, label, unit, hours, now, rows, runs, thresholds }: TrendChartProps) {
  const gradId = useId().replaceAll(':', '');
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);

  const points = rows.filter((r): r is SeriesPoint & Record<MetricKey, number> => r[metric] !== null);
  if (!points.length && !runs.length) {
    return <p className="muted empty-plot">No samples in this period.</p>;
  }

  const width = 760;
  const height = 240;
  const padL = 48;
  const padR = 18;
  const padT = 18;
  const padB = 30;
  const plotW = width - padL - padR;
  const plotH = height - padT - padB;
  const spanMs = hours * 3_600_000;

  const vals = points.map((p) => p[metric]);
  const lo = metric === 't' && points.length ? Math.floor(Math.min(...vals)) - 1 : 0;
  const hi = metric === 't' && points.length ? Math.ceil(Math.max(...vals)) + 1 : 100;
  const valSpan = Math.max(1, hi - lo);

  const xOf = (ts: string) => padL + plotW * (1 - (now - Date.parse(ts)) / spanMs);
  const yOf = (v: number) => padT + plotH * (1 - (Math.min(hi, Math.max(lo, v)) - lo) / valSpan);

  const gapThresholdMs = Math.max(900_000, spanMs / 80);
  let pathD = '';
  let prevTs: string | null = null;
  for (const r of rows) {
    const val = r[metric];
    if (val === null) {
      prevTs = null;
      continue;
    }
    const cx = xOf(r.ts);
    const cy = yOf(val);
    const cmd = prevTs && Date.parse(r.ts) - Date.parse(prevTs) < gapThresholdMs ? 'L' : 'M';
    pathD += `${cmd}${cx.toFixed(1)} ${cy.toFixed(1)} `;
    prevTs = r.ts;
  }

  const areaD = points.length >= 2
    ? `M ${xOf(points[0]!.ts).toFixed(1)} ${(padT + plotH).toFixed(1)} `
      + points.map((p) => `L ${xOf(p.ts).toFixed(1)} ${yOf(p[metric]).toFixed(1)}`).join(' ')
      + ` L ${xOf(points[points.length - 1]!.ts).toFixed(1)} ${(padT + plotH).toFixed(1)} Z`
    : '';

  const coords = points.map((p) => ({ x: xOf(p.ts), y: yOf(p[metric]), p }));

  const fmtAxis = (ms: number) =>
    new Date(ms).toLocaleString([], hours <= 24
      ? { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }
      : { month: 'short', day: 'numeric' });

  const fmtTip = (ts: string) =>
    new Date(ts).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });

  function onPointerMove(e: PointerEvent<SVGSVGElement>) {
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

  const active = hoverIdx !== null ? coords[hoverIdx] : null;
  const showSoilBand = metric === 'soil_pct' && thresholds && thresholds.low < thresholds.high;

  return (
    <div className="plot-wrap">
      <svg
        viewBox={`0 0 ${width} ${height}`}
        aria-label={`${label} over time, ${points.length} intervals`}
        onPointerMove={onPointerMove}
        onPointerLeave={() => setHoverIdx(null)}
      >
        <defs>
          <linearGradient id={gradId} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#378260" stopOpacity="0.22" />
            <stop offset="100%" stopColor="#378260" stopOpacity="0.02" />
          </linearGradient>
        </defs>

        {showSoilBand && (
          <>
            <rect
              x={padL}
              y={yOf(thresholds.high)}
              width={plotW}
              height={Math.max(0, yOf(thresholds.low) - yOf(thresholds.high))}
              fill="#d4ec9d"
              fillOpacity="0.32"
            />
            <line
              x1={padL}
              x2={width - padR}
              y1={yOf(thresholds.low)}
              y2={yOf(thresholds.low)}
              stroke="#378260"
              strokeOpacity="0.45"
              strokeDasharray="4 4"
            />
            <line
              x1={padL}
              x2={width - padR}
              y1={yOf(thresholds.high)}
              y2={yOf(thresholds.high)}
              stroke="#378260"
              strokeOpacity="0.45"
              strokeDasharray="4 4"
            />
          </>
        )}

        {[0, 1, 2, 3, 4].map((i) => {
          const y = padT + (plotH * i) / 4;
          const v = hi - ((hi - lo) * i) / 4;
          return (
            <g key={i}>
              <line x1={padL} x2={width - padR} y1={y} y2={y} stroke="#e3e9dd" />
              <text x={0} y={y + 4} fill="#61736d" fontSize="11">{fmtNum(v)}{unit}</text>
            </g>
          );
        })}

        {runs.map(({ ts, n }) => (
          <g key={ts} stroke="#397fa4">
            <title>{fmtTip(ts)} · {n} shared pump sessions</title>
            <line x1={xOf(ts)} x2={xOf(ts)} y1={padT} y2={padT + plotH} strokeDasharray="4 3" />
            <circle cx={xOf(ts)} cy={padT} r="4" fill="#397fa4" />
          </g>
        ))}
        {areaD && <path d={areaD} fill={`url(#${gradId})`} />}
        <path d={pathD} fill="none" stroke="#378260" strokeWidth="2.2" strokeLinejoin="round" strokeLinecap="round" />

        {points.length <= 60 && coords.map((c, idx) => (
          <circle key={idx} cx={c.x} cy={c.y} r="2.6" fill="#378260" />
        ))}

        {active && (
          <>
            <line
              x1={active.x}
              x2={active.x}
              y1={padT}
              y2={padT + plotH}
              stroke="#133d34"
              strokeOpacity="0.35"
              strokeDasharray="3 3"
            />
            <circle cx={active.x} cy={active.y} r="5" fill="#133d34" stroke="#d4ec9d" strokeWidth="2.2" />
          </>
        )}

        <text x={padL} y={height - 6} fill="#61736d" fontSize="11">{fmtAxis(now - spanMs)}</text>
        <text x={width - padR} y={height - 6} fill="#61736d" fontSize="11" textAnchor="end">{fmtAxis(now)}</text>
      </svg>

      {active && (
        <div
          className="plot-tooltip"
          style={{ left: `${Math.min(82, Math.max(18, (active.x / width) * 100))}%` }}
        >
          <strong>{fmtNum(active.p[metric])}{unit}</strong>
          <span>{fmtTip(active.p.ts)}</span>
        </div>
      )}
    </div>
  );
}
