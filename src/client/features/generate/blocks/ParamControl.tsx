/**
 * Renders one bound parameter in the control style chosen by its layout block. This is the
 * piece a layout block's `control` picks: same binding, different control.
 */
import { cn } from "@client/lib/cn";
import { useLive } from "@client/lib/live";
import { formatNumber } from "@client/lib/number";
import { useDownloadedChoices } from "@client/lib/queries";
import {
  Button,
  Checkbox,
  Chip,
  Field,
  NumberField,
  ScrubField,
  Segmented,
  Select,
  Slider,
  Switch,
  TextArea,
  TextField,
} from "@client/ui";
import {
  CONTROL_STYLES,
  type ControlFamily,
  controlFamily,
  type ParamBlock,
} from "@shared/layout/schema";
import { type Binding, resolveBind } from "@shared/workflow/manifest";
import { useChoiceFilter } from "../hiddenChoices";
import { modelDisplayName, samplerGroup, samplerLabel, schedulerLabel } from "../labels";
import { useValue, useValues } from "../state";
import { useActiveWorkflowId, useBindings } from "../workflow";
import { MediaParam } from "./MediaParam";
import { OutputSize, VideoPlan } from "./VideoWindow";

export function defaultStyle(family: ControlFamily | null): string {
  return family ? CONTROL_STYLES[family][0] : "text";
}

/** A binding's style when its block doesn't pick one. */
export function styleFor(binding: Binding): string {
  const family = bindingFamily(binding);
  // A text ComfyUI shows as a box (a prompt for a captioner) keeps its lines.
  if (family === "string" && binding.multiline) return "textarea";
  const step = binding.step ?? (binding.type === "int" ? 1 : 0.01);
  // ComfyUI's own limits (a primitive's ±2^53, a LoRA's ±100) make a slider useless: type it.
  const wide = family === "number" && ((binding.max ?? 100) - (binding.min ?? 0)) / step > 5000;
  return wide ? "number" : defaultStyle(family);
}

export function optionLabel(binding: Binding, value: string): string {
  if (binding.role === "sampler.name") return samplerLabel(value);
  if (binding.role === "sampler.scheduler") return schedulerLabel(value);
  if (binding.type === "model" || binding.type === "image") return modelDisplayName(value);
  // A model file in a node's own list (Qwen-VL's) keeps its name: "Q8_0" isn't "Q8 0".
  if (!/[\\/]/.test(value) && modelDisplayName(value) !== value) return modelDisplayName(value);
  // Some nodes start their choices with an emoji ("🖼️ Detailed Description"); icons are drawn here.
  const text = value.replace(/^\p{Extended_Pictographic}️?\s*/u, "");
  // snake_case ids read as words; a choice that already has spaces is text ("… (Q8_0)").
  const words = /\s/.test(text) ? text : text.replace(/_/g, " ");
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** Model and image inputs with choices behave like enums (a dropdown of files). */
export function bindingFamily(binding: Binding) {
  return controlFamily(binding.type) ?? (binding.options ? "enum" : null);
}

function numberPresets(b: Binding): number[] {
  if (b.presets?.length) return b.presets.filter((p): p is number => typeof p === "number");
  const min = b.min ?? 0;
  const max = b.max ?? 1;
  const step = b.step ?? 1;
  return [0.1, 0.3, 0.5, 0.75].map((t) =>
    Number((Math.round((min + t * (max - min)) / step) * step).toFixed(4)),
  );
}

export function ParamControl({ binding, block }: { binding: Binding; block: ParamBlock }) {
  // A picture or video input is a file well, whatever the block's style.
  if (binding.type === "image" || binding.type === "video" || binding.type === "audio")
    return (
      <MediaParam
        binding={binding}
        label={block.label === "hidden" ? undefined : (block.title ?? binding.label)}
      />
    );
  // The swaps' size and length say what a run will make from the input video.
  if (binding.role === "video.megapixels" || binding.role === "video.seconds")
    return (
      <div className="flex flex-col gap-1.5">
        <ValueControl binding={binding} block={block} />
        {binding.role === "video.seconds" ? <VideoPlan /> : <OutputSize megapixels={binding.id} />}
      </div>
    );
  return <ValueControl binding={binding} block={block} />;
}

function ValueControl({ binding, block }: { binding: Binding; block: ParamBlock }) {
  const [value, setValue] = useValue<unknown>(binding.id);
  const family = bindingFamily(binding);
  const shown = useChoiceFilter(
    binding.role === "sampler.name"
      ? "sampler"
      : binding.role === "sampler.scheduler"
        ? "scheduler"
        : null,
  );
  // Choices of nodes that download their own models: the ones already there come first.
  const downloaded = useDownloadedChoices(useActiveWorkflowId()).data?.[binding.id];
  const size = block.size ?? "md";
  const label = block.label === "hidden" ? undefined : (block.title ?? binding.label);
  const min = binding.min ?? 0;
  const max = binding.max ?? 100;
  const step = binding.step ?? (binding.type === "int" ? 1 : 0.01);
  const style = block.control ?? styleFor(binding);

  if (family === "number") {
    // ComfyUI's CLIP skip counts down from -1; people know it as 1, 2… (A1111), so show it so.
    const flip = binding.role === "clip.skip" && max <= 0;
    const raw = typeof value === "number" ? value : flip ? max : min;
    const n = flip ? -raw : raw;
    const set = (v: number) => setValue(flip ? -v : v);
    const lo = flip ? -max : min;
    // shortcut: a flipped CLIP skip stops at 12 (deeper ones still show); widen it if anyone asks.
    const hi = flip ? Math.max(Math.min(-min, 12), n) : max;
    if (style === "scrub")
      return (
        <ScrubField
          label={label ?? binding.label}
          value={n}
          onChange={set}
          min={lo}
          max={hi}
          step={step}
          size={size}
        />
      );
    if (style === "number")
      return label ? (
        <Field label={label}>
          <NumberField
            value={n}
            onChange={set}
            min={lo}
            max={hi}
            step={step}
            size={size}
            label={label}
          />
        </Field>
      ) : (
        <NumberField
          value={n}
          onChange={set}
          min={lo}
          max={hi}
          step={step}
          size={size}
          label={binding.label}
        />
      );
    if (style === "chips") {
      const presets = flip ? [1, 2, 3, 4] : numberPresets(binding);
      return (
        <div className="flex flex-col gap-1.5">
          {label ? (
            <div className="flex items-center justify-between">
              <span className="text-xs text-fg-2">{label}</span>
              <span className="font-mono text-xs text-fg tabular">{formatNumber(n, step)}</span>
            </div>
          ) : null}
          <div className="flex flex-wrap gap-1">
            {presets.map((p) => (
              <Chip
                key={p}
                size={size === "lg" ? "md" : "sm"}
                selected={p === n}
                onClick={() => set(p)}
              >
                <span className="font-mono tabular">{formatNumber(p, step)}</span>
              </Chip>
            ))}
          </div>
        </div>
      );
    }
    return (
      <Slider
        label={label ?? ""}
        value={n}
        onChange={set}
        min={lo}
        max={hi}
        step={step}
        size={block.size}
      />
    );
  }

  if (family === "enum") {
    const all = binding.options ?? [];
    const v = typeof value === "string" ? value : (all[0] ?? "");
    const options = shown(all, v);
    const set = (x: string) => setValue(x);
    let control: React.ReactNode;
    if (style === "segmented") {
      control = (
        <Segmented
          full
          size={size === "lg" ? "md" : "sm"}
          value={v}
          onChange={set}
          label={binding.label}
          options={options.map((o) => ({ value: o, label: optionLabel(binding, o) }))}
          className="flex-wrap"
        />
      );
    } else if (style === "chips") {
      control = (
        <div className="flex flex-wrap gap-1">
          {options.map((o) => (
            <Chip key={o} size="sm" selected={o === v} onClick={() => set(o)}>
              {optionLabel(binding, o)}
            </Chip>
          ))}
        </div>
      );
    } else {
      const have = downloaded ? new Set(downloaded) : null;
      const items = options.map((o) => ({
        value: o,
        label: optionLabel(binding, o),
        group: have
          ? have.has(o)
            ? "Downloaded"
            : "Not downloaded"
          : binding.role === "sampler.name"
            ? samplerGroup(o)
            : undefined,
      }));
      if (have) items.sort((a, b) => Number(!have.has(a.value)) - Number(!have.has(b.value)));
      control = (
        <Select
          value={v}
          onChange={set}
          size={size}
          label={binding.label}
          className="w-full"
          options={items}
        />
      );
    }
    return label ? <Field label={label}>{control}</Field> : control;
  }

  if (family === "bool") {
    const b = value === true;
    if (style === "segmented") {
      const [off, on] = block.choices ?? ["Off", "On"];
      const control = (
        <Segmented
          full
          size={size === "lg" ? "md" : "sm"}
          value={b ? "on" : "off"}
          onChange={(v) => setValue(v === "on")}
          label={label ?? binding.label}
          options={[
            { value: "off", label: off },
            { value: "on", label: on },
          ]}
        />
      );
      return label ? <Field label={label}>{control}</Field> : control;
    }
    if (style === "checkbox")
      return <Checkbox checked={b} onCheckedChange={setValue} label={label ?? binding.label} />;
    return (
      <div
        className={cn("flex items-center justify-between gap-3", size === "lg" ? "h-10" : "h-8")}
      >
        <span className="text-sm text-fg-2">{label ?? binding.label}</span>
        <Switch
          checked={b}
          onCheckedChange={setValue}
          label={binding.label}
          size={size === "sm" ? "sm" : "md"}
        />
      </div>
    );
  }

  const text =
    typeof value === "string" ? value : value === undefined || value === null ? "" : String(value);
  const input =
    style === "textarea" || (!block.control && binding.multiline) ? (
      <TextArea value={text} mono={!!block.fill} onChange={(e) => setValue(e.target.value)} />
    ) : (
      <TextField value={text} onChange={(e) => setValue(e.target.value)} size={size} />
    );
  const fill = block.fill ? <FillFromRun fill={block.fill} onFill={setValue} /> : null;
  if (!label)
    return fill ? (
      <div className="flex flex-col gap-1.5">
        {fill}
        {input}
      </div>
    ) : (
      input
    );
  return (
    <Field label={label} action={fill}>
      {input}
    </Field>
  );
}

/** The text the open workflow's newest finished run showed (its last text output), or null. */
function useLastRunText(): string | null {
  const workflowId = useValues((s) => s.workflowId);
  return useLive((s) => {
    const job = s.queue.jobs.find(
      (j) => j.workflowId === workflowId && j.state === "done" && j.texts.length > 0,
    );
    return job?.texts.at(-1) ?? null;
  });
}

/** A block's `fill`: puts the last run's text in, and sets the block's `also` binding with it. */
function FillFromRun({
  fill,
  onFill,
}: {
  fill: NonNullable<ParamBlock["fill"]>;
  onFill: (text: string) => void;
}) {
  const text = useLastRunText();
  const also = resolveBind(useBindings(), fill.also?.bind ?? "");
  return (
    <Button
      size="sm"
      variant="ghost"
      icon="edit"
      disabled={text === null}
      title={text === null ? "Generate first" : undefined}
      onClick={() => {
        if (text === null) return;
        onFill(text);
        if (also && fill.also) useValues.getState().setValue(also.id, fill.also.is);
      }}
    >
      {fill.label}
    </Button>
  );
}
