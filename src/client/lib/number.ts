/** Number helpers shared by Slider, ScrubField and NumberField. */

/** 1536 → "1.5 KB", 2.1e9 → "1.96 GB". */
export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 ** 2) return `${(n / 1024).toFixed(0)} KB`;
  if (n < 1024 ** 3) return `${(n / 1024 ** 2).toFixed(1)} MB`;
  return `${(n / 1024 ** 3).toFixed(2)} GB`;
}

export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

export function decimalsOf(step: number): number {
  if (!Number.isFinite(step) || step >= 1) return 0;
  const text = step.toString();
  if (text.includes("e-")) return Number(text.split("e-")[1]);
  return text.split(".")[1]?.length ?? 0;
}

/** Snap to the step grid anchored at `min`, then clamp. Avoids 0.30000000000000004. */
export function snap(value: number, step: number, min: number, max: number): number {
  // ComfyUI's primitives say ±2^63: counting steps from there loses the value to rounding.
  const from = Math.abs(min / step) < 2 ** 40 ? min : 0;
  const snapped = step > 0 ? Math.round((value - from) / step) * step + from : value;
  return Number(clamp(snapped, min, max).toFixed(decimalsOf(step)));
}

export function formatNumber(value: number, step: number): string {
  return value.toFixed(decimalsOf(step));
}

/**
 * A rate written out in full ("0.0001", "0.00015", "1"), up to six significant digits, so
 * floating noise never shows.
 */
export function formatPlain(value: number): string {
  return Number(value.toPrecision(6)).toLocaleString("en-US", {
    useGrouping: false,
    maximumFractionDigits: 20,
  });
}

/**
 * The same rate in e-notation, as people write it ("1e-4", "1.5e-4"); null for 0 and from 1 up,
 * where it says nothing more. Up to four significant digits.
 */
export function formatExp(value: number): string | null {
  const v = Number(value.toPrecision(4));
  return v === 0 || Math.abs(v) >= 1 ? null : v.toExponential();
}

/**
 * One step of an e-notation value: its leading digit up or down at its own power (2e-4 → 3e-4,
 * 1e-4 → 9e-5), or ×10 / ÷10 with `big`; clamped.
 */
export function bumpExp(value: number, dir: 1 | -1, min: number, max: number, big = false): number {
  if (big) return clamp(Number((value * (dir > 0 ? 10 : 0.1)).toPrecision(4)), min, max);
  if (value <= 0) return clamp(dir > 0 ? Math.max(min, 1e-6) : 0, min, max);
  let power = Math.floor(Math.log10(value) + 1e-9);
  // A value between whole digits goes to the next one either way (1.5e-4 → 2e-4 or 1e-4).
  const m = value / 10 ** power;
  let digit = dir > 0 ? Math.floor(m + 1e-9) + 1 : Math.ceil(m - 1e-9) - 1;
  if (digit >= 10) {
    digit = 1;
    power += 1;
  } else if (digit < 1) {
    digit = 9;
    power -= 1;
  }
  return clamp(Number((digit * 10 ** power).toPrecision(4)), min, max);
}

/**
 * What a number box keeps of what's typed or pasted: digits, one dot (a comma becomes one) when
 * the step has decimals, and a minus at the start when the box goes below zero. Letters, spaces
 * and anything else are dropped.
 */
export function cleanNumberText(text: string, min: number, step: number, exp = false): string {
  const decimals = exp || decimalsOf(step) > 0;
  let out = "";
  for (const ch of text.replace(/,/g, ".").replace(/E/g, "e")) {
    const mantissa = !out.includes("e");
    if (ch >= "0" && ch <= "9") out += ch;
    else if (ch === "." && decimals && mantissa && !out.includes(".")) out += ch;
    else if (ch === "-" && min < 0 && out === "") out += ch;
    // e-notation: one "e" after a digit, then a sign right after it.
    else if (ch === "e" && exp && mantissa && /\d\.?$/.test(out)) out += ch;
    else if ((ch === "-" || ch === "+") && exp && out.endsWith("e")) out += ch;
  }
  return out;
}

/** A typed number ("1,5" too), or null: an empty box (or "-", ".") keeps the value it had. */
export function parseNumberInput(text: string): number | null {
  const src = text.trim().replace(",", ".");
  if (!/^-?(\d+\.?\d*|\.\d+)(e[-+]?\d+)?$/i.test(src)) return null;
  const value = Number(src);
  return Number.isFinite(value) ? value : null;
}

/** Time left for a download at its current speed ("3 min left"), or null. */
export function formatEta(remaining: number, speed: number): string | null {
  if (speed <= 0 || remaining <= 0) return null;
  const s = Math.round(remaining / speed);
  if (s < 60) return `${s} s left`;
  if (s < 3600) return `${Math.round(s / 60)} min left`;
  return `${Math.floor(s / 3600)} h ${Math.round((s % 3600) / 60)} min left`;
}
