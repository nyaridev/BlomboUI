/**
 * How a job's samples are made, on its Results tab's right column (ADR-0023 → Updates (16), (20)):
 * when, their size, steps, guidance, seed, the LoRA's strength in them, the file format, the
 * negative prompt and the prompts. Rows from `useSettingRows`, like the training settings.
 */
import { TextArea, TextField } from "@client/ui";
import type {
  SAMPLE_FORMATS,
  TrainingConcept,
  TrainingJob,
  TrainingPreset,
} from "@shared/training";
import { useState } from "react";
import { Row, Section } from "./DatasetSettings";
import { SettingsFieldset, useSettingRows } from "./jobSettingRows";

const FORMAT_LABELS: Record<(typeof SAMPLE_FORMATS)[number], string> = {
  jpg: "JPEG",
  png: "PNG",
  webp: "WebP",
};

export function JobSampleSettings({
  job,
  preset,
  concept,
}: {
  job: TrainingJob;
  preset: TrainingPreset | undefined;
  concept: TrainingConcept | undefined;
}) {
  const r = useSettingRows(job, preset, concept);
  const { draft, set, num, toggle, choice, every, modelValue, facts } = r;
  const [prompts, setPrompts] = useState(job.job.settings.samplePrompts.join("\n"));
  return (
    <SettingsFieldset lock={r.lock}>
      <Section title="Samples" icon="image">
        {every(
          "sampleEvery",
          "sampleEveryUnit",
          "Every",
          "Pictures from the sample prompts every this many steps or epochs.",
        )}
        {num("sampleStartStep", "From step", "No samples before this step.", {
          fallback: modelValue("sample.sample_start_step", 0),
          min: 0,
          max: 200_000,
          step: 50,
        })}
        {toggle(
          "skipFirstSample",
          "Skip the first samples",
          "No samples before training starts.",
          modelValue("train.skip_first_sample", false),
        )}
        {toggle(
          "sampleOnStart",
          "Sample on every start",
          "Samples when Continue starts it again too, so changed prompts show at once.",
          modelValue("train.force_first_sample", false),
        )}
        {num("sampleWidth", "Width", "The samples' width.", {
          fallback: draft.resolution,
          min: 256,
          max: 4096,
          step: 64,
          unit: "px",
        })}
        {num("sampleHeight", "Height", "The samples' height.", {
          fallback: draft.resolution,
          min: 256,
          max: 4096,
          step: 64,
          unit: "px",
        })}
        {num("sampleSteps", "Sample steps", "Steps each sample picture takes.", {
          fallback: modelValue("sample.sample_steps", 30),
          min: 1,
          max: 150,
        })}
        {num("guidanceScale", "Guidance", "How closely the samples follow their prompt (CFG).", {
          fallback: modelValue("sample.guidance_scale", 4),
          min: 0,
          max: 30,
          step: 0.5,
        })}
        {facts.ddpm
          ? num(
              "guidanceRescale",
              "Guidance rescale",
              "Tones down the washed-out look strong guidance gives.",
              { fallback: modelValue("sample.guidance_rescale", 0), min: 0, max: 1, step: 0.05 },
            )
          : null}
        {num("sampleStrength", "LoRA strength", "The LoRA's strength in the samples.", {
          fallback: modelValue("sample.network_multiplier", 1),
          min: -4,
          max: 4,
          step: 0.05,
        })}
        {num("sampleSeed", "Seed", "The samples' seed, so they compare from save to save.", {
          fallback: modelValue("sample.seed", 42),
          min: 0,
          max: 2 ** 31 - 1,
        })}
        {toggle(
          "walkSeed",
          "Next seed per prompt",
          "Each prompt takes the next seed instead of the same one.",
          modelValue("sample.walk_seed", true),
        )}
        {choice(
          "sampleFormat",
          "Format",
          "The sample pictures' file format.",
          FORMAT_LABELS,
          modelValue("sample.format", "jpg"),
        )}
        <Row label="Negative prompt" tip="For every sample picture.">
          <TextField
            size="sm"
            value={draft.negativePrompt ?? modelValue("sample.neg", "")}
            onChange={(e) => set({ negativePrompt: e.target.value })}
            placeholder="None"
            aria-label="Negative prompt"
            className="w-44"
          />
        </Row>
        <div
          className="flex flex-col gap-1.5 px-3 py-2"
          title="One prompt a line; no prompts, no samples."
        >
          <span className="text-xs text-fg-2">Prompts</span>
          <TextArea
            value={prompts}
            rows={3}
            resizable={false}
            placeholder="One prompt a line; none turns sampling off"
            aria-label="Sample prompts"
            onChange={(e) => {
              setPrompts(e.target.value);
              set({
                samplePrompts: e.target.value
                  .split("\n")
                  .map((l) => l.trim())
                  .filter(Boolean)
                  .slice(0, 20),
              });
            }}
          />
        </div>
      </Section>
    </SettingsFieldset>
  );
}
