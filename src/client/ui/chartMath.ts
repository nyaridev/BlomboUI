/** Pure helpers for `LineChart`: smoothing, axis ticks, value labels and the nearest point. */

/**
 * TensorBoard's (and kohya's) smoothing: an exponential moving average, debiased so the curve
 * doesn't start at 0. `weight` 0 is the raw curve; 0.99 is very smooth.
 */
export function smooth(values: number[], weight: number): number[] {
  if (weight <= 0) return values;
  let last = 0;
  return values.map((v, i) => {
    last = last * weight + (1 - weight) * v;
    return last / (1 - weight ** (i + 1));
  });
}

const clean = (n: number) => Number(n.toPrecision(12));

/** About `count` round ticks (1, 2 or 5 × 10ⁿ apart, whichever comes closest) from min to max. */
export function niceTicks(min: number, max: number, count = 5): number[] {
  if (!(max > min)) return [clean(min)];
  const want = Math.max(1, count);
  const mag = 10 ** Math.floor(Math.log10((max - min) / want));
  const steps = [1, 2, 5, 10].map((m) => m * mag);
  const off = (s: number) => Math.abs((max - min) / s - want);
  const step = steps.reduce((best, s) => (off(s) < off(best) ? s : best));
  const out: number[] = [];
  for (let t = Math.ceil(min / step) * step; t <= max + step * 1e-9; t += step) out.push(clean(t));
  return out;
}

/** Ticks for a log axis (min > 0): powers of ten, or 1, 2 and 5 × 10ⁿ on a narrow range. */
export function logTicks(min: number, max: number): number[] {
  const decades: number[] = [];
  for (let e = Math.ceil(Math.log10(min)); e <= Math.floor(Math.log10(max)); e++)
    decades.push(clean(10 ** e));
  if (decades.length >= 2) return decades;
  const out: number[] = [];
  for (let e = Math.floor(Math.log10(min)); e <= Math.ceil(Math.log10(max)); e++)
    for (const m of [1, 2, 5]) {
      const v = clean(m * 10 ** e);
      if (v >= min && v <= max) out.push(v);
    }
  return out.length >= 2 ? out : [clean(min), clean(max)];
}

/** A value on an axis or in a tooltip: 3 significant digits; tiny or huge ones as 1.2e-4. */
export function formatValue(v: number): string {
  if (v === 0) return "0";
  const a = Math.abs(v);
  if (a < 0.001 || a >= 1e6) return v.toExponential(1).replace("e+", "e");
  return String(Number(v.toPrecision(3)));
}

const COMPACT = new Intl.NumberFormat("en", { notation: "compact" });
const FULL = new Intl.NumberFormat("en");

/** A step: in full under 10,000, compact above (12K). */
export function formatStep(n: number): string {
  return n < 10_000 ? FULL.format(n) : COMPACT.format(n);
}

/** Index of the item in `xs` (ascending) closest to `x`; -1 for an empty list. */
export function nearestIndex(xs: number[], x: number): number {
  if (!xs.length) return -1;
  let lo = 0;
  let hi = xs.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if ((xs[mid] as number) <= x) lo = mid;
    else hi = mid;
  }
  return Math.abs((xs[hi] as number) - x) < Math.abs((xs[lo] as number) - x) ? hi : lo;
}
