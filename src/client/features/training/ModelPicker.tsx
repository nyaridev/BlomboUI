/**
 * The training form's model fields and their card picker (ADR-0023 §5): the profile's models of
 * one kind (checkpoints, diffusion models, text encoders, VAEs) from the local scan, so it works
 * while ComfyUI is off. The preset's recommended file comes first, marked, then models whose
 * Civitai base model is one the preset trains, then the rest, so a renamed or unknown file can
 * still be picked. Virtualized like Models → Local: checkpoint folders can hold hundreds.
 */
import { Icon } from "@client/icons/Icon";
import { cn } from "@client/lib/cn";
import { useElementWidth } from "@client/lib/hooks";
import { formatBytes } from "@client/lib/number";
import { useLocalModels } from "@client/lib/queries";
import { type CardMark, Dialog, Field, IconButton, ModelCard, TextField } from "@client/ui";
import { listedBaseModel } from "@shared/basemodels";
import type { ModelKind } from "@shared/constants";
import type { LocalModel } from "@shared/models";
import type { LocalFilePick } from "@shared/training";
import { useVirtualizer } from "@tanstack/react-virtual";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { useModelPicture } from "../scopes/pick";

const MIN_CARD = 150;
const GAP = 12;
const RECOMMENDED: CardMark = { label: "Recommended", icon: "star", tone: "accent" };

/** What a field offers: its kind, the preset's file for it, and the base models it trains. */
export interface PickSpec {
  kind: ModelKind;
  /** The preset's recommended file name (Get base model's). */
  recommended?: string | null;
  /** Civitai base model names the preset trains (checkpoints). */
  fits?: string[];
}

const sameFile = (m: LocalModel, name: string | null | undefined) =>
  !!name && m.file.toLowerCase() === name.toLowerCase();

/** A field that shows the picked file and opens the card picker. */
export function ModelField({
  label,
  hint,
  action,
  spec,
  value,
  onChange,
  placeholder,
  optional,
}: {
  label: string;
  hint?: ReactNode;
  action?: ReactNode;
  spec: PickSpec;
  value: LocalFilePick | null;
  onChange: (value: LocalFilePick | null) => void;
  placeholder: string;
  /** Can be left empty (ai-toolkit then takes its own). */
  optional?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const models = useLocalModels().data?.models;
  const picked = value
    ? models?.find((m) => m.root === value.root && m.id === value.id)
    : undefined;
  const picture = useModelPicture(picked);
  return (
    <Field label={label} hint={hint} action={action}>
      <div className="flex items-center gap-2">
        <button
          type="button"
          onClick={() => setOpen(true)}
          className="flex min-w-0 flex-1 items-center gap-3 rounded-md border border-line bg-field px-2 py-1.5 text-left hover:border-line-strong focus-ring"
        >
          <span className="grid h-10 w-8 shrink-0 place-items-center overflow-hidden rounded-sm bg-sunken">
            {picture ? (
              <img src={picture} alt="" className="h-full w-full object-cover" />
            ) : (
              <Icon name="stack" size={14} className="text-fg-4" />
            )}
          </span>
          <span className="min-w-0 flex-1">
            <span className={cn("block truncate text-sm", !value && "text-fg-3")}>
              {picked?.name ?? value?.id.split("/").at(-1) ?? placeholder}
            </span>
            {value ? (
              <span className="block truncate font-mono text-2xs text-fg-3">{value.id}</span>
            ) : null}
          </span>
          <Icon name="chevron-down" size={14} className="shrink-0 text-fg-3" />
        </button>
        {optional && value ? (
          <IconButton
            icon="x"
            label={`Clear ${label.toLowerCase()}`}
            onClick={() => onChange(null)}
          />
        ) : null}
      </div>
      <ModelPicker
        open={open}
        onClose={() => setOpen(false)}
        title={label}
        spec={spec}
        value={value}
        onPick={(m) => {
          onChange({ root: m.root, id: m.id });
          setOpen(false);
        }}
      />
    </Field>
  );
}

export function ModelPicker({
  open,
  onClose,
  title,
  spec,
  value,
  onPick,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  spec: PickSpec;
  value: LocalFilePick | null;
  onPick: (model: LocalModel) => void;
}) {
  const [query, setQuery] = useState("");
  const list = useLocalModels(open).data?.models;
  const models = useMemo(() => {
    const fits = new Set(spec.fits);
    const q = query.trim().toLowerCase();
    const rank = (m: LocalModel) => {
      if (sameFile(m, spec.recommended)) return 0;
      const listed = m.baseModel ? listedBaseModel(m.baseModel) : null;
      return listed && fits.has(listed) ? 1 : 2;
    };
    return (list ?? [])
      .filter((m) => m.kind === spec.kind)
      .filter((m) => !q || m.name.toLowerCase().includes(q) || m.id.toLowerCase().includes(q))
      .sort(
        (a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name, undefined, { numeric: true }),
      );
  }, [list, spec, query]);

  return (
    <Dialog
      open={open}
      onOpenChange={(o) => !o && onClose()}
      title={title}
      description="From your models folders. Get base model downloads the recommended one."
      width={880}
    >
      <div className="flex flex-col gap-3">
        <TextField
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search by name or path"
          aria-label="Search models"
          autoFocus
        />
        {!list ? (
          <p className="py-10 text-center text-sm text-fg-3">Loading your models…</p>
        ) : models.length ? (
          <Cards models={models} spec={spec} value={value} onPick={onPick} />
        ) : (
          <p className="py-10 text-center text-sm text-fg-3">
            {query
              ? "Nothing matches that search."
              : "None in your models folders yet. Get base model downloads one."}
          </p>
        )}
      </div>
    </Dialog>
  );
}

function Cards({
  models,
  spec,
  value,
  onPick,
}: {
  models: LocalModel[];
  spec: PickSpec;
  value: LocalFilePick | null;
  onPick: (model: LocalModel) => void;
}) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const innerRef = useRef<HTMLDivElement>(null);
  const width = useElementWidth(innerRef);
  const cols = Math.max(2, Math.floor((width + GAP) / (MIN_CARD + GAP)));
  const cardW = width > 0 ? (width - GAP * (cols - 1)) / cols : MIN_CARD;
  const rowH = Math.round((cardW * 4) / 3) + GAP;
  const virtualizer = useVirtualizer({
    count: Math.ceil(models.length / cols),
    getScrollElement: () => scrollRef.current,
    estimateSize: () => rowH,
    overscan: 2,
  });
  // Card size follows the width; re-measure when it changes.
  useEffect(() => {
    if (rowH > 0) virtualizer.measure();
  }, [rowH, virtualizer]);
  return (
    <div ref={scrollRef} className="scroll-quiet h-[60svh] overflow-y-auto pr-1">
      <div
        ref={innerRef}
        className="relative w-full"
        style={{ height: virtualizer.getTotalSize() }}
      >
        {virtualizer.getVirtualItems().map((v) => (
          <div
            key={v.key}
            className="absolute inset-x-0 top-0 grid"
            style={{
              transform: `translateY(${v.start}px)`,
              gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))`,
              gap: GAP,
            }}
          >
            {models.slice(v.index * cols, v.index * cols + cols).map((m) => (
              <PickCard
                key={`${m.root}|${m.id}`}
                model={m}
                recommended={sameFile(m, spec.recommended)}
                selected={value?.root === m.root && value.id === m.id}
                onPick={onPick}
              />
            ))}
          </div>
        ))}
      </div>
    </div>
  );
}

function PickCard({
  model,
  recommended,
  selected,
  onPick,
}: {
  model: LocalModel;
  recommended: boolean;
  selected: boolean;
  onPick: (model: LocalModel) => void;
}) {
  const picture = useModelPicture(model);
  return (
    <ModelCard
      name={model.name}
      kind={model.kind}
      baseModel={model.baseModel ?? (model.folder || undefined)}
      thumb={picture}
      meta={formatBytes(model.size)}
      mark={recommended ? RECOMMENDED : null}
      selected={selected}
      onClick={() => onPick(model)}
    />
  );
}
