import { useEffect, useRef, useState, type KeyboardEvent, type RefObject } from 'react';

export const compact = (n: number) =>
  new Intl.NumberFormat(undefined, { notation: n >= 10_000 ? 'compact' : 'standard', maximumFractionDigits: 1 }).format(n);

const shortDate = (iso: string) => new Date(`${iso}T00:00:00`).toLocaleDateString([], { month: 'short', day: 'numeric' });

function niceMax(value: number): number {
  if (value <= 4) return 4;
  const magnitude = 10 ** Math.floor(Math.log10(value));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * magnitude).find((s) => s * 4 >= value) ?? magnitude * 10;
  return step * 4;
}

function useWidth<T extends HTMLElement>(): [RefObject<T | null>, number] {
  const ref = useRef<T>(null);
  const [width, setWidth] = useState(0);
  useEffect(() => {
    if (!ref.current) return;
    const observer = new ResizeObserver(([entry]) => setWidth(Math.floor(entry.contentRect.width)));
    observer.observe(ref.current);
    return () => observer.disconnect();
  }, []);
  return [ref, width];
}

export interface Series {
  key: string;
  name: string;
  color: string; // CSS variable reference, e.g. var(--series-1)
}

// Multi-series line chart: 2px lines, recessive grid, end labels, crosshair tooltip, keyboard stepping.
export function LineChart({ series, data, height = 220 }: { series: Series[]; data: ({ day: string } & Record<string, number | string>)[]; height?: number }) {
  const [ref, width] = useWidth<HTMLDivElement>();
  const [active, setActive] = useState<number | null>(null);
  const margin = { top: 10, right: 76, bottom: 24, left: 34 };
  const plotW = Math.max(width - margin.left - margin.right, 10);
  const plotH = height - margin.top - margin.bottom;
  const max = niceMax(Math.max(1, ...data.flatMap((d) => series.map((s) => Number(d[s.key]) || 0))));
  const x = (i: number) => margin.left + (data.length <= 1 ? 0 : (i / (data.length - 1)) * plotW);
  const y = (v: number) => margin.top + plotH - (v / max) * plotH;
  const ticks = [0, 1, 2, 3, 4].map((t) => (max / 4) * t);
  const labelEvery = Math.max(1, Math.ceil(data.length / Math.max(2, Math.floor(plotW / 70))));

  // End labels: nudge apart when the two series finish close together.
  const ends = series.map((s) => ({ s, y: y(Number(data[data.length - 1]?.[s.key]) || 0) })).sort((a, b) => a.y - b.y);
  for (let i = 1; i < ends.length; i++) if (ends[i].y - ends[i - 1].y < 14) ends[i].y = ends[i - 1].y + 14;

  const pick = (clientX: number, rect: DOMRect) => {
    const ratio = (clientX - rect.left - margin.left) / plotW;
    setActive(Math.min(data.length - 1, Math.max(0, Math.round(ratio * (data.length - 1)))));
  };

  const onKey = (event: KeyboardEvent) => {
    if (event.key === 'ArrowRight') setActive((a) => Math.min(data.length - 1, (a ?? -1) + 1));
    else if (event.key === 'ArrowLeft') setActive((a) => Math.max(0, (a ?? data.length) - 1));
    else if (event.key === 'Escape') setActive(null);
    else return;
    event.preventDefault();
  };

  const point = active !== null ? data[active] : null;
  const tooltipLeft = active !== null ? Math.min(Math.max(x(active) - 70, 0), Math.max(width - 150, 0)) : 0;

  return (
    <div ref={ref} className="chart-wrap" style={{ height }}>
      {width > 0 && (
        <svg
          width={width}
          height={height}
          role="img"
          tabIndex={0}
          aria-label={`${series.map((s) => s.name).join(' and ')} per day. Use left and right arrow keys to read each day.`}
          onKeyDown={onKey}
          onBlur={() => setActive(null)}
          onMouseMove={(e) => pick(e.clientX, e.currentTarget.getBoundingClientRect())}
          onMouseLeave={() => setActive(null)}
        >
          {ticks.map((t) => (
            <g key={t}>
              <line x1={margin.left} x2={margin.left + plotW} y1={y(t)} y2={y(t)} stroke="var(--border)" strokeDasharray={t === 0 ? undefined : '2 4'} />
              <text x={margin.left - 8} y={y(t) + 4} textAnchor="end" className="axis-text">{compact(t)}</text>
            </g>
          ))}
          {data.map((d, i) =>
            (i % labelEvery === 0 && data.length - 1 - i >= labelEvery * 0.75) || i === data.length - 1 ? (
              <text key={d.day} x={x(i)} y={height - 6} textAnchor={i === 0 ? 'start' : i === data.length - 1 ? 'end' : 'middle'} className="axis-text">
                {shortDate(d.day)}
              </text>
            ) : null,
          )}
          {active !== null && <line x1={x(active)} x2={x(active)} y1={margin.top} y2={margin.top + plotH} stroke="var(--border-strong)" />}
          {series.map((s) => (
            <path
              key={s.key}
              d={data.map((d, i) => `${i === 0 ? 'M' : 'L'}${x(i)},${y(Number(d[s.key]) || 0)}`).join(' ')}
              fill="none"
              stroke={s.color}
              strokeWidth={2}
              strokeLinejoin="round"
              strokeLinecap="round"
            />
          ))}
          {series.map((s) => {
            const i = active ?? data.length - 1;
            return <circle key={s.key} cx={x(i)} cy={y(Number(data[i]?.[s.key]) || 0)} r={4} fill={s.color} stroke="var(--surface)" strokeWidth={2} />;
          })}
          {ends.map(({ s, y: ly }) => (
            <text key={s.key} x={margin.left + plotW + 10} y={ly + 4} className="end-label">{s.name}</text>
          ))}
        </svg>
      )}
      {point && (
        <div className="tooltip" style={{ left: tooltipLeft }} role="status">
          <div className="tooltip-title">{shortDate(point.day)}</div>
          {series.map((s) => (
            <div key={s.key} className="tooltip-row">
              <span className="swatch" style={{ background: s.color }} />
              {s.name}
              <strong>{compact(Number(point[s.key]) || 0)}</strong>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

// 14-point trend in the de-emphasis ink, latest point in the accent.
export function Sparkline({ values, width = 96, height = 28 }: { values: number[]; width?: number; height?: number }) {
  if (values.length < 2) return null;
  const max = Math.max(1, ...values);
  const px = (i: number) => 4 + (i / (values.length - 1)) * (width - 8);
  const py = (v: number) => height - 4 - (v / max) * (height - 8);
  return (
    <svg width={width} height={height} aria-hidden="true" style={{ overflow: 'visible' }}>
      <path d={values.map((v, i) => `${i === 0 ? 'M' : 'L'}${px(i)},${py(v)}`).join(' ')} fill="none" stroke="var(--border-strong)" strokeWidth={1.5} strokeLinejoin="round" strokeLinecap="round" />
      <circle cx={px(values.length - 1)} cy={py(values[values.length - 1])} r={3.5} fill="var(--series-1)" stroke="var(--surface)" strokeWidth={2} />
    </svg>
  );
}

export interface Part {
  key: string;
  name: string;
  value: number;
  color: string;
}

// One whole split into parts: tall bar, 2px gaps, share printed inside when it fits.
export function SegmentedBar({ parts }: { parts: Part[] }) {
  const [ref, width] = useWidth<HTMLDivElement>();
  const total = parts.reduce((sum, p) => sum + p.value, 0);
  if (total === 0) return <p className="muted small">No conversations yet.</p>;
  const visible = parts.filter((p) => p.value > 0);
  return (
    <>
      <div ref={ref} className="segbar" role="img" aria-label={visible.map((p) => `${p.name}: ${p.value} (${Math.round((p.value / total) * 100)}%)`).join(', ')}>
        {visible.map((p) => {
          const share = p.value / total;
          const fits = width * share >= 40;
          return (
            <div key={p.key} className="segbar-part" style={{ flex: `${p.value} 1 0`, background: p.color }} title={`${p.name}: ${p.value} (${Math.round(share * 100)}%)`}>
              {fits ? `${Math.round(share * 100)}%` : ''}
            </div>
          );
        })}
      </div>
      <div className="legend">
        {parts.map((p) => (
          <span key={p.key} className="legend-item">
            <span className="swatch" style={{ background: p.color }} />
            {p.name} <strong style={{ color: 'var(--text)' }}>{p.value}</strong>
          </span>
        ))}
      </div>
    </>
  );
}
