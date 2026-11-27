/**
 * A dataset's training settings, beside its images (ADR-0023 §6, Update 2026-11-27): OneTrainer's
 * concept settings (General, Image augmentation, Text augmentation) limited to what ai-toolkit does
 * with a dataset (`DatasetSettings` in shared/training.ts, `datasetEntry()` on the server). A job
 * takes them as they are when it first starts, and its Training tab edits its own copy with the same
 * form (`DatasetSettingsForm`, JobPartSettings.tsx). Changes show at once and are saved a moment
 * later. Caption dropout is the job's concept's.
 *
 * Laid out so what's set reads at a glance: each section a card of rows (label left, control
 * right), each augmentation a switch with its strength beside it only while it's on. A part counts
 * per epoch by repeats or by samples (`balance`). What a row does shows on hover.
 */
import { api } from "@client/lib/api";
import { cn } from "@client/lib/cn";
import { qk, queryClient } from "@client/lib/queries";
import { useSession } from "@client/lib/session";
import { NumberField, SectionTitle, Select, Switch, TextField, toast } from "@client/ui";
import type {
  BALANCE_MODES,
  DatasetDetail,
  DatasetSettings,
  TrainingSize,
  TrainingSizeMode,
} from "@shared/training";
import { type ReactNode, useRef } from "react";

type BalanceMode = (typeof BALANCE_MODES)[number];

const EACH_STEP = "Each step changes a picture by up to this much, either way.";

/** An augmentation saved as a number, off at 0: how it shows and what switching it on sets. */
interface Strength {
  key: "rotate" | "brightness" | "contrast" | "saturation" | "hue" | "tagDropout";
  label: string;
  tip: string;
  unit: string;
  max: number;
  /** Saved value → shown value. */
  scale: number;
  /** The shown value switching it on starts from. */
  start: number;
}

const IMAGE: Strength[] = [
  { key: "rotate", label: "Rotation", tip: EACH_STEP, unit: "°", max: 45, scale: 1, start: 10 },
  {
    key: "brightness",
    label: "Brightness",
    tip: EACH_STEP,
    unit: "%",
    max: 100,
    scale: 100,
    start: 10,
  },
  {
    key: "contrast",
    label: "Contrast",
    tip: EACH_STEP,
    unit: "%",
    max: 100,
    scale: 100,
    start: 10,
  },
  {
    key: "saturation",
    label: "Saturation",
    tip: EACH_STEP,
    unit: "%",
    max: 100,
    scale: 100,
    start: 10,
  },
  { key: "hue", label: "Hue", tip: EACH_STEP, unit: "°", max: 180, scale: 360, start: 10 },
];
const TAG_DROPOUT: Strength = {
  key: "tagDropout",
  label: "Tag dropout",
  tip: "How often each tag is left out of a step's caption (after the first ones kept).",
  unit: "%",
  max: 100,
  scale: 100,
  start: 5,
};

/** A library dataset's settings, saved into its folder. */
export function DatasetSettingsPanel({
  name,
  settings,
  images,
  under,
}: {
  name: string;
  settings: DatasetSettings;
  /** How many images the dataset has, for what the repeats come to. */
  images: number;
  /** How many are under its training size. */
  under: number;
}) {
  const profileId = useSession((s) => s.profileId);
  const timer = useRef<number | undefined>(undefined);
  const set = (patch: Partial<DatasetSettings>) => {
    const next = { ...settings, ...patch };
    queryClient.setQueryData<DatasetDetail>(qk.trainingDataset(profileId, name), (d) =>
      d ? { ...d, settings: next } : d,
    );
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => {
      api
        .saveDatasetSettings(name, next)
        // The list shows the repeats.
        .then(() =>
          queryClient.invalidateQueries({ queryKey: qk.trainingDatasets(profileId), exact: true }),
        )
        .catch((e: Error) => {
          toast(e.message, "error");
          void queryClient.invalidateQueries({ queryKey: qk.trainingDataset(profileId, name) });
        });
    }, 400);
  };
  return <DatasetSettingsForm settings={settings} images={images} under={under} onChange={set} />;
}

/** The settings as a form; `onChange` gets each change as a patch. */
export function DatasetSettingsForm({
  settings: s,
  images,
  under = null,
  disabled = false,
  onChange: set,
}: {
  settings: DatasetSettings;
  images: number;
  /** How many images are under the training size, when that's known. */
  under?: number | null;
  disabled?: boolean;
  onChange: (patch: Partial<DatasetSettings>) => void;
}) {
  const strength = (a: Strength) => (
    <StrengthRow
      key={a.key}
      strength={a}
      value={Math.round(s[a.key] * a.scale)}
      onChange={(v) => set({ [a.key]: v / a.scale })}
    />
  );
  const keepsTags = s.shuffleTags || s.tagDropout > 0;
  const sized = s.trainingSize !== null;
  // Shown while off too, at what turning it on would set: the last size it had, else 512 × 512.
  const lastSize = useRef<TrainingSize>({ mode: "size", size: 512, width: 512, height: 512 });
  if (s.trainingSize) lastSize.current = s.trainingSize;
  const size = s.trainingSize ?? lastSize.current;
  const exact = size.mode === "exact";
  const sizeField = (key: "size" | "width" | "height", label: string, tip: string) => (
    <Row
      key={key}
      label={label}
      tip={sized ? tip : "Turn on Train at its own size to use it."}
      dim={!sized}
    >
      <NumberField
        label={`Training ${key}`}
        value={size[key]}
        min={256}
        max={4096}
        step={64}
        unit="px"
        size="sm"
        className="w-28"
        disabled={!sized}
        onChange={(v) => set({ trainingSize: { ...size, [key]: v } })}
      />
    </Row>
  );

  return (
    // A disabled fieldset turns off every control in it (a running job's copy).
    <fieldset disabled={disabled} className="flex min-w-0 flex-col gap-5 disabled:opacity-60">
      <Section title="General" icon="steps">
        <Row
          label="Balance by"
          tip="Repeats: every image a number of times per epoch. Samples: a number of its images per epoch."
        >
          <Select<BalanceMode>
            size="sm"
            label="Balance by"
            value={s.balance}
            options={[
              { value: "repeats", label: "Repeats" },
              { value: "samples", label: "Samples" },
            ]}
            onChange={(balance) =>
              // Switching keeps the epoch as it was: samples start at what the repeats came to.
              set(
                balance === "samples" && images
                  ? { balance, samples: images * s.repeats }
                  : { balance },
              )
            }
            className="w-28"
          />
        </Row>
        {s.balance === "samples" ? (
          <Row
            label="Samples"
            tip="How many of its images an epoch takes. ai-toolkit only repeats, so a job turns this into repeats, and when it's fewer than all the images, repeats every part more to keep the shares."
            note={
              images
                ? s.samples < images
                  ? `${s.samples} of ${images} per epoch`
                  : `${s.samples} per epoch`
                : null
            }
          >
            <NumberField
              label="Samples per epoch"
              value={s.samples}
              min={1}
              max={1_000_000}
              size="sm"
              className="w-28"
              onChange={(samples) => set({ samples })}
            />
          </Row>
        ) : (
          <Row
            label="Repeats"
            tip="How many times each image is seen per epoch. New jobs take this."
            note={images ? `${images * s.repeats} per epoch` : null}
          >
            <NumberField
              label="Repeats"
              value={s.repeats}
              min={1}
              max={10_000}
              size="sm"
              className="w-28"
              onChange={(repeats) => set({ repeats })}
            />
          </Row>
        )}
        <Row
          label="Loss weight"
          tip="How much these images count against the job's other parts. 1 is even; lower for regularization images."
        >
          <NumberField
            label="Loss weight"
            value={s.lossWeight}
            min={0}
            max={10}
            step={0.05}
            size="sm"
            className="w-28"
            onChange={(lossWeight) => set({ lossWeight })}
          />
        </Row>
        <div
          className="flex flex-col gap-1.5 px-3 py-2"
          title="The caption of an image without a .txt."
        >
          <span className="text-xs text-fg-2">Default caption</span>
          <TextField
            value={s.defaultCaption}
            maxLength={1000}
            onChange={(e) => set({ defaultCaption: e.target.value })}
            placeholder="For images without a .txt"
            aria-label="Default caption"
          />
        </div>
      </Section>

      <Section title="Image augmentation" icon="image">
        <Row
          label="Mirrored copies"
          tip="Adds a mirrored copy of every image, so twice the images."
          active={s.mirrorCopies}
        >
          <Switch
            checked={s.mirrorCopies}
            onCheckedChange={(mirrorCopies) => set({ mirrorCopies })}
            label="Mirrored copies"
            size="sm"
          />
        </Row>
        <Row
          label="Random flip"
          tip="Each step flips a picture or not, at random."
          active={s.randomFlip}
        >
          <Switch
            checked={s.randomFlip}
            onCheckedChange={(randomFlip) => set({ randomFlip })}
            label="Random flip"
            size="sm"
          />
        </Row>
        {IMAGE.map(strength)}
      </Section>

      <Section title="Text augmentation" icon="text">
        <Row
          label="Shuffle tags"
          tip="Each step puts the caption's comma-separated tags in a new order (after the first ones kept)."
          active={s.shuffleTags}
        >
          <Switch
            checked={s.shuffleTags}
            onCheckedChange={(shuffleTags) => set({ shuffleTags })}
            label="Shuffle tags"
            size="sm"
          />
        </Row>
        {strength(TAG_DROPOUT)}
        <Row
          label="Keep first tags"
          tip={
            keepsTags
              ? "Shuffling and tag dropout leave this many tags (a trigger word) in place."
              : "Only matters with Shuffle tags or Tag dropout on."
          }
          dim={!keepsTags}
        >
          <NumberField
            label="Keep first tags"
            value={s.keepTags}
            min={0}
            max={50}
            size="sm"
            className="w-24"
            disabled={!keepsTags}
            onChange={(keepTags) => set({ keepTags })}
          />
        </Row>
      </Section>

      <Section title="Training size" icon="aspect-ratio">
        <Row
          label="Train at its own size"
          tip="Train these images at this size instead of the job's resolution. Images under it are marked red: ai-toolkit doesn't scale them up, so they train at their own, smaller size. A job that has started keeps the images it copied in."
          active={sized}
          note={
            sized && under !== null
              ? under
                ? `${under} image${under === 1 ? "" : "s"} under it`
                : "None under it"
              : null
          }
        >
          <Switch
            checked={sized}
            onCheckedChange={(on) => set({ trainingSize: on ? size : null })}
            label="Train at its own size"
            size="sm"
          />
        </Row>
        <Row
          label="Size by"
          tip={
            exact
              ? "A width and a height: every image trains cut to that shape (its box in the one-by-one view keeps it, filling the picture until you move it), at that size."
              : "One size for both sides: images keep their shape and train at about that area."
          }
          dim={!sized}
        >
          <Select<TrainingSizeMode>
            size="sm"
            label="Size by"
            value={size.mode}
            disabled={!sized}
            options={[
              { value: "size", label: "One size" },
              { value: "exact", label: "Width × height" },
            ]}
            onChange={(mode) => set({ trainingSize: { ...size, mode } })}
            className="w-36"
          />
        </Row>
        {exact
          ? [
              sizeField("width", "Width", "Every image trains this wide."),
              sizeField("height", "Height", "Every image trains this tall."),
            ]
          : sizeField(
              "size",
              "Size",
              "Images train at about this area, keeping their shape; one shorter than it on a side is marked.",
            )}
      </Section>
    </fieldset>
  );
}

/** A titled card of rows. */
function Section({
  title,
  icon,
  children,
}: {
  title: string;
  icon: "steps" | "image" | "text" | "aspect-ratio";
  children: ReactNode;
}) {
  return (
    <section className="flex flex-col gap-2">
      <SectionTitle icon={icon}>{title}</SectionTitle>
      <div className="flex flex-col divide-y divide-line rounded-lg border border-line bg-surface">
        {children}
      </div>
    </section>
  );
}

/** A label and its control on one line; `tip` shows on hover, `note` under the label. */
function Row({
  label,
  tip,
  note,
  active,
  dim,
  children,
}: {
  label: string;
  tip: string;
  note?: string | null;
  /** It's on: the label reads stronger. */
  active?: boolean;
  dim?: boolean;
  children: ReactNode;
}) {
  return (
    <div className="flex min-h-10 items-center justify-between gap-3 px-3 py-1.5" title={tip}>
      <span className="flex min-w-0 flex-col">
        <span className={cn("text-xs", active ? "text-fg" : dim ? "text-fg-4" : "text-fg-2")}>
          {label}
        </span>
        {note ? <span className="text-2xs whitespace-nowrap text-fg-3 tabular">{note}</span> : null}
      </span>
      {children}
    </div>
  );
}

/** An augmentation: a switch, and its strength beside it while it's on. */
function StrengthRow({
  strength: a,
  value,
  onChange,
}: {
  strength: Strength;
  value: number;
  onChange: (v: number) => void;
}) {
  const on = value > 0;
  return (
    <Row label={a.label} tip={a.tip} active={on}>
      <div className="flex items-center gap-2">
        {on ? (
          <NumberField
            label={a.label}
            value={value}
            min={1}
            max={a.max}
            unit={a.unit}
            size="sm"
            className="w-20"
            onChange={onChange}
          />
        ) : null}
        <Switch
          checked={on}
          onCheckedChange={(v) => onChange(v ? a.start : 0)}
          label={a.label}
          size="sm"
        />
      </div>
    </Row>
  );
}
