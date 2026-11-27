/**
 * A dataset's training settings, beside its images (ADR-0023 §6, Update 2026-11-27): OneTrainer's
 * concept settings (General, Image augmentation, Text augmentation) limited to what ai-toolkit does
 * with a dataset (`DatasetSettings` in shared/training.ts, `datasetEntry()` on the server). A job
 * takes them as they are when it first starts. Changes show at once and are saved a moment later.
 */
import { api } from "@client/lib/api";
import { qk, queryClient } from "@client/lib/queries";
import { useSession } from "@client/lib/session";
import {
  Field,
  NumberField,
  SectionTitle,
  Segmented,
  Slider,
  Switch,
  TextField,
  toast,
} from "@client/ui";
import type { DatasetDetail, DatasetSettings } from "@shared/training";
import { type ReactNode, useRef } from "react";

/** Shares are saved 0–1 and shown as whole percents. */
const toPct = (v: number) => Math.round(v * 100);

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

  return (
    <div className="flex flex-col gap-6">
      <Section title="Training" icon="steps">
        <Field label="Repeats">
          <NumberField
            label="Repeats"
            value={s.repeats}
            min={1}
            max={10_000}
            onChange={(repeats) => set({ repeats })}
          />
        </Field>
        <Hint>A new job's part takes these. More repeats, more steps on these images.</Hint>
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
        <Hint>How much these images count against the job's other parts.</Hint>
        <Field label="Caption without a .txt">
          {(id) => (
            <TextField
              id={id}
              value={s.defaultCaption}
              maxLength={1000}
              onChange={(e) => set({ defaultCaption: e.target.value })}
              placeholder="None"
            />
          )}
        </Field>
      </Section>

      <Section title="Image changes" icon="image">
        <Labeled label="Mirrored copies">
          <Segmented<"concept" | "on" | "off">
            size="sm"
            full
            label="Mirrored copies"
            value={s.mirrorCopies === null ? "concept" : s.mirrorCopies ? "on" : "off"}
            options={[
              { value: "concept", label: "Concept" },
              { value: "on", label: "On" },
              { value: "off", label: "Off" },
            ]}
            onChange={(v) => set({ mirrorCopies: v === "concept" ? null : v === "on" })}
          />
        </Labeled>
        <Hint>
          On: every image also trains mirrored, twice the images. Concept: as the job's concept
          says.
        </Hint>
        <Toggle
          label="Random flip"
          checked={s.randomFlip}
          onChange={(randomFlip) => set({ randomFlip })}
        />
        <Slider
          label="Random rotation"
          value={s.rotate}
          min={0}
          max={45}
          step={1}
          defaultValue={0}
          unit="°"
          field
          onChange={(rotate) => set({ rotate })}
        />
        <Slider
          label="Random brightness"
          value={toPct(s.brightness)}
          min={0}
          max={100}
          step={1}
          defaultValue={0}
          unit="%"
          field
          onChange={(v) => set({ brightness: v / 100 })}
        />
        <Slider
          label="Random contrast"
          value={toPct(s.contrast)}
          min={0}
          max={100}
          step={1}
          defaultValue={0}
          unit="%"
          field
          onChange={(v) => set({ contrast: v / 100 })}
        />
        <Slider
          label="Random saturation"
          value={toPct(s.saturation)}
          min={0}
          max={100}
          step={1}
          defaultValue={0}
          unit="%"
          field
          onChange={(v) => set({ saturation: v / 100 })}
        />
        <Slider
          label="Random hue"
          value={Math.round(s.hue * 360)}
          min={0}
          max={180}
          step={1}
          defaultValue={0}
          unit="°"
          field
          onChange={(deg) => set({ hue: deg / 360 })}
        />
        <Hint>
          Each step changes each picture by up to this much either way. 0 leaves it as it is.
        </Hint>
      </Section>

      <Section title="Captions" icon="text">
        <Labeled label="Caption dropout">
          <Segmented<"concept" | "custom">
            size="sm"
            full
            label="Caption dropout"
            value={s.captionDropout === null ? "concept" : "custom"}
            options={[
              { value: "concept", label: "Concept" },
              { value: "custom", label: "Custom" },
            ]}
            onChange={(v) => set({ captionDropout: v === "concept" ? null : 0.05 })}
          />
        </Labeled>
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
        <Hint>How often a step trains without the caption.</Hint>
        <Toggle
          label="Shuffle tags"
          checked={s.shuffleTags}
          onChange={(shuffleTags) => set({ shuffleTags })}
        />
        <Field label="Keep the first tags">
          <NumberField
            label="Keep the first tags"
            value={s.keepTags}
            min={0}
            max={50}
            onChange={(keepTags) => set({ keepTags })}
          />
        </Field>
        <Slider
          label="Tag dropout"
          value={toPct(s.tagDropout)}
          min={0}
          max={100}
          step={1}
          defaultValue={0}
          unit="%"
          field
          onChange={(v) => set({ tagDropout: v / 100 })}
        />
        <Hint>
          Tags are the caption's comma-separated parts. Shuffling and dropout leave the first ones
          (a trigger word) where they are.
        </Hint>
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

function Labeled({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-1.5">
      <span className="text-xs text-fg-2">{label}</span>
      {children}
    </div>
  );
}

function Toggle({
  label,
  checked,
  onChange,
}: {
  label: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
}) {
  return (
    <label className="flex cursor-pointer items-center justify-between gap-3 text-xs text-fg-2">
      {label}
      <Switch checked={checked} onCheckedChange={onChange} label={label} size="sm" />
    </label>
  );
}

function Hint({ children }: { children: ReactNode }) {
  return <p className="-mt-1.5 text-2xs leading-snug text-fg-3">{children}</p>;
}
