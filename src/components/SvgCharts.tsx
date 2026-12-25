import { type ReactNode, useId, useState } from 'react';

export interface SvgReferenceLine {
  value: number;
  stroke: string;
  dash?: string;
  strokeWidth?: number;
  label?: string;
}

export interface SvgAreaTrendChartProps<T> {
  data: T[];
  getValue: (item: T) => number;
  getLabel: (item: T) => string;
  stroke: string;
  height?: number;
  showGrid?: boolean;
  showDots?: boolean;
  domain?: [number | 'auto', number | 'auto'];
  referenceLines?: SvgReferenceLine[];
  renderTooltip?: (item: T) => ReactNode;
  ariaLabel?: string;
}

function buildLinearDomain(values: number[], domain?: [number | 'auto', number | 'auto']): [number, number] {
  const minVal = values.length > 0 ? Math.min(...values) : 0;
  const maxVal = values.length > 0 ? Math.max(...values) : 1;
  let lo = domain && domain[0] !== 'auto' ? domain[0] : minVal;
  let hi = domain && domain[1] !== 'auto' ? domain[1] : maxVal;
  if (hi <= lo) {
    hi = lo + 1;
  }
  return [lo, hi];
}

export function SvgAreaTrendChart<T>({
  data,
  getValue,
  getLabel,
  stroke,
  height = 78,
  showGrid = false,
  showDots = false,
  domain,
  referenceLines = [],
  renderTooltip,
  ariaLabel,
}: SvgAreaTrendChartProps<T>) {
  const gradId = useId().replace(/[^a-zA-Z0-9_-]/g, '');
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);

  if (data.length === 0) return null;

  const rows = data.length === 1 ? [data[0], data[0]] : data;
  const values = rows.map(getValue);
  const refVals = referenceLines.map((r) => r.value).filter(Number.isFinite);
  const [yMin, yMax] = buildLinearDomain([...values, ...refVals], domain);
  const ySpan = Math.max(1e-6, yMax - yMin);

  const vw = 320;
  const vh = Math.max(60, height);
  const padL = 28;
  const padR = 8;
  const padT = 8;
  const padB = 18;
  const plotW = vw - padL - padR;
  const plotH = vh - padT - padB;

  const xOf = (i: number) =>
    rows.length <= 1 ? padL + plotW / 2 : padL + (i / (rows.length - 1)) * plotW;
  const yOf = (v: number) => padT + plotH - ((v - yMin) / ySpan) * plotH;

  const pts = rows.map((row, i) => ({ x: xOf(i), y: yOf(getValue(row)), row }));
  const linePath = pts
    .map((p, i) => `${i === 0 ? 'M' : 'L'}${p.x.toFixed(1)},${p.y.toFixed(1)}`)
    .join(' ');
  const areaPath = `${linePath} L${pts[pts.length - 1].x.toFixed(1)},${(padT + plotH).toFixed(1)} L${pts[0].x.toFixed(1)},${(padT + plotH).toFixed(1)} Z`;

  const yTicks = [yMax, yMin + ySpan / 2, yMin].map((v) => Math.round(v));
  const activePoint = hoverIdx !== null ? pts[Math.min(pts.length - 1, Math.max(0, hoverIdx))] : null;

  const firstLabel = getLabel(rows[0]);
  const lastLabel = getLabel(rows[rows.length - 1]);
  const midLabel = rows.length >= 3 ? getLabel(rows[Math.floor(rows.length / 2)]) : null;

  return (
    <div
      className="relative w-full h-full select-none"
      onMouseLeave={() => setHoverIdx(null)}
      role={ariaLabel ? 'img' : undefined}
      aria-label={ariaLabel}
    >
      <svg
        viewBox={`0 0 ${vw} ${vh}`}
        preserveAspectRatio="none"
        className="w-full h-full overflow-visible"
        onMouseMove={(e) => {
          const rect = e.currentTarget.getBoundingClientRect();
          if (rect.width <= 0) return;
          const relX = ((e.clientX - rect.left) / rect.width) * vw;
          const ratio = Math.max(0, Math.min(1, (relX - padL) / plotW));
          setHoverIdx(Math.round(ratio * (pts.length - 1)));
        }}
      >
        <defs>
          <linearGradient id={`area-${gradId}`} x1="0" y1="0" x2="0" y2="1">
            <stop offset="5%" stopColor={stroke} stopOpacity={0.34} />
            <stop offset="95%" stopColor={stroke} stopOpacity={0.02} />
          </linearGradient>
        </defs>

        {showGrid &&
          [0, 0.5, 1].map((frac) => {
            const gy = padT + plotH * frac;
            return (
              <line
                key={frac}
                x1={padL}
                x2={vw - padR}
                y1={gy}
                y2={gy}
                stroke="currentColor"
                strokeDasharray="3 3"
                className="text-slate-200 dark:text-slate-800"
              />
            );
          })}

        {yTicks.map((tick, idx) => (
          <text
            key={idx}
            x={padL - 4}
            y={padT + (plotH * idx) / 2 + 3}
            textAnchor="end"
            fontSize="9"
            fill="#94A3B8"
          >
            {tick}
          </text>
        ))}

        {referenceLines.map((rl, idx) => {
          const ry = yOf(rl.value);
          if (!Number.isFinite(ry)) return null;
          return (
            <g key={idx}>
              <line
                x1={padL}
                x2={vw - padR}
                y1={ry}
                y2={ry}
                stroke={rl.stroke}
                strokeWidth={rl.strokeWidth ?? 1}
                strokeDasharray={rl.dash ?? '3 3'}
                strokeOpacity={0.85}
              />
              {rl.label && (
                <text
                  x={vw - padR - 2}
                  y={Math.max(10, ry - 3)}
                  textAnchor="end"
                  fontSize="8.5"
                  fontWeight="600"
                  fill={rl.stroke}
                >
                  {rl.label}
                </text>
              )}
            </g>
          );
        })}

        <path d={areaPath} fill={`url(#area-${gradId})`} />
        <path d={linePath} fill="none" stroke={stroke} strokeWidth={2} strokeLinejoin="round" />

        {showDots &&
          pts.map((p, i) => (
            <circle key={i} cx={p.x} cy={p.y} r={2} fill={stroke} />
          ))}

        {activePoint && (
          <g>
            <line
              x1={activePoint.x}
              x2={activePoint.x}
              y1={padT}
              y2={padT + plotH}
              stroke="#94A3B8"
              strokeWidth={1}
              strokeDasharray="3 3"
            />
            <circle
              cx={activePoint.x}
              cy={activePoint.y}
              r={3.5}
              fill={stroke}
              stroke="#FFFFFF"
              strokeWidth={1.5}
            />
          </g>
        )}

        <text x={padL} y={vh - 4} fontSize="8.5" fill="#94A3B8" textAnchor="start">
          {firstLabel}
        </text>
        {midLabel && (
          <text x={padL + plotW / 2} y={vh - 4} fontSize="8.5" fill="#94A3B8" textAnchor="middle">
            {midLabel}
          </text>
        )}
        <text x={vw - padR} y={vh - 4} fontSize="8.5" fill="#94A3B8" textAnchor="end">
          {lastLabel}
        </text>
      </svg>

      {activePoint && renderTooltip && (
        <div
          className="pointer-events-none absolute top-1 z-10 -translate-x-1/2"
          style={{
            left: `${Math.min(82, Math.max(18, (activePoint.x / vw) * 100))}%`,
          }}
        >
          {renderTooltip(activePoint.row)}
        </div>
      )}
    </div>
  );
}

export interface SvgGroupedBarChartProps {
  data: { metric: string; routeA: number; routeB: number }[];
  nameA: string;
  nameB: string;
  colorA?: string;
  colorB?: string;
}

export function SvgGroupedBarChart({
  data,
  nameA,
  nameB,
  colorA = '#DC2626',
  colorB = '#0D9488',
}: SvgGroupedBarChartProps) {
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  if (data.length === 0) return null;

  const maxVal = Math.max(
    1,
    ...data.flatMap((d) => [d.routeA, d.routeB])
  );
  const yTicks = [maxVal, Math.round(maxVal / 2), 0];

  return (
    <div className="relative flex flex-col w-full h-full px-3 pt-1 pb-1 select-none" onMouseLeave={() => setHoverIdx(null)}>
      <div className="flex-1 flex gap-2 min-h-0">
        <div className="w-7 flex flex-col justify-between text-right text-[9px] font-mono text-slate-400 pb-5">
          {yTicks.map((t, i) => (
            <span key={i}>{t}</span>
          ))}
        </div>
        <div className="relative flex-1 flex items-end justify-around gap-3 pb-5 border-b border-slate-200 dark:border-slate-800">
          {[0, 0.5].map((frac) => (
            <div
              key={frac}
              aria-hidden="true"
              className="pointer-events-none absolute inset-x-0 border-t border-dashed border-slate-200 dark:border-slate-800"
              style={{ top: `${frac * 100}%` }}
            />
          ))}
          {data.map((d, i) => {
            const hA = Math.max(2, Math.round((d.routeA / maxVal) * 100));
            const hB = Math.max(2, Math.round((d.routeB / maxVal) * 100));
            return (
              <div
                key={d.metric}
                onMouseEnter={() => setHoverIdx(i)}
                className="relative flex-1 h-full flex items-end justify-center gap-1 rounded hover:bg-slate-200/30 dark:hover:bg-slate-700/20 px-1"
              >
                <div
                  className="w-4 sm:w-6 rounded-t transition-[height]"
                  style={{ height: `${hA}%`, backgroundColor: colorA }}
                  title={`${nameA}: ${d.routeA}`}
                />
                <div
                  className="w-4 sm:w-6 rounded-t transition-[height]"
                  style={{ height: `${hB}%`, backgroundColor: colorB }}
                  title={`${nameB}: ${d.routeB}`}
                />
                <span className="absolute -bottom-5 left-1/2 -translate-x-1/2 text-[10px] text-slate-400 whitespace-nowrap">
                  {d.metric}
                </span>
              </div>
            );
          })}
          {hoverIdx !== null && data[hoverIdx] && (
            <div className="pointer-events-none absolute top-0 left-1/2 -translate-x-1/2 z-10 rounded-lg border border-slate-700 bg-slate-900/95 px-2.5 py-1.5 text-[10px] text-slate-100 shadow-lg whitespace-nowrap">
              <p className="font-semibold mb-0.5">{data[hoverIdx].metric}</p>
              <p className="font-mono">
                <span style={{ color: colorA }}>■</span> {nameA}: {data[hoverIdx].routeA}
                {' · '}
                <span style={{ color: colorB }}>■</span> {nameB}: {data[hoverIdx].routeB}
              </p>
            </div>
          )}
        </div>
      </div>
      <div className="mt-1 flex items-center justify-center gap-4 text-[10px] text-slate-500 dark:text-slate-400">
        <span className="inline-flex items-center gap-1.5">
          <span className="w-2 h-2 rounded-xs" style={{ backgroundColor: colorA }} />
          {nameA}
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="w-2 h-2 rounded-xs" style={{ backgroundColor: colorB }} />
          {nameB}
        </span>
      </div>
    </div>
  );
}

export interface SvgSingleBarItem {
  id: string;
  label: string;
  count: number;
  pct: number;
  color: string;
}

export function SvgSingleBarChart({
  data,
  unitLabel,
}: {
  data: SvgSingleBarItem[];
  unitLabel: string;
}) {
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  if (data.length === 0) return null;

  const maxVal = Math.max(1, ...data.map((d) => d.count));
  const yTicks = [maxVal, Math.round(maxVal / 2), 0];

  return (
    <div className="relative flex w-full h-full gap-2 pt-2 pb-5 select-none" onMouseLeave={() => setHoverIdx(null)}>
      <div className="w-7 flex flex-col justify-between text-right text-[9px] font-mono text-slate-400">
        {yTicks.map((t, i) => (
          <span key={i}>{t}</span>
        ))}
      </div>
      <div className="relative flex-1 flex items-end justify-around gap-2 border-b border-slate-200 dark:border-slate-800">
        {[0, 0.5].map((frac) => (
          <div
            key={frac}
            aria-hidden="true"
            className="pointer-events-none absolute inset-x-0 border-t border-dashed border-slate-200 dark:border-slate-800"
            style={{ top: `${frac * 100}%` }}
          />
        ))}
        {data.map((d, i) => {
          const pctH = d.count === 0 ? 0 : Math.max(4, Math.round((d.count / maxVal) * 100));
          return (
            <div
              key={d.id}
              onMouseEnter={() => setHoverIdx(i)}
              className="relative flex-1 h-full flex items-end justify-center px-1 rounded hover:bg-slate-200/30 dark:hover:bg-slate-700/20"
            >
              <div
                className="w-full max-w-[44px] rounded-t-md transition-[height]"
                style={{ height: `${pctH}%`, backgroundColor: d.color }}
                title={`${d.label}: ${d.count} ${unitLabel} (${d.pct}%)`}
              />
              <span className="absolute -bottom-5 left-1/2 -translate-x-1/2 text-[10px] text-slate-400 whitespace-nowrap">
                {d.label}
              </span>
            </div>
          );
        })}
        {hoverIdx !== null && data[hoverIdx] && (
          <div className="pointer-events-none absolute top-0 left-1/2 -translate-x-1/2 z-10 rounded-lg border border-slate-200 dark:border-slate-700 bg-white/95 dark:bg-[#14181F]/95 px-2.5 py-1.5 shadow-lg text-[11px] whitespace-nowrap">
            <p className="font-semibold text-slate-900 dark:text-white">{data[hoverIdx].label}</p>
            <p className="font-mono font-bold tabular-nums text-teal-600 dark:text-teal-400">
              {data[hoverIdx].count} {unitLabel} ({data[hoverIdx].pct}%)
            </p>
          </div>
        )}
      </div>
    </div>
  );
}
