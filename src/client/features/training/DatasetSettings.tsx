/**
 * A dataset's training settings, beside its images (ADR-0023 §6, Update 2026-11-27): OneTrainer's
 * concept settings (General, Image augmentation, Text augmentation) limited to what ai-toolkit does
 * with a dataset (`DatasetSettings` in shared/training.ts, `datasetEntry()` on the server). A job
 * takes them as they are when it first starts. Changes show at once and are saved a moment later.
 *
 * Laid out so what's set reads at a glance: each section a card of rows (label left, control
 * right), each augmentation a switch with its strength beside it only while it's on, and each
 * section's title saying how many are on. What a row does shows on hover.
 */
import { api } from "@client/lib/api";
import { cn } from "@client/lib/cn";
import { qk, queryClient } from "@client/lib/queries";
import { useSession } from "@client/lib/session";
import { NumberField, SectionTitle, Segmented, Switch, TextField, toast } from "@client/ui";
import type { DatasetDetail, DatasetSettings } from "@shared/training";
import { type ReactNode, useRef } from "react";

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

export function DatasetSettingsPanel({
  name,
  settings,
  images,
}: {
  name: string;
  settings: DatasetSettings;
  /** How many images the dataset has, for what the repeats come to. */
  images: number;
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
  const s = settings;

  const strength = (a: Strength) => (
    <StrengthRow
      key={a.key}
      strength={a}
      value={Math.round(s[a.key] * a.scale)}
      onChange={(v) => set({ [a.key]: v / a.scale })}
    />
  );
  const imageOn =
    (s.mirrorCopies ? 1 : 0) + (s.randomFlip ? 1 : 0) + IMAGE.filter((a) => s[a.key] > 0).length;
  const textOn =
    (s.captionDropout !== null ? 1 : 0) + (s.shuffleTags ? 1 : 0) + (s.tagDropout > 0 ? 1 : 0);
  const keepsTags = s.shuffleTags || s.tagDropout > 0;

  return (
    <div className="flex flex-col gap-5">
      <Section title="General" icon="steps">
        <Row
          label="Repeats"
          tip="How many times each image is seen per epoch. New jobs take this."
          note={images ? `${images * s.repeats} images per epoch` : null}
        >
          <NumberField
            label="Repeats"
            value={s.repeats}
            min={1}
            max={10_000}
            size="sm"
            className="w-24"
            onChange={(repeats) => set({ repeats })}
          />
        </Row>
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
            className="w-24"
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

      <Section title="Image augmentation" icon="image" on={imageOn}>
        <Row
          label="Mirrored copies"
          tip="Adds a mirrored copy of every image, so twice the images. Job: as the job's concept says."
          active={s.mirrorCopies === true}
        >
          <Segmented<"concept" | "on" | "off">
            size="sm"
            label="Mirrored copies"
            value={s.mirrorCopies === null ? "concept" : s.mirrorCopies ? "on" : "off"}
            options={[
              { value: "concept", label: "Job" },
              { value: "on", label: "On" },
              { value: "off", label: "Off" },
            ]}
            onChange={(v) => set({ mirrorCopies: v === "concept" ? null : v === "on" })}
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

      <Section title="Text augmentation" icon="text" on={textOn}>
        <Row
          label="Caption dropout"
          tip="How often a step trains without the caption. Job: as the job's concept says."
          active={s.captionDropout !== null}
        >
          <div className="flex items-center gap-1.5">
            {s.captionDropout !== null ? (
              <NumberField
                label="Caption dropout"
                value={Math.round(s.captionDropout * 100)}
                min={0}
                max={100}
                unit="%"
                size="sm"
                className="w-20"
                onChange={(v) => set({ captionDropout: v / 100 })}
              />
            ) : null}
            <Segmented<"concept" | "custom">
              size="sm"
              label="Caption dropout"
              value={s.captionDropout === null ? "concept" : "custom"}
              options={[
                { value: "concept", label: "Job" },
                { value: "custom", label: "Own" },
              ]}
              onChange={(v) => set({ captionDropout: v === "concept" ? null : 0.05 })}
            />
          </div>
        </Row>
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
    </div>
  );
}

/** A titled card of rows; `on` says how many of its augmentations are on. */
function Section({
  title,
  icon,
  on,
  children,
}: {
  title: string;
  icon: "steps" | "image" | "text";
  on?: number;
  children: ReactNode;
}) {
  return (
    <section className="flex flex-col gap-2">
      <SectionTitle
        icon={icon}
        actions={
          on === undefined ? null : (
            <span className={cn("text-2xs tabular", on ? "text-accent-ink" : "text-fg-4")}>
              {on ? `${on} on` : "None on"}
            </span>
          )
        }
      >
        {title}
      </SectionTitle>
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
        {note ? <span className="text-2xs text-fg-3 tabular">{note}</span> : null}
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
