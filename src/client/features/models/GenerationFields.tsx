/**
 * The model info dialog's Generation settings box, for checkpoints and diffusion models: default
 * prompts, sampler, scheduler, steps, CFG and size. Each one is optional (an empty prompt, "Keep
 * change", an unticked box), and only the set ones are applied, when you pick Use
 * generation settings in the model's right-click menu. Controlled: the dialog keeps the draft and
 * saves it with the rest.
 */
import { useSamplerLists } from "@client/lib/queries";
import { Checkbox, Field, NumberField, Select, type SelectOption } from "@client/ui";
import type { ModelGeneration } from "@shared/models";
import type { ReactNode } from "react";
import { useChoiceFilter } from "../generate/hiddenChoices";
import { samplerGroup, samplerLabel, schedulerLabel } from "../generate/labels";
import { PromptEditor } from "../generate/PromptEditor";

/** The draft as it's saved: trimmed prompts, and nothing empty or unset. */
export function cleanGeneration(g: ModelGeneration): ModelGeneration {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(g)) {
    const value = typeof v === "string" ? v.trim() : v;
    if (value !== undefined && value !== "") out[k] = value;
  }
  return out as ModelGeneration;
}

/** What an unticked number shows, and gets when you tick it. */
const FALLBACK = { steps: 25, cfg: 7, width: 1024, height: 1024 };
// Narrow: the dialog's settings column can be about 260 px wide.
const LABEL_WIDTH = 72;

export function GenerationFields({
  value,
  onChange,
}: {
  value: ModelGeneration;
  onChange: (value: ModelGeneration) => void;
}) {
  const lists = useSamplerLists().data;
  // The samplers and schedulers hidden in Settings → Generate stay out, as in Generate's pickers.
  const shownSamplers = useChoiceFilter("sampler");
  const shownSchedulers = useChoiceFilter("scheduler");
  const set = (patch: Partial<ModelGeneration>) => onChange({ ...value, ...patch });
  const sized = value.width !== undefined || value.height !== undefined;
  return (
    <>
      <p className="text-xs text-fg-3">
        Applied only when you pick <span className="text-fg-2">Use generation settings</span> in the
        model's right-click menu. What's left empty keeps Generate's.
      </p>
      <Field label="Prompt" hint="Replaces the prompt.">
        <PromptEditor
          label="Default prompt"
          value={value.positive ?? ""}
          onChange={(v) => set({ positive: v })}
          minRows={2}
          placeholder="masterpiece, best quality"
        />
      </Field>
      <Field label="Negative prompt" hint="Replaces the negative prompt.">
        <PromptEditor
          label="Default negative prompt"
          value={value.negative ?? ""}
          onChange={(v) => set({ negative: v })}
          minRows={2}
          placeholder="lowres, bad anatomy"
        />
      </Field>
      <Field label="Sampler" layout="left" labelWidth={LABEL_WIDTH}>
        <Select
          label="Sampler"
          size="sm"
          className="w-full"
          value={value.sampler ?? ""}
          onChange={(v) => set({ sampler: v || undefined })}
          options={choices(
            shownSamplers(lists?.samplers ?? [], value.sampler ?? ""),
            value.sampler,
            samplerLabel,
            samplerGroup,
          )}
        />
      </Field>
      <Field label="Scheduler" layout="left" labelWidth={LABEL_WIDTH}>
        <Select
          label="Scheduler"
          size="sm"
          className="w-full"
          value={value.scheduler ?? ""}
          onChange={(v) => set({ scheduler: v || undefined })}
          options={choices(
            shownSchedulers(lists?.schedulers ?? [], value.scheduler ?? ""),
            value.scheduler,
            schedulerLabel,
          )}
        />
      </Field>
      <Optional
        label="Steps"
        on={value.steps !== undefined}
        onToggle={(on) => set({ steps: on ? FALLBACK.steps : undefined })}
      >
        <NumberField
          label="Steps"
          value={value.steps ?? FALLBACK.steps}
          onChange={(v) => set({ steps: v })}
          min={1}
          max={1000}
          disabled={value.steps === undefined}
          size="sm"
          className="w-24"
        />
      </Optional>
      <Optional
        label="CFG scale"
        on={value.cfg !== undefined}
        onToggle={(on) => set({ cfg: on ? FALLBACK.cfg : undefined })}
      >
        <NumberField
          label="CFG scale"
          value={value.cfg ?? FALLBACK.cfg}
          onChange={(v) => set({ cfg: v })}
          min={0}
          max={100}
          step={0.1}
          disabled={value.cfg === undefined}
          size="sm"
          className="w-24"
        />
      </Optional>
      <Optional
        label="Size"
        layout="top"
        on={sized}
        onToggle={(on) =>
          set(
            on
              ? { width: FALLBACK.width, height: FALLBACK.height }
              : { width: undefined, height: undefined },
          )
        }
      >
        <div className="flex min-w-0 flex-1 items-center gap-2">
          <NumberField
            label="Width"
            value={value.width ?? FALLBACK.width}
            onChange={(v) => set({ width: v, height: value.height ?? FALLBACK.height })}
            min={64}
            max={8192}
            step={8}
            disabled={!sized}
            size="sm"
            className="min-w-0 flex-1"
          />
          <span className="text-fg-3">×</span>
          <NumberField
            label="Height"
            value={value.height ?? FALLBACK.height}
            onChange={(v) => set({ height: v, width: value.width ?? FALLBACK.width })}
            min={64}
            max={8192}
            step={8}
            disabled={!sized}
            size="sm"
            className="min-w-0 flex-1"
          />
        </div>
      </Optional>
    </>
  );
}

/** "Don't change" first, then ComfyUI's list (and a saved name it no longer has). */
function choices(
  names: string[],
  current: string | undefined,
  label: (name: string) => string,
  group?: (name: string) => string,
): SelectOption<string>[] {
  const list = [...names];
  if (current && !list.includes(current)) list.unshift(current);
  return [
    { value: "", label: "Don't change" },
    ...list.map((name) => ({ value: name, label: label(name), group: group?.(name) })),
  ];
}

/** A setting with a box to tick: unticked, it isn't saved or applied. */
function Optional({
  label,
  layout = "left",
  on,
  onToggle,
  children,
}: {
  label: string;
  layout?: "top" | "left";
  on: boolean;
  onToggle: (on: boolean) => void;
  children: ReactNode;
}) {
  return (
    <Field label={label} layout={layout} labelWidth={LABEL_WIDTH}>
      <div className="flex min-w-0 items-center gap-2.5">
        <Checkbox checked={on} onCheckedChange={onToggle} ariaLabel={`Set ${label}`} />
        {children}
      </div>
    </Field>
  );
}
