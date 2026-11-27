/**
 * Library controls (Phase 2): the pieces the gallery, File Info, Models and the Wildcard
 * Manager share. EmptyState, DropZone, Veil (NSFW blur with click to reveal), ProgressBar,
 * CopyButton, PropertyList, StatStrip and TreeRow. All of them are shown in the Design Lab.
 */
import { Icon, type IconName } from "@client/icons/Icon";
import { cn } from "@client/lib/cn";
import { glide } from "@client/lib/motion";
import { motion } from "motion/react";
import {
  type DragEvent,
  type InputHTMLAttributes,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
  type Ref,
  useRef,
  useState,
} from "react";
import { IconButton } from "./Button";
import { Skeleton } from "./feedback";

/* ── EmptyState ──────────────────────────────────────────────────────────── */

/** Icon tile + what will appear here + the action that makes it appear. */
export function EmptyState({
  icon,
  title,
  text,
  action,
  tone = "neutral",
  className,
}: {
  icon: IconName;
  title: ReactNode;
  text?: ReactNode;
  action?: ReactNode;
  tone?: "neutral" | "warning";
  className?: string;
}) {
  return (
    <div className={cn("grid place-items-center p-8", className)}>
      <div className="flex max-w-md flex-col items-center gap-4 text-center">
        <span
          className={cn(
            "grid h-14 w-14 place-items-center rounded-xl border border-line bg-surface",
            tone === "warning" ? "text-warning" : "text-accent-ink",
          )}
        >
          <Icon name={icon} size={24} />
        </span>
        <div className="flex flex-col gap-1.5">
          <h2 className="text-lg font-semibold text-balance text-fg">{title}</h2>
          {text ? <p className="text-sm text-fg-3">{text}</p> : null}
        </div>
        {action ? <div className="flex flex-wrap justify-center gap-2">{action}</div> : null}
      </div>
    </div>
  );
}

/* ── DropZone ────────────────────────────────────────────────────────────── */

/**
 * Drop a file here or click to pick one (`multiple`: several, through `onFiles`). `iconOnly`
 * shows just the icon; the title becomes its label and tooltip.
 */
export function DropZone({
  onFile,
  onFiles,
  multiple,
  accept,
  title,
  hint,
  icon = "upload",
  busy,
  compact,
  iconOnly,
  className,
}: {
  onFile?: (file: File) => void;
  onFiles?: (files: File[]) => void;
  multiple?: boolean;
  accept?: string;
  title: ReactNode;
  hint?: ReactNode;
  icon?: IconName;
  busy?: boolean;
  compact?: boolean;
  iconOnly?: boolean;
  className?: string;
}) {
  const [over, setOver] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const hasFiles = (e: DragEvent) => Array.from(e.dataTransfer.types).includes("Files");
  const take = (list: FileList | null | undefined) => {
    const files = Array.from(list ?? []);
    if (!files.length) return;
    if (multiple && onFiles) onFiles(files);
    else if (files[0]) onFile?.(files[0]);
  };
  return (
    <button
      type="button"
      disabled={busy}
      aria-label={iconOnly && typeof title === "string" ? title : undefined}
      title={iconOnly && typeof title === "string" ? title : undefined}
      onClick={() => input.current?.click()}
      onDragOver={(e) => {
        if (!hasFiles(e)) return;
        e.preventDefault();
        setOver(true);
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver(false);
      }}
      onDrop={(e) => {
        if (!hasFiles(e)) return;
        e.preventDefault();
        setOver(false);
        take(e.dataTransfer.files);
      }}
      className={cn(
        "group flex w-full flex-col items-center justify-center gap-3 rounded-xl border-2 border-dashed text-center transition-colors focus-ring",
        iconOnly ? "p-6" : compact ? "p-4" : "p-10",
        over
          ? "border-accent-ink/70 bg-accent/8"
          : "border-line-strong bg-surface hover:border-fg-4 hover:bg-surface-2",
        busy && "opacity-60",
        className,
      )}
    >
      <input
        ref={input}
        type="file"
        accept={accept}
        multiple={multiple}
        hidden
        onChange={(e) => {
          take(e.target.files);
          e.target.value = "";
        }}
      />
      <span
        className={cn(
          "grid place-items-center rounded-lg transition-colors",
          compact ? "h-9 w-9" : "h-12 w-12",
          over ? "bg-accent/18 text-accent-ink" : "bg-field text-fg-2 group-hover:text-fg",
        )}
      >
        <Icon name={icon} size={compact ? 18 : 22} />
      </span>
      {iconOnly ? null : (
        <span className="flex flex-col gap-1">
          <span className="text-sm font-medium text-fg">{title}</span>
          {hint ? <span className="text-xs text-fg-3">{hint}</span> : null}
        </span>
      )}
    </button>
  );
}

/* ── Veil ────────────────────────────────────────────────────────────────── */

/**
 * Blurs sensitive content until clicked (the Civitai view's NSFW blur). While veiled, the first
 * click only reveals; it never reaches what's underneath.
 */
export function Veil({
  active,
  children,
  label = "NSFW",
  compact,
  onReveal,
  className,
}: {
  active: boolean;
  children: ReactNode;
  label?: string;
  compact?: boolean;
  /** Called when it's clicked open (a carousel remembers which images were revealed). */
  onReveal?: () => void;
  className?: string;
}) {
  const [revealed, setRevealed] = useState(false);
  // Turning it off and on again veils it again.
  const [activeWas, setActiveWas] = useState(active);
  if (activeWas !== active) {
    setActiveWas(active);
    setRevealed(false);
  }
  const veiled = active && !revealed;
  const reveal = (e: MouseEvent | KeyboardEvent) => {
    e.stopPropagation();
    e.preventDefault();
    setRevealed(true);
    onReveal?.();
  };
  return (
    <div className={cn("relative h-full w-full overflow-hidden", className)}>
      <div
        className={cn(
          "h-full w-full transition-[filter,scale] duration-200",
          veiled && "scale-110 blur-xl saturate-50",
        )}
        aria-hidden={veiled || undefined}
      >
        {children}
      </div>
      {veiled ? (
        <button
          type="button"
          onClick={reveal}
          onKeyDown={(e) => {
            if (e.key === "Enter" || e.key === " ") reveal(e);
          }}
          className="absolute inset-0 z-10 flex flex-col items-center justify-center gap-1.5 bg-black/25 text-white focus-ring"
          aria-label={`${label}: click to reveal`}
        >
          <span className="inline-flex items-center gap-1 rounded-xs bg-black/55 px-1.5 py-0.5 text-2xs font-semibold tracking-wide uppercase">
            <Icon name="eye-off" size={12} />
            {label}
          </span>
          {compact ? null : <span className="text-2xs text-white/75">Click to reveal</span>}
        </button>
      ) : null}
    </div>
  );
}

/* ── FloatingBar ─────────────────────────────────────────────────────────── */

/**
 * The bar floating at the bottom of the window while things are picked, so the list never moves
 * under the pointer between clicks: a count, then its buttons. `inline` keeps it in place (the Lab).
 */
export function FloatingBar({
  children,
  inline = false,
}: {
  children: ReactNode;
  inline?: boolean;
}) {
  return (
    <div
      className={cn(
        "flex max-w-[calc(100vw-2rem)] items-center gap-2 rounded-lg border border-line-strong bg-surface-3 py-1.5 pr-1.5 pl-4 shadow-pop",
        !inline && "fixed bottom-5 left-1/2 z-[60] -translate-x-1/2 max-lg:bottom-20",
      )}
    >
      {children}
    </div>
  );
}

/* ── ProgressBar ─────────────────────────────────────────────────────────── */

/** Determinate (0–1) or indeterminate (null) progress. */
export function ProgressBar({
  value,
  label,
  tone = "accent",
  size = "md",
  className,
}: {
  value: number | null;
  label: string;
  tone?: "accent" | "success" | "danger";
  size?: "sm" | "md";
  className?: string;
}) {
  const fill = tone === "success" ? "bg-green" : tone === "danger" ? "bg-red" : "bg-accent";
  return (
    <div
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={value === null ? undefined : Math.round(value * 100)}
      className={cn(
        "relative w-full overflow-hidden rounded-full bg-sunken",
        size === "sm" ? "h-1" : "h-1.5",
        className,
      )}
    >
      {/* Keyed: switching between the two must not reuse the element, or the fill keeps the
          sliding one's left offset. */}
      {value === null ? (
        <motion.div
          key="sliding"
          className={cn("absolute inset-y-0 w-1/3 rounded-full", fill)}
          initial={{ left: "-35%" }}
          animate={{ left: "100%" }}
          transition={{ duration: 1.2, repeat: Number.POSITIVE_INFINITY, ease: "easeInOut" }}
        />
      ) : (
        <motion.div
          key="filling"
          className={cn("absolute inset-y-0 left-0 rounded-full", fill)}
          initial={false}
          animate={{ width: `${Math.max(0, Math.min(1, value)) * 100}%` }}
          transition={glide}
        />
      )}
    </div>
  );
}

/* ── CopyButton ──────────────────────────────────────────────────────────── */

export function CopyButton({
  text,
  label = "Copy",
  size = "xs",
  className,
}: {
  text: string;
  label?: string;
  size?: "xs" | "sm";
  className?: string;
}) {
  const [done, setDone] = useState(false);
  return (
    <IconButton
      icon={done ? "check" : "copy"}
      label={done ? "Copied" : label}
      size={size}
      className={cn(done && "text-success hover:text-success", className)}
      onClick={(e) => {
        e.stopPropagation();
        void navigator.clipboard?.writeText(text).then(() => {
          setDone(true);
          setTimeout(() => setDone(false), 1200);
        });
      }}
    />
  );
}

/* ── PropertyList ────────────────────────────────────────────────────────── */

export interface Property {
  label: string;
  value: ReactNode;
  /** Text to copy (shows a copy button on hover). */
  copy?: string;
  mono?: boolean;
}

/** Label/value rows for metadata. Empty values are skipped. */
export function PropertyList({
  items,
  labelWidth = 104,
  className,
}: {
  items: Property[];
  labelWidth?: number;
  className?: string;
}) {
  const shown = items.filter((p) => p.value !== null && p.value !== undefined && p.value !== "");
  return (
    <dl
      // Narrow screens: the label column shares the width instead of keeping its fixed size.
      className={cn(
        "grid gap-x-3 gap-y-1.5 text-sm max-lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]!",
        className,
      )}
      style={{ gridTemplateColumns: `${labelWidth}px minmax(0,1fr)` }}
    >
      {shown.map((p) => (
        <div key={p.label} className="group contents">
          <dt className="pt-px text-fg-3">{p.label}</dt>
          <dd className="flex min-w-0 items-start gap-1">
            <span
              className={cn("min-w-0 break-words text-fg", p.mono && "font-mono text-xs leading-5")}
            >
              {p.value}
            </span>
            {p.copy ? (
              <CopyButton
                text={p.copy}
                label={`Copy ${p.label.toLowerCase()}`}
                className="-my-0.5 opacity-0 group-hover:opacity-100 pointer-coarse:opacity-100 focus-visible:opacity-100"
              />
            ) : null}
          </dd>
        </div>
      ))}
    </dl>
  );
}

/* ── StatStrip ───────────────────────────────────────────────────────────── */

export interface Stat {
  icon: IconName;
  label: string;
  value: ReactNode;
  sub?: ReactNode;
}

/**
 * Headline numbers as one strip of cells, four across (two on narrow screens), for the top of a
 * dashboard. Put it in a Panel. `loading` draws skeletons in place of the values.
 */
export function StatStrip({
  stats,
  loading = false,
  className,
}: {
  stats: Stat[];
  loading?: boolean;
  className?: string;
}) {
  return (
    <div className={cn("grid grid-cols-4 max-lg:grid-cols-2", className)}>
      {stats.map((t) => (
        <div
          key={t.label}
          className="flex min-w-0 flex-col gap-1.5 border-line px-4 py-3.5 not-first:border-l max-lg:border-l-0"
        >
          <span className="flex items-center gap-1.5 text-xs text-fg-3">
            <Icon name={t.icon} size={13} />
            {t.label}
          </span>
          {loading ? (
            <Skeleton className="h-7 w-16" />
          ) : (
            <span className="truncate text-xl font-semibold tracking-tight text-fg tabular">
              {t.value}
            </span>
          )}
          {t.sub ? <span className="truncate text-xs text-fg-3">{t.sub}</span> : null}
        </div>
      ))}
    </div>
  );
}

/* ── TreeRow ─────────────────────────────────────────────────────────────── */

/**
 * One row of a file tree: indent, disclosure chevron, icon, label, trailing actions. `size="lg"`
 * is the roomier row of the Generate pickers' folder sidebar (36 px, bigger icons).
 */
export function TreeRow({
  depth,
  label,
  icon,
  open,
  selected,
  dirty,
  meta,
  actions,
  onClick,
  onToggle,
  onContextMenu,
  size = "md",
  className,
}: {
  depth: number;
  size?: "md" | "lg";
  onContextMenu?: (e: MouseEvent<HTMLElement>) => void;
  label: ReactNode;
  icon: IconName;
  /** Folders pass open/closed; files leave it undefined. */
  open?: boolean;
  selected?: boolean;
  /** Unsaved changes marker. */
  dirty?: boolean;
  meta?: ReactNode;
  actions?: ReactNode;
  onClick: () => void;
  onToggle?: () => void;
  className?: string;
}) {
  const folder = open !== undefined;
  const lg = size === "lg";
  return (
    <div
      className={cn(
        "group relative flex items-center pr-1 text-sm transition-colors",
        lg ? "h-9 rounded-md" : "h-7 rounded-sm",
        selected ? "bg-accent/15 text-fg" : "text-fg-2 hover:bg-field hover:text-fg",
        className,
      )}
      style={{ paddingLeft: (lg ? 8 : 4) + depth * (lg ? 16 : 14) }}
      onContextMenu={onContextMenu}
    >
      <button
        type="button"
        onClick={folder ? (onToggle ?? onClick) : onClick}
        aria-expanded={folder ? open : undefined}
        aria-current={selected || undefined}
        className={cn(
          "flex min-w-0 flex-1 items-center self-stretch rounded-sm text-left focus-ring",
          lg ? "gap-2" : "gap-1.5",
        )}
      >
        <span className={cn("grid shrink-0 place-items-center text-fg-4", lg ? "w-4" : "w-3.5")}>
          {folder ? (
            <Icon
              name="chevron-right"
              size={lg ? 14 : 12}
              className={cn("transition-transform", open && "rotate-90")}
            />
          ) : null}
        </span>
        <Icon
          name={icon}
          size={lg ? 17 : 14}
          className={cn("shrink-0", selected ? "text-accent-ink" : "text-fg-3")}
        />
        <span className="truncate">{label}</span>
        {dirty ? (
          <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-accent-ink" title="Unsaved changes">
            <span className="sr-only">Unsaved changes</span>
          </span>
        ) : null}
        {meta ? (
          <span
            className={cn("ml-auto shrink-0 pl-2 font-mono text-fg-4", lg ? "text-xs" : "text-2xs")}
          >
            {meta}
          </span>
        ) : null}
      </button>
      {actions ? (
        <span className="flex shrink-0 opacity-0 transition-opacity group-hover:opacity-100 pointer-coarse:opacity-100 group-focus-within:opacity-100">
          {actions}
        </span>
      ) : null}
    </div>
  );
}

/* ── InlineInput ─────────────────────────────────────────────────────────── */

/**
 * A borderless text input for dense lists (wildcard lines): it reads like text and shows a field
 * only on hover and focus. `muted` dims it (comments). `size="lg"` is a title that's edited in
 * place (the profile name on Overview): heading type, as wide as its text.
 */
export function InlineInput({
  muted,
  mono = true,
  size = "md",
  variant = "inline",
  className,
  ref,
  ...rest
}: Omit<InputHTMLAttributes<HTMLInputElement>, "size"> & {
  muted?: boolean;
  mono?: boolean;
  size?: "md" | "lg";
  /** `inline`: text until hovered or focused. `bar`: a full-width raised bar (a unit's name). */
  variant?: "inline" | "bar";
  ref?: Ref<HTMLInputElement>;
}) {
  return (
    <input
      ref={ref}
      spellCheck={false}
      className={cn(
        "min-w-0 border outline-none transition-colors focus:border-accent-ink/60 disabled:opacity-45",
        variant === "bar"
          ? "h-9 w-full rounded-lg border-line bg-surface-2 px-3 hover:border-line-strong"
          : "rounded-sm border-transparent bg-transparent px-2 hover:border-line focus:bg-field",
        variant === "bar"
          ? mono
            ? "font-mono text-[12.5px]"
            : "text-sm"
          : size === "lg"
            ? "h-8 max-w-full text-lg font-semibold [field-sizing:content]"
            : cn("h-7", mono ? "font-mono text-[12.5px]" : "text-sm"),
        muted ? "text-fg-4 italic" : "text-fg",
        className,
      )}
      {...rest}
    />
  );
}
