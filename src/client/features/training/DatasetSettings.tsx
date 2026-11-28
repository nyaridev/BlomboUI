/**
 * A dataset's training settings, beside its images (ADR-0023 §6, Update 2026-11-27): OneTrainer's
 * concept settings (General, Image augmentation, Text augmentation) limited to what ai-toolkit does
 * with a dataset (`DatasetSettings` in shared/training.ts, `datasetEntry()` on the server). A job
 * takes them as they are when it first starts, and its Training tab edits its own copy with the same
 * form (`DatasetSettingsForm`, JobPartSettings.tsx). Changes show at once and are saved a moment
 * later. Caption dropout is the job type's unless the dataset has its own.
 *
 * Laid out so what's set reads at a glance: each section a card of rows (label left, control
 * right), each augmentation a switch with its strength beside it only while it's on. A setting
 * that isn't the default has a reset beside it. A part counts per epoch by repeats or by samples
 * (`balance`). What a row does shows on hover.
 */
import type { IconName } from "@client/icons/Icon";
import { api } from "@client/lib/api";
import { cn } from "@client/lib/cn";
import { qk, queryClient } from "@client/lib/queries";
import { useSession } from "@client/lib/session";
import {
  IconButton,
  NumberField,
  SectionTitle,
  Select,
  Switch,
  TextArea,
  TextField,
  toast,
} from "@client/ui";
import {
  type BALANCE_MODES,
  cachesLatents,
  type DatasetDetail,
  DatasetSettings,
  type TrainingSize,
  type TrainingSizeMode,
} from "@shared/training";
import { type ReactNode, useRef, useState } from "react";

type BalanceMode = (typeof BALANCE_MODES)[number];

/** What a setting goes back to: a new dataset's. */
const DEFAULTS = DatasetSettings.parse({});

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
  captionDropout,
  onChange: set,
}: {
  settings: DatasetSettings;
  images: number;
  /** How many images are under the training size, when that's known. */
  under?: number | null;
  disabled?: boolean;
  /** The job type's caption dropout (a library dataset has no job yet). */
  captionDropout?: number;
  onChange: (patch: Partial<DatasetSettings>) => void;
}) {
  const cached = cachesLatents(s);
  const ownDropout = s.captionDropoutRate !== null;
  const typeDropout =
    captionDropout === undefined ? "the job type's" : `${Math.round(captionDropout * 100)} %`;
  /** A reset for a row whose settings aren't the defaults, back to them. */
  const undo = (label: string, ...keys: (keyof DatasetSettings)[]) =>
    keys.some((k) => JSON.stringify(s[k]) !== JSON.stringify(DEFAULTS[k])) ? (
      <IconButton
        icon="undo"
        size="xs"
        label={`Reset ${label.toLowerCase()} to the default`}
        onClick={() => set(Object.fromEntries(keys.map((k) => [k, DEFAULTS[k]])))}
      />
    ) : null;
  const strength = (a: Strength) => (
    <StrengthRow
      key={a.key}
      strength={a}
      reset={undo(a.label, a.key)}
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
          reset={undo("Balance by", "balance")}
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
            reset={undo("Samples", "samples")}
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
            reset={undo("Repeats", "repeats")}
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
          reset={undo("Loss weight", "lossWeight")}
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
        <Row
          label="Regularization"
          reset={undo("Regularization", "regularization")}
          tip="These images keep the model's own idea of the class (pictures of other people, for a person): every other step trains on them, so an epoch takes twice the steps."
          active={s.regularization}
        >
          <Switch
            checked={s.regularization}
            onCheckedChange={(regularization) => set({ regularization })}
            label="Regularization"
            size="sm"
          />
        </Row>
        <Row
          label="Cache latents"
          reset={undo("Cache latents", "cacheLatents")}
          tip="Encodes the images once before training instead of every step, and keeps them in memory: faster, more system memory."
          active={cached}
          note={s.cacheLatents && !cached ? "Off: random changes are on" : null}
        >
          <Switch
            checked={s.cacheLatents}
            onCheckedChange={(cacheLatents) => set({ cacheLatents })}
            label="Cache latents"
            size="sm"
          />
        </Row>
        <Row
          label="Cache on disk"
          reset={undo("Cache on disk", "cacheLatentsToDisk")}
          tip={
            s.cacheLatents
              ? "Also saves them in a _latent_cache folder in the job's copy of the images, so a restart or Continue skips encoding. The library's images get none."
              : "Turn on Cache latents to use it."
          }
          active={cached && s.cacheLatentsToDisk}
          dim={!s.cacheLatents}
        >
          <Switch
            checked={s.cacheLatents && s.cacheLatentsToDisk}
            onCheckedChange={(cacheLatentsToDisk) => set({ cacheLatentsToDisk })}
            label="Cache on disk"
            size="sm"
            disabled={!s.cacheLatents}
          />
        </Row>
        <div
          className="flex flex-col gap-1.5 px-3 py-2"
          title="The caption of an image without a .txt."
        >
          <LineLabel label="Default caption" reset={undo("Default caption", "defaultCaption")} />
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
          reset={undo("Mirrored copies", "mirrorCopies")}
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
          reset={undo("Random flip", "randomFlip")}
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
        <Row
          label="Upside-down copies"
          reset={undo("Upside-down copies", "flipCopies")}
          tip="Adds an upside-down copy of every image, so twice the images (four times with mirrored copies). Not for people."
          active={s.flipCopies}
        >
          <Switch
            checked={s.flipCopies}
            onCheckedChange={(flipCopies) => set({ flipCopies })}
            label="Upside-down copies"
            size="sm"
          />
        </Row>
        {IMAGE.map(strength)}
        <Row
          label="Random crop"
          reset={undo("Random crop", "randomCrop")}
          tip="Each step crops the picture somewhere else, instead of always the middle."
          active={s.randomCrop}
        >
          <Switch
            checked={s.randomCrop}
            onCheckedChange={(randomCrop) => set({ randomCrop })}
            label="Random crop"
            size="sm"
          />
        </Row>
        <Row
          label="Random scale"
          reset={undo("Random scale", "randomScale")}
          tip={
            s.randomCrop
              ? "Random crops at a random size too, between the training size and the whole picture."
              : "Turn on Random crop to use it."
          }
          active={s.randomCrop && s.randomScale}
          dim={!s.randomCrop}
        >
          <Switch
            checked={s.randomScale}
            onCheckedChange={(randomScale) => set({ randomScale })}
            label="Random scale"
            size="sm"
            disabled={!s.randomCrop}
          />
        </Row>
        <Row
          label="Square crop"
          reset={undo("Square crop", "squareCrop")}
          tip="Every image trains as a square, cut from its middle."
          active={s.squareCrop}
        >
          <Switch
            checked={s.squareCrop}
            onCheckedChange={(squareCrop) => set({ squareCrop })}
            label="Square crop"
            size="sm"
          />
        </Row>
      </Section>

      <Section title="Text augmentation" icon="text">
        <Row
          label="Caption dropout"
          tip="How often a caption is left out (the trigger word stays), so the LoRA learns the look and not only the words."
          active={ownDropout}
          note={ownDropout ? null : `Off: ${typeDropout}`}
        >
          <div className="flex items-center gap-2">
            {ownDropout ? (
              <NumberField
                label="Caption dropout"
                value={Math.round((s.captionDropoutRate ?? 0) * 100)}
                min={0}
                max={100}
                unit="%"
                size="sm"
                className="w-20"
                onChange={(v) => set({ captionDropoutRate: v / 100 })}
              />
            ) : null}
            <Switch
              checked={ownDropout}
              onCheckedChange={(on) =>
                set({ captionDropoutRate: on ? (captionDropout ?? 0.05) : null })
              }
              label="Own caption dropout"
              size="sm"
            />
          </div>
        </Row>
        <Row
          label="Shuffle tags"
          reset={undo("Shuffle tags", "shuffleTags")}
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
          reset={undo("Keep first tags", "keepTags")}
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
        <LinesField
          label="Random words"
          reset={undo("Random words", "randomTriggers")}
          tip="Words added to the end of a caption at random, up to the number below each step."
          placeholder="One a line"
          value={s.randomTriggers}
          format={(list) => list.join("\n")}
          parse={(text) =>
            text
              .split("\n")
              .map((l) => l.trim())
              .filter(Boolean)
              .slice(0, 200)
          }
          onChange={(randomTriggers) => set({ randomTriggers })}
        />
        <Row
          label="Words at most"
          reset={undo("Words at most", "randomTriggersMax")}
          tip={
            s.randomTriggers.length
              ? "How many random words a caption gets at most (from none)."
              : "Only matters with random words."
          }
          dim={!s.randomTriggers.length}
        >
          <NumberField
            label="Random words at most"
            value={s.randomTriggersMax}
            min={1}
            max={20}
            size="sm"
            className="w-24"
            disabled={!s.randomTriggers.length}
            onChange={(randomTriggersMax) => set({ randomTriggersMax })}
          />
        </Row>
        <LinesField
          label="Replace"
          reset={undo("Replace", "replacements")}
          tip="Text swapped in every caption: old|new, one a line."
          placeholder="old|new"
          value={s.replacements}
          format={(list) => list.map((r) => `${r.from}|${r.to}`).join("\n")}
          parse={(text) =>
            text
              .split("\n")
              .map((l) => l.split("|"))
              .filter((p) => p.length === 2 && p[0])
              .map(([from = "", to = ""]) => ({ from, to }))
              .slice(0, 50)
          }
          onChange={(replacements) => set({ replacements })}
        />
      </Section>

      <Section title="Training size" icon="aspect-ratio">
        <Row
          label="Train at its own size"
          reset={undo("Train at its own size", "trainingSize")}
          tip="Train these images at this size instead of the job's resolution. Smaller images are scaled up to it and marked red: a picture that small can lower the LoRA's quality. A job that has started keeps the images it copied in."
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
              ? "Every image is cut to this shape and sized to it (its box in the one-by-one view keeps the shape, filling the picture until you move it)."
              : "Images keep their shape, and their shorter edge is at least this size."
          }
          dim={!sized}
        >
          <Select<TrainingSizeMode>
            size="sm"
            label="Size by"
            value={size.mode}
            disabled={!sized}
            options={[
              { value: "size", label: "Shorter edge" },
              { value: "exact", label: "Dimensions" },
            ]}
            onChange={(mode) => set({ trainingSize: { ...size, mode } })}
            className="w-36"
          />
        </Row>
        {exact
          ? [
              sizeField("width", "Width", "Every image is sized to this width."),
              sizeField("height", "Height", "Every image is sized to this height."),
            ]
          : sizeField("size", "Size", "Images whose shorter edge is smaller are scaled up to it.")}
        {exact ? null : (
          <Row
            label="Also train at"
            reset={undo("Also train at", "moreSizes")}
            tip="More sizes each image trains at too, like 768, 1024: the LoRA works at each. An epoch takes each size's turn. Smaller images are scaled up to the largest when a job copies them in; a job that has started keeps the images it copied in."
          >
            <SizesField value={s.moreSizes} onChange={(moreSizes) => set({ moreSizes })} />
          </Row>
        )}
      </Section>
    </fieldset>
  );
}

/** A titled card of rows (the job settings form uses them too). */
export function Section({
  title,
  icon,
  children,
}: {
  title: string;
  icon: IconName;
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

/**
 * A label and its control on one line; `tip` shows on hover, `note` under the label, `reset`
 * before the control. Every row is as tall as a field, so a field or a note showing up never
 * moves the rows under it.
 */
export function Row({
  label,
  tip,
  note,
  active,
  dim,
  reset,
  children,
}: {
  label: string;
  tip: string;
  note?: string | null;
  /** It's on: the label reads stronger. */
  active?: boolean;
  dim?: boolean;
  reset?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="flex items-center justify-between gap-3 px-3 py-1.5" title={tip}>
      <span className="flex min-h-7 min-w-0 flex-col justify-center">
        <span
          className={cn(
            "truncate text-xs leading-4",
            active ? "text-fg" : dim ? "text-fg-4" : "text-fg-2",
          )}
        >
          {label}
        </span>
        {note ? (
          <span className="text-2xs leading-3 whitespace-nowrap text-fg-3 tabular">{note}</span>
        ) : null}
      </span>
      <span className="flex min-h-7 shrink-0 items-center gap-1">
        {reset}
        {children}
      </span>
    </div>
  );
}

/** A label over a field, with its reset on the right; as tall with or without it. */
function LineLabel({ label, reset }: { label: string; reset: ReactNode }) {
  return (
    <span className="flex h-5 items-center justify-between gap-2">
      <span className="text-xs text-fg-2">{label}</span>
      {reset}
    </span>
  );
}

/**
 * Text kept as typed while what it parses to goes out. A value that differs from the last one it
 * sent came from outside (another dataset, the dataset's settings again), so it shows that.
 */
function useTyped<T>(value: T, format: (v: T) => string) {
  const [text, setText] = useState(format(value));
  const sent = useRef(JSON.stringify(value));
  if (JSON.stringify(value) !== sent.current) {
    sent.current = JSON.stringify(value);
    setText(format(value));
  }
  const typed = (next: string, parsed: T) => {
    setText(next);
    sent.current = JSON.stringify(parsed);
  };
  return [text, typed] as const;
}

/** Lines of text, kept as typed while the parsed list goes out. */
function LinesField<T>({
  label,
  reset,
  tip,
  placeholder,
  value,
  format,
  parse,
  onChange,
}: {
  label: string;
  reset: ReactNode;
  tip: string;
  placeholder: string;
  value: T[];
  format: (list: T[]) => string;
  parse: (text: string) => T[];
  onChange: (list: T[]) => void;
}) {
  const [text, typed] = useTyped(value, format);
  return (
    <div className="flex flex-col gap-1.5 px-3 py-2" title={tip}>
      <LineLabel label={label} reset={reset} />
      <TextArea
        value={text}
        rows={2}
        resizable={false}
        placeholder={placeholder}
        aria-label={label}
        onChange={(e) => {
          const list = parse(e.target.value);
          typed(e.target.value, list);
          onChange(list);
        }}
      />
    </div>
  );
}

/** Sizes as "768, 1024": only digits, commas and spaces; each kept between 256 and 4096 px. */
function SizesField({ value, onChange }: { value: number[]; onChange: (v: number[]) => void }) {
  const [text, typed] = useTyped(value, (v) => v.join(", "));
  return (
    <TextField
      size="sm"
      value={text}
      placeholder="None"
      aria-label="Also train at"
      className="w-36"
      onChange={(e) => {
        const clean = e.target.value.replace(/[^\d, ]/g, "");
        const sizes = [
          ...new Set(
            clean
              .split(/[, ]+/)
              .map(Number)
              .filter((n) => n >= 256 && n <= 4096),
          ),
        ].slice(0, 8);
        typed(clean, sizes);
        onChange(sizes);
      }}
    />
  );
}

/** An augmentation: a switch, and its strength beside it while it's on. */
function StrengthRow({
  strength: a,
  value,
  reset,
  onChange,
}: {
  strength: Strength;
  value: number;
  reset: ReactNode;
  onChange: (v: number) => void;
}) {
  const on = value > 0;
  return (
    <Row label={a.label} tip={a.tip} active={on} reset={reset}>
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
