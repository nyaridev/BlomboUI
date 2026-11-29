/**
 * NumberField: a typed number input with steppers. Click to type or select text like any text
 * box (no drag to scrub: that's ScrubField); wheel changes the value while focused; arrows step
 * (Shift ×10). Tabbing in selects the whole number. It takes only a number (`cleanNumberText`);
 * left empty, it goes back to the value it had. `exp` is for rates: written out in full
 * (`formatPlain`) with the e-notation on its left ("1e-4", `formatExp`); it takes typed
 * e-notation too, steps the leading digit (`bumpExp`) and doesn't snap to `step`.
 */
import { Icon } from "@client/icons/Icon";
import { cn } from "@client/lib/cn";
import {
  bumpExp,
  clamp,
  cleanNumberText,
  formatExp,
  formatNumber,
  formatPlain,
  parseNumberInput,
  snap,
} from "@client/lib/number";
import { useEffect, useRef, useState } from "react";
import type { NumberControlProps } from "./Slider";

export function NumberField({
  value,
  onChange,
  min,
  max,
  step = 1,
  unit,
  disabled,
  size = "md",
  className,
  label,
  exp = false,
}: NumberControlProps & { exp?: boolean }) {
  const inputRef = useRef<HTMLInputElement>(null);
  const show = (v: number) => (exp ? formatPlain(v) : formatNumber(v, step));
  const stepped = (v: number, dir: 1 | -1, big: boolean) =>
    exp ? bumpExp(v, dir, min, max, big) : snap(v + dir * step * (big ? 10 : 1), step, min, max);
  const [text, setText] = useState(show(value));
  const [focused, setFocused] = useState(false);
  // A click puts the caret where you click; only keyboard focus selects the whole number.
  const pointer = useRef(false);
  const cancelled = useRef(false);

  useEffect(() => {
    if (!focused) setText(exp ? formatPlain(value) : formatNumber(value, step));
  }, [value, step, focused, exp]);

  // Wheel needs a non-passive listener to preventDefault page scroll.
  useEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      if (document.activeElement !== el) return;
      e.preventDefault();
      const dir = e.deltaY < 0 ? 1 : -1;
      onChange(
        exp
          ? bumpExp(value, dir, min, max, e.shiftKey)
          : snap(value + dir * step * (e.shiftKey ? 10 : 1), step, min, max),
      );
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [value, step, min, max, onChange, exp]);

  const commit = () => {
    const parsed = parseNumberInput(text);
    if (parsed !== null)
      onChange(exp ? clamp(Number(parsed.toPrecision(6)), min, max) : snap(parsed, step, min, max));
    else setText(show(value));
  };

  const bump = (dir: 1 | -1, big = false) => onChange(stepped(value, dir, big));

  const h = size === "sm" ? "h-7" : size === "lg" ? "h-10" : "h-8";

  const box = (
    <div
      className={cn(
        "group flex min-w-0 items-stretch overflow-hidden rounded-md border bg-field transition-colors",
        focused
          ? "border-accent-ink/70 ring-2 ring-accent/25"
          : "border-line hover:border-line-strong",
        disabled && "pointer-events-none opacity-45",
        h,
        className,
      )}
    >
      <input
        ref={inputRef}
        inputMode="decimal"
        size={1}
        aria-label={typeof label === "string" ? label : undefined}
        value={text}
        disabled={disabled}
        onChange={(e) => setText(cleanNumberText(e.target.value, min, step, exp))}
        onPointerDown={() => {
          pointer.current = true;
        }}
        onFocus={(e) => {
          setFocused(true);
          if (!pointer.current) e.currentTarget.select();
          pointer.current = false;
        }}
        onBlur={() => {
          setFocused(false);
          if (cancelled.current) setText(show(value));
          else commit();
          cancelled.current = false;
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter") e.currentTarget.blur();
          if (e.key === "Escape") {
            // The blur that follows still sees the typed text: it mustn't commit it.
            cancelled.current = true;
            e.currentTarget.blur();
          }
          if (e.key === "ArrowUp" || e.key === "ArrowDown") {
            e.preventDefault();
            bump(e.key === "ArrowUp" ? 1 : -1, e.shiftKey);
          }
        }}
        className="min-w-0 flex-1 bg-transparent pl-2.5 font-mono text-sm text-fg outline-none tabular"
      />
      {unit ? <span className="flex items-center pr-1.5 text-xs text-fg-3">{unit}</span> : null}
      <div className="flex w-5 flex-col border-l border-line">
        <button
          type="button"
          tabIndex={-1}
          aria-label="Increase"
          onClick={(e) => bump(1, e.shiftKey)}
          className="grid flex-1 place-items-center text-fg-3 hover:bg-field-hover hover:text-fg"
        >
          <Icon name="chevron-up" size={11} strokeWidth={2.25} />
        </button>
        <button
          type="button"
          tabIndex={-1}
          aria-label="Decrease"
          onClick={(e) => bump(-1, e.shiftKey)}
          className="grid flex-1 place-items-center border-t border-line text-fg-3 hover:bg-field-hover hover:text-fg"
        >
          <Icon name="chevron-down" size={11} strokeWidth={2.25} />
        </button>
      </div>
    </div>
  );
  const notation = exp ? formatExp(value) : null;
  if (!exp) return box;
  // The notation on the left, as wide as the longest ("1.5e-4"), so the box never moves.
  return (
    <span className="flex items-center gap-1.5">
      <span className="w-12 text-right font-mono text-xs text-fg-3 tabular" aria-hidden>
        {notation}
      </span>
      {box}
    </span>
  );
}
