/**
 * A line chart for learning curves (ADR-0023 §6), hand-built SVG. One metric per chart: two
 * measures never share a y-axis. The raw values are drawn faint and the smoothed line
 * (TensorBoard's moving average, `smoothing` 0–0.99) on top; the y-axis is linear or log.
 * Gridlines are 1 px and recessive; a crosshair snaps to the nearest step and one readout
 * gives the value there. With focus, the arrow keys move the crosshair (Shift: 10 points,
 * Home / End), and screen readers hear it as a slider whose value is the point's. The line
 * wears the accent; every text wears a text token.
 */
import { cn } from "@client/lib/cn";
import { useElementWidth } from "@client/lib/hooks";
import { type KeyboardEvent, type PointerEvent, useMemo, useRef, useState } from "react";
import { formatStep, formatValue, logTicks, nearestIndex, niceTicks, smooth } from "./chartMath";

const M = { top: 10, right: 16, bottom: 26, left: 54 };

export function LineChart({
  points,
  title,
  smoothing = 0,
  log = false,
  height = 200,
  className,
}: {
  /** [x, y] in x order. */
  points: Array<[number, number]>;
  title: string;
  smoothing?: number;
  /** A log y-axis (values ≤ 0 are left out). */
  log?: boolean;
  height?: number;
  className?: string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const width = useElementWidth(ref);
  const [hover, setHover] = useState<number | null>(null);

  const { xs, raw, smoothed } = useMemo(() => {
    const shown = log ? points.filter((p) => p[1] > 0) : points;
    const raw = shown.map((p) => p[1]);
    return { xs: shown.map((p) => p[0]), raw, smoothed: smooth(raw, smoothing) };
  }, [points, smoothing, log]);
  const n = xs.length;
  const at = hover !== null && hover < n ? hover : null;

  const w = Math.max(0, width - M.left - M.right);
  const h = height - M.top - M.bottom;
  const x0 = xs[0] ?? 0;
  const x1 = xs[n - 1] ?? 1;
  const tf = log ? Math.log10 : (v: number) => v;
  const lo = n ? Math.min(...raw) : 0;
  const hi = n ? Math.max(...raw) : 1;
  let d0 = tf(lo);
  let d1 = tf(hi);
  if (d1 === d0) {
    const by = log ? 0.5 : Math.abs(d0) * 0.1 || 1;
    d0 -= by;
    d1 += by;
  }
  const pad = (d1 - d0) * 0.06;
  // A linear curve of values that are never negative (a loss) doesn't dip below 0.
  d0 = !log && lo >= 0 ? Math.max(0, d0 - pad) : d0 - pad;
  d1 += pad;
  const sx = (x: number) => M.left + (x1 > x0 ? ((x - x0) / (x1 - x0)) * w : w / 2);
  const sy = (v: number) => M.top + h - ((tf(v) - d0) / (d1 - d0)) * h;
  const yTicks = (
    log ? logTicks(10 ** d0, 10 ** d1) : niceTicks(d0, d1, Math.max(2, Math.round(h / 45)))
  ).filter((t) => tf(t) >= d0 && tf(t) <= d1);
  const xTicks = niceTicks(x0, x1, Math.max(2, Math.round(w / 110))).filter(
    (t) => Number.isInteger(t) && t >= x0 && t <= x1,
  );
  const path = (ys: number[]) =>
    ys.map((y, i) => `${i ? "L" : "M"}${sx(xs[i] as number)},${sy(y)}`).join("");

  const onMove = (e: PointerEvent<HTMLDivElement>) => {
    if (!n || !w) return;
    const px = e.clientX - e.currentTarget.getBoundingClientRect().left;
    setHover(nearestIndex(xs, x0 + ((px - M.left) / w) * (x1 - x0)));
  };
  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (!n) return;
    const by = e.shiftKey ? 10 : 1;
    const from = at ?? n - 1;
    const next =
      e.key === "ArrowLeft"
        ? from - by
        : e.key === "ArrowRight"
          ? from + by
          : e.key === "Home"
            ? 0
            : e.key === "End"
              ? n - 1
              : null;
    if (next === null) return;
    e.preventDefault();
    setHover(Math.min(n - 1, Math.max(0, next)));
  };

  const last = n - 1;
  const readout = at ?? last;
  const value = (i: number) =>
    `${formatValue(smoothed[i] as number)} at step ${formatStep(xs[i] as number)}`;
  const tipLeft = at !== null ? sx(xs[at] as number) : 0;

  return (
    <figure className={cn("flex flex-col gap-2", className)}>
      <figcaption className="flex items-baseline justify-between gap-3">
        <span className="text-sm font-medium text-fg">{title}</span>
        {n ? <span className="font-mono text-xs text-fg-3 tabular">{value(last)}</span> : null}
      </figcaption>
      <div ref={ref} className="relative" style={{ height }}>
        {n === 0 ? (
          <div className="grid h-full place-items-center rounded-md bg-sunken text-xs text-fg-3">
            No values yet
          </div>
        ) : width > 0 ? (
          <>
            {/* The arrow keys move along the points: to a screen reader it's a slider. */}
            <div
              role="slider"
              aria-label={`${title}, step ${formatStep(x0)} to ${formatStep(x1)}`}
              aria-valuemin={0}
              aria-valuemax={last}
              aria-valuenow={readout}
              aria-valuetext={value(readout)}
              tabIndex={0}
              onPointerMove={onMove}
              onPointerLeave={() => setHover(null)}
              onKeyDown={onKey}
              onBlur={() => setHover(null)}
              className="focus-ring rounded-md"
            >
              <svg width={width} height={height} aria-hidden="true" className="block">
                {yTicks.map((t) => (
                  <g key={`y${t}`}>
                    <line
                      x1={M.left}
                      x2={M.left + w}
                      y1={sy(t)}
                      y2={sy(t)}
                      className="stroke-line"
                      strokeWidth={1}
                      shapeRendering="crispEdges"
                    />
                    <text
                      x={M.left - 8}
                      y={sy(t)}
                      textAnchor="end"
                      dominantBaseline="middle"
                      className="fill-fg-3 text-2xs tabular"
                    >
                      {formatValue(t)}
                    </text>
                  </g>
                ))}
                {xTicks.map((t) => (
                  <text
                    key={`x${t}`}
                    x={sx(t)}
                    y={M.top + h + 17}
                    textAnchor="middle"
                    className="fill-fg-3 text-2xs tabular"
                  >
                    {formatStep(t)}
                  </text>
                ))}
                {smoothing > 0 ? (
                  <path
                    d={path(raw)}
                    fill="none"
                    className="stroke-accent"
                    strokeOpacity={0.25}
                    strokeWidth={1.5}
                    strokeLinejoin="round"
                  />
                ) : null}
                <path
                  d={path(smoothed)}
                  fill="none"
                  className="stroke-accent"
                  strokeWidth={2}
                  strokeLinejoin="round"
                  strokeLinecap="round"
                />
                {at !== null ? (
                  <>
                    <line
                      x1={tipLeft}
                      x2={tipLeft}
                      y1={M.top}
                      y2={M.top + h}
                      className="stroke-fg-4"
                      strokeWidth={1}
                      shapeRendering="crispEdges"
                    />
                    <circle
                      cx={tipLeft}
                      cy={sy(smoothed[at] as number)}
                      r={4}
                      className="fill-accent stroke-surface"
                      strokeWidth={2}
                    />
                  </>
                ) : null}
              </svg>
            </div>
            {at !== null ? (
              <div
                className="pointer-events-none absolute top-2 z-10 flex flex-col rounded-md bg-surface-3 px-2.5 py-1.5 text-xs shadow-pop"
                style={
                  tipLeft > width / 2 ? { right: width - tipLeft + 10 } : { left: tipLeft + 10 }
                }
              >
                <span className="font-semibold text-fg tabular">
                  {formatValue(smoothed[at] as number)}
                </span>
                {smoothing > 0 ? (
                  <span className="text-fg-3 tabular">raw {formatValue(raw[at] as number)}</span>
                ) : null}
                <span className="text-fg-3 tabular">step {formatStep(xs[at] as number)}</span>
              </div>
            ) : null}
          </>
        ) : null}
      </div>
    </figure>
  );
}
