/**
 * Number controls driven by pointer capture:
 *  - Slider:     classic track + thumb, value shown and editable in the label row (as text, or
 *                with `field` as a number box with steppers, the Generate params' look)
 *  - ScrubField: a field-sized bar; drag anywhere to scrub, click to type (Blender-style)
 * Both: arrows ±step, Shift ×10, PageUp/PageDown ×10, Home/End, double-click resets to default.
 */
import { cn } from "@client/lib/cn";
import { clamp, cleanNumberText, formatNumber, parseNumberInput, snap } from "@client/lib/number";
import {
  createContext,
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
  useContext,
  useRef,
  useState,
} from "react";
import { NumberField } from "./NumberField";

export interface NumberControlProps {
  value: number;
  onChange: (value: number) => void;
  min: number;
  max: number;
  step?: number;
  label?: ReactNode;
  /** The name screen readers use when there's no text label (a slider in a toolbar). */
  ariaLabel?: string;
  unit?: string;
  defaultValue?: number;
  disabled?: boolean;
  size?: "sm" | "md" | "lg";
  format?: (value: number) => string;
  className?: string;
}

function keyStep(
  e: KeyboardEvent,
  step: number,
  min: number,
  max: number,
): number | "min" | "max" | null {
  const big = e.shiftKey ? 10 : 1;
  switch (e.key) {
    case "ArrowRight":
    case "ArrowUp":
      return step * big;
    case "ArrowLeft":
    case "ArrowDown":
      return -step * big;
    case "PageUp":
      return step * 10;
    case "PageDown":
      return -step * 10;
    case "Home":
      return min === -Infinity ? null : "min";
    case "End":
      return max === Infinity ? null : "max";
    default:
      return null;
  }
}

/**
 * The box a value is typed into: only a number goes in (`cleanNumberText`), Enter or leaving
 * commits it, Esc cancels, and an empty box keeps the value it had.
 */
function TypedNumber({
  value,
  step,
  min,
  max,
  onCommit,
  onDone,
  className,
}: {
  value: number;
  step: number;
  min: number;
  max: number;
  onCommit: (v: number) => void;
  onDone: () => void;
  className?: string;
}) {
  const [text, setText] = useState(() => formatNumber(value, step));
  const cancelled = useRef(false);
  return (
    <input
      autoFocus
      inputMode="decimal"
      value={text}
      className={className}
      onChange={(e) => setText(cleanNumberText(e.target.value, min, step))}
      onFocus={(e) => e.currentTarget.select()}
      onBlur={() => {
        const parsed = cancelled.current ? null : parseNumberInput(text);
        if (parsed !== null) onCommit(snap(parsed, step, min, max));
        onDone();
      }}
      onKeyDown={(e) => {
        if (e.key === "Enter") e.currentTarget.blur();
        if (e.key === "Escape") {
          // A blur may follow as the box goes: it mustn't commit what was typed.
          cancelled.current = true;
          onDone();
        }
      }}
    />
  );
}

/** Inline editable value: shows text, click to type, Enter commits, Esc cancels. */
function ValueEdit({
  value,
  step,
  min,
  max,
  unit,
  format,
  onCommit,
  className,
}: {
  value: number;
  step: number;
  min: number;
  max: number;
  unit?: string;
  format?: (v: number) => string;
  onCommit: (v: number) => void;
  className?: string;
}) {
  const [editing, setEditing] = useState(false);
  const shown = format ? format(value) : formatNumber(value, step);
  if (editing) {
    return (
      <TypedNumber
        value={value}
        step={step}
        min={min}
        max={max}
        onCommit={onCommit}
        onDone={() => setEditing(false)}
        className={cn(
          "w-16 rounded-xs bg-field px-1 text-right font-mono text-xs text-fg outline outline-accent-ink tabular",
          className,
        )}
      />
    );
  }
  return (
    <button
      type="button"
      onClick={() => setEditing(true)}
      className={cn(
        "rounded-xs px-1 font-mono text-xs text-fg tabular hover:bg-field focus-ring",
        className,
      )}
      title="Click to type a value"
    >
      {shown}
      {unit ? <span className="ml-0.5 text-fg-3">{unit}</span> : null}
    </button>
  );
}

export interface SliderLook {
  size?: NumberControlProps["size"];
  /** The value as a number box with steppers instead of text. */
  field?: boolean;
}

/** Defaults for every Slider inside (the Generate params use large sliders with number boxes);
 * a Slider's own props still win. */
export const SliderLookContext = createContext<SliderLook>({});

/** The thumb's size in px per slider size (its travel is inset by half of it). */
const THUMB_PX = { sm: 12, md: 14, lg: 18 } as const;

export function Slider({
  value,
  onChange,
  min,
  max,
  step = 1,
  label,
  ariaLabel,
  unit,
  defaultValue,
  disabled,
  size: ownSize,
  field: ownField,
  format,
  marks,
  tone = "accent",
  className,
}: NumberControlProps & SliderLook & { marks?: number[]; tone?: "accent" | "generate" }) {
  const look = useContext(SliderLookContext);
  const size = ownSize ?? look.size ?? "md";
  const field = ownField ?? look.field ?? false;
  const trackRef = useRef<HTMLDivElement>(null);
  const [dragging, setDragging] = useState(false);
  const pct = max > min ? ((clamp(value, min, max) - min) / (max - min)) * 100 : 0;
  // The thumb's reach from its center (radius plus its 3 px ring): it travels that far in from
  // each end, so at 0 and at the max it stays inside the track. The fill, though, spans the whole
  // track (empty at 0, full at the max): its end is always within the thumb's reach, so it hides
  // under the knob, and at the max the ring shows fill on both sides instead of a grey stub.
  const inset = THUMB_PX[size] / 2 + 3;
  const at = (p: number) => `calc(${inset}px + (100% - ${inset * 2}px) * ${p / 100})`;

  const fromPointer = (clientX: number) => {
    const rect = trackRef.current?.getBoundingClientRect();
    if (!rect) return value;
    const t = clamp((clientX - rect.left - inset) / (rect.width - inset * 2), 0, 1);
    return snap(min + t * (max - min), step, min, max);
  };

  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if (disabled || e.button !== 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    setDragging(true);
    onChange(fromPointer(e.clientX));
    (e.currentTarget.querySelector("[role=slider]") as HTMLElement | null)?.focus();
  };

  const onKeyDown = (e: KeyboardEvent) => {
    const delta = keyStep(e, step, min, max);
    if (delta === null) return;
    e.preventDefault();
    if (delta === "min") onChange(min);
    else if (delta === "max") onChange(max);
    else onChange(snap(value + delta, step, min, max));
  };

  const fill = tone === "generate" ? "bg-generate-hi" : "bg-accent";

  return (
    <div
      className={cn(
        "flex min-w-0 flex-col gap-1",
        disabled && "pointer-events-none opacity-45",
        className,
      )}
    >
      {label !== undefined ? (
        <div className="flex items-center justify-between gap-2">
          <span className="truncate text-xs text-fg-2">{label}</span>
          {field ? (
            <NumberField
              value={value}
              onChange={onChange}
              min={min}
              max={max}
              step={step}
              unit={unit}
              size="sm"
              label={typeof label === "string" && label ? `${label} value` : "Value"}
              className="w-[5.25rem] shrink-0"
            />
          ) : (
            <ValueEdit
              value={value}
              step={step}
              min={min}
              max={max}
              unit={unit}
              format={format}
              onCommit={onChange}
            />
          )}
        </div>
      ) : null}
      <div
        ref={trackRef}
        className={cn(
          "relative flex touch-none items-center",
          size === "lg" ? "h-6" : "h-5",
          "cursor-pointer",
        )}
        onPointerDown={onPointerDown}
        onPointerMove={(e) => dragging && onChange(fromPointer(e.clientX))}
        onPointerUp={() => setDragging(false)}
        onPointerCancel={() => setDragging(false)}
        onDoubleClick={() => defaultValue !== undefined && onChange(defaultValue)}
      >
        {/* 4 px at every size; size changes the thumb and the hit area */}
        <div className="relative h-1 w-full overflow-hidden rounded-full bg-track">
          <div
            className={cn(
              "absolute inset-y-0 left-0 rounded-full",
              fill,
              !dragging && "transition-[width]",
            )}
            style={{ width: `${pct}%` }}
          />
        </div>
        {marks?.map((m) => (
          <span
            key={m}
            className="pointer-events-none absolute top-1/2 h-1 w-px -translate-y-1/2 bg-fg-4"
            style={{ left: at(((m - min) / (max - min)) * 100) }}
          />
        ))}
        <div
          role="slider"
          tabIndex={disabled ? -1 : 0}
          aria-valuemin={min}
          aria-valuemax={max}
          aria-valuenow={value}
          aria-valuetext={format ? format(value) : `${formatNumber(value, step)}${unit ?? ""}`}
          aria-label={ariaLabel ?? (typeof label === "string" ? label : undefined)}
          onKeyDown={onKeyDown}
          className={cn(
            // A white knob in a see-through ring (the old app's handle); focus tints the ring.
            "absolute top-1/2 -translate-x-1/2 -translate-y-1/2 rounded-full bg-white shadow-[var(--shadow-thumb)] ring-[3px] ring-fg/40 outline-none",
            "transition-transform focus-visible:ring-accent-ink/60",
            dragging ? "scale-115" : "hover:scale-110",
            !dragging && "transition-[left,transform]",
          )}
          style={{ left: at(pct), width: THUMB_PX[size], height: THUMB_PX[size] }}
        />
      </div>
    </div>
  );
}

export function ScrubField({
  value,
  onChange,
  min,
  max,
  step = 1,
  label,
  ariaLabel,
  unit,
  defaultValue,
  disabled,
  size = "md",
  format,
  className,
}: NumberControlProps) {
  const ref = useRef<HTMLDivElement>(null);
  const drag = useRef<{ x: number; start: number; moved: boolean } | null>(null);
  const [editing, setEditing] = useState(false);
  const pct = max > min ? ((clamp(value, min, max) - min) / (max - min)) * 100 : 0;
  const h = size === "sm" ? "h-7" : size === "lg" ? "h-10" : "h-8";

  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if (disabled || editing || e.button !== 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = { x: e.clientX, start: value, moved: false };
  };
  const onPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d) return;
    const dx = e.clientX - d.x;
    if (!d.moved && Math.abs(dx) < 3) return;
    d.moved = true;
    const width = ref.current?.getBoundingClientRect().width ?? 200;
    const range = Number.isFinite(max - min) ? max - min : step * 200;
    const precision = e.shiftKey ? 0.1 : 1;
    onChange(snap(d.start + (dx / width) * range * precision, step, min, max));
  };
  const onPointerUp = () => {
    const d = drag.current;
    drag.current = null;
    if (d && !d.moved) setEditing(true);
  };

  return (
    <div
      ref={ref}
      role="slider"
      tabIndex={disabled ? -1 : 0}
      aria-valuemin={min}
      aria-valuemax={max}
      aria-valuenow={value}
      aria-label={ariaLabel ?? (typeof label === "string" ? label : undefined)}
      onKeyDown={(e) => {
        if (editing) return;
        if (e.key === "Enter") {
          setEditing(true);
          return;
        }
        const delta = keyStep(e, step, min, max);
        if (delta === null) return;
        e.preventDefault();
        if (delta === "min") onChange(min);
        else if (delta === "max") onChange(max);
        else onChange(snap(value + delta, step, min, max));
      }}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onDoubleClick={() => defaultValue !== undefined && onChange(defaultValue)}
      className={cn(
        "group relative flex min-w-0 touch-none select-none items-center overflow-hidden rounded-md border border-line bg-field text-sm",
        "cursor-ew-resize transition-colors hover:border-line-strong focus-ring",
        disabled && "pointer-events-none opacity-45",
        h,
        className,
      )}
    >
      <div
        className="absolute inset-y-0 left-0 border-r-2 border-accent bg-accent/18 transition-[width] duration-75"
        style={{ width: `${pct}%` }}
      />
      {editing ? (
        <TypedNumber
          value={value}
          step={step}
          min={min}
          max={max}
          onCommit={onChange}
          onDone={() => setEditing(false)}
          className="relative z-10 h-full w-full bg-transparent px-2.5 text-right font-mono text-sm text-fg outline-none tabular"
        />
      ) : (
        <>
          <span className="relative z-10 truncate pl-2.5 text-fg-2">{label}</span>
          <span className="relative z-10 ml-auto pr-2.5 pl-2 font-mono text-fg tabular">
            {format ? format(value) : formatNumber(value, step)}
            {unit ? <span className="ml-0.5 text-fg-3">{unit}</span> : null}
          </span>
        </>
      )}
    </div>
  );
}
