/**
 * A dataset's training settings, beside its images (ADR-0023 §6, Update 2026-11-27): OneTrainer's
 * concept settings (General, Image augmentation, Text augmentation) limited to what ai-toolkit does
 * with a dataset (`DatasetSettings` in shared/training.ts, `datasetEntry()` on the server). A job
 * takes them as they are when it first starts. Changes show at once and are saved a moment later.
 * Compact rows, label and control on one line; what each does shows on hover.
 */
import { api } from "@client/lib/api";
import { qk, queryClient } from "@client/lib/queries";
import { useSession } from "@client/lib/session";
import { NumberField, SectionTitle, Segmented, Slider, Switch, TextField, toast } from "@client/ui";
import type { DatasetDetail, DatasetSettings } from "@shared/training";
import { type ReactNode, useRef } from "react";

/** Shares are saved 0–1 and shown as whole percents. */
const toPct = (v: number) => Math.round(v * 100);

const EACH_STEP =
  "Each step changes a picture by up to this much, either way. 0 leaves it as it is.";
const TAGS = "Tags are the caption's comma-separated parts.";
const TAG_DROPOUT = "How often each tag is left out of a step's caption.";

export function DatasetSettingsPanel({
  name,
  settings,
}: {
  name: string;
  settings: DatasetSettings;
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

  /** A share slider shown in whole percents. */
  const pct = (label: string, key: "brightness" | "contrast" | "saturation" | "tagDropout") => (
    <Tip text={key === "tagDropout" ? TAG_DROPOUT : EACH_STEP}>
      <Slider
        label={label}
        value={toPct(s[key])}
        min={0}
        max={100}
        step={1}
        defaultValue={0}
        unit="%"
        field
        onChange={(v) => set({ [key]: v / 100 })}
      />
    </Tip>
  );

  return (
    <div className="flex flex-col gap-6">
      <Section title="Training" icon="steps">
        <Row label="Repeats" tip="How many times each image is seen per epoch. New jobs take this.">
          <NumberField
            label="Repeats"
            value={s.repeats}
            min={1}
            max={10_000}
            size="sm"
            className="w-[5.25rem]"
            onChange={(repeats) => set({ repeats })}
          />
        </Row>
        <Tip text="How much these images count against the job's other parts.">
          <Slider
            label="Loss weight"
            value={s.lossWeight}
            min={0}
            max={2}
            step={0.05}
            defaultValue={1}
            field
            onChange={(lossWeight) => set({ lossWeight })}
          />
        </Tip>
        <label className="flex flex-col gap-1.5 text-xs text-fg-2">
          Default caption
          <TextField
            value={s.defaultCaption}
            maxLength={1000}
            onChange={(e) => set({ defaultCaption: e.target.value })}
            placeholder="For images without a .txt"
          />
        </label>
      </Section>

      <Section title="Image changes" icon="image">
        <Row
          label="Mirror copies"
          tip="On: every image also trains mirrored. Job: as the job's concept says."
        >
          <Segmented<"concept" | "on" | "off">
            size="sm"
            label="Mirror copies"
            value={s.mirrorCopies === null ? "concept" : s.mirrorCopies ? "on" : "off"}
            options={[
              { value: "concept", label: "Job" },
              { value: "on", label: "On" },
              { value: "off", label: "Off" },
            ]}
            onChange={(v) => set({ mirrorCopies: v === "concept" ? null : v === "on" })}
          />
        </Row>
        <Row label="Random flip" tip="Each step flips a picture or not, at random.">
          <Switch
            checked={s.randomFlip}
            onCheckedChange={(randomFlip) => set({ randomFlip })}
            label="Random flip"
            size="sm"
          />
        </Row>
        <Tip text={EACH_STEP}>
          <Slider
            label="Rotation"
            value={s.rotate}
            min={0}
            max={45}
            step={1}
            defaultValue={0}
            unit="°"
            field
            onChange={(rotate) => set({ rotate })}
          />
        </Tip>
        {pct("Brightness", "brightness")}
        {pct("Contrast", "contrast")}
        {pct("Saturation", "saturation")}
        <Tip text={EACH_STEP}>
          <Slider
            label="Hue"
            value={Math.round(s.hue * 360)}
            min={0}
            max={180}
            step={1}
            defaultValue={0}
            unit="°"
            field
            onChange={(deg) => set({ hue: deg / 360 })}
          />
        </Tip>
      </Section>

      <Section title="Captions" icon="text">
        <Row
          label="Caption dropout"
          tip="How often a step trains without the caption. Job: as the job's concept says."
        >
          <Segmented<"concept" | "custom">
            size="sm"
            label="Caption dropout"
            value={s.captionDropout === null ? "concept" : "custom"}
            options={[
              { value: "concept", label: "Job" },
              { value: "custom", label: "Custom" },
            ]}
            onChange={(v) => set({ captionDropout: v === "concept" ? null : 0.05 })}
          />
        </Row>
        {s.captionDropout !== null ? (
          <Slider
            ariaLabel="Caption dropout"
            value={toPct(s.captionDropout)}
            min={0}
            max={100}
            step={1}
            defaultValue={5}
            unit="%"
            field
            onChange={(v) => set({ captionDropout: v / 100 })}
          />
        ) : null}
        <Row label="Shuffle tags" tip={TAGS}>
          <Switch
            checked={s.shuffleTags}
            onCheckedChange={(shuffleTags) => set({ shuffleTags })}
            label="Shuffle tags"
            size="sm"
          />
        </Row>
        <Row
          label="Keep first tags"
          tip="Shuffling and dropout leave this many tags (a trigger word) in place."
        >
          <NumberField
            label="Keep first tags"
            value={s.keepTags}
            min={0}
            max={50}
            size="sm"
            className="w-[5.25rem]"
            onChange={(keepTags) => set({ keepTags })}
          />
        </Row>
        {pct("Tag dropout", "tagDropout")}
      </Section>
    </div>
  );
}

function Section({
  title,
  icon,
  children,
}: {
  title: string;
  icon: "steps" | "image" | "text";
  children: ReactNode;
}) {
  return (
    <section className="flex flex-col gap-3">
      <SectionTitle icon={icon}>{title}</SectionTitle>
      {children}
    </section>
  );
}

/** A label and its control on one line; `tip` shows on hover. */
function Row({ label, tip, children }: { label: string; tip: string; children: ReactNode }) {
  return (
    <div className="flex min-h-7 items-center justify-between gap-3" title={tip}>
      <span className="text-xs text-fg-2">{label}</span>
      {children}
    </div>
  );
}

/** What a setting does, on hover. */
function Tip({ text, children }: { text: string; children: ReactNode }) {
  return <div title={text}>{children}</div>;
}
