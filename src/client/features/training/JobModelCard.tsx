/**
 * A job's Model card, first in its settings (ADR-0023 → Update (26)): what it trains, as rows like
 * the other cards. Model lists each model on each of its GPU memory tiers, as New job does; another
 * model, tier or type replaces the settings with that preset's (the samples stay), after any
 * settings save still waiting (`flushSaves`). Base model is a file from the models folders, or the
 * model's Hugging Face repo, which a new job and a new model start from; Get base model
 * (GetBaseModelDialog) downloads the model's files and uses the ones that are here. A file takes
 * a text encoder and a VAE from the models folders where the model has them, else ai-toolkit's
 * own. A job that has trained keeps all of it (its checkpoints belong to the model); its trigger
 * word can still change.
 */
import { api } from "@client/lib/api";
import { queryClient, useTrainingOverview } from "@client/lib/queries";
import { Button, IconButton, Select, TextField, toast } from "@client/ui";
import {
  type JobModelBody,
  presetChoices,
  type TrainingConcept,
  type TrainingJob,
  type TrainingPreset,
} from "@shared/training";
import { type KeyboardEvent, useState } from "react";
import { Row, Section } from "./DatasetSettings";
import { GetBaseModelDialog } from "./GetBaseModelDialog";
import { flushSaves } from "./jobSettingRows";
import { ModelPicker, type Role, specOf } from "./ModelPicker";

/** What a file picker is called, by the role it picks for. */
const PICKS: Record<Exclude<Role, "model">, string> = { textEncoder: "Text encoder", vae: "VAE" };

const TRAINED = "Fixed once the job has trained: clone it to train another model";

export function JobModelCard({
  job,
  preset,
  concept,
  onSwapped,
}: {
  job: TrainingJob;
  preset: TrainingPreset | undefined;
  concept: TrainingConcept | undefined;
  /** The settings were replaced: the form starts over from them. */
  onSwapped: () => void;
}) {
  const overview = useTrainingOverview().data;
  const presets = overview?.presets ?? [];
  const concepts = overview?.concepts ?? [];
  const { baseModel, status } = job.job;
  const lock =
    status === "running" || status === "queued"
      ? "Stop it first"
      : status === "done"
        ? "The job is done"
        : job.job.startedAt
          ? TRAINED
          : null;
  const [busy, setBusy] = useState(false);
  const [picking, setPicking] = useState<Role | null>(null);
  const [getting, setGetting] = useState(false);

  const swap = async (patch: Partial<JobModelBody>) => {
    setBusy(true);
    try {
      // A save still waiting would put the old model's settings back.
      await flushSaves(job.name);
      await api.setJobModel(job.name, {
        preset: job.job.preset,
        tier: job.job.tier,
        concept: job.job.concept,
        ...patch,
      });
      await queryClient.invalidateQueries({ queryKey: ["training"] });
      onSwapped();
    } catch (e) {
      toast((e as Error).message, "error");
    } finally {
      setBusy(false);
    }
  };

  const choices = presetChoices(presets);
  const current = choices.find(
    (c) => c.preset.id === job.job.preset && (c.tier?.id ?? null) === job.job.tier,
  );
  const hfRepo = preset?.sources.includes("hf") ? preset.hfRepo : null;
  const local = baseModel.kind === "local" ? baseModel : null;

  return (
    <Section title="Model" icon="layers">
      <Row label="Model" tip={lock ?? "What it trains. Another one brings its settings."}>
        <Select<string>
          size="sm"
          label="Model"
          value={current?.id ?? job.job.preset}
          options={
            current
              ? choices.map((c) => ({ value: c.id, label: c.label }))
              : [{ value: job.job.preset, label: preset?.label ?? job.job.preset }]
          }
          disabled={!!lock || busy}
          onChange={(id) => {
            const c = choices.find((x) => x.id === id);
            if (c) void swap({ preset: c.preset.id, tier: c.tier?.id ?? null });
          }}
          className="w-52"
        />
      </Row>
      <Row label="Type" tip={lock ?? "What the LoRA learns. Another one brings its settings."}>
        <Select<string>
          size="sm"
          label="Type"
          value={job.job.concept}
          options={concepts.map((c) => ({ value: c.id, label: c.label }))}
          disabled={!!lock || busy}
          onChange={(id) => void swap({ concept: id })}
          className="w-52"
        />
      </Row>
      <Row label="Base model" tip={lock ?? (local?.path || hfRepo || "")}>
        <span className="flex min-w-0 items-center gap-1">
          {preset?.parts.length ? (
            <IconButton
              icon="download"
              size="xs"
              label="Get base model"
              onClick={() => setGetting(true)}
            />
          ) : null}
          {local && hfRepo ? (
            <IconButton
              icon="globe"
              size="xs"
              label={`Use ${hfRepo} from Hugging Face`}
              disabled={!!lock || busy}
              onClick={() => void swap({ baseModel: { kind: "hf", repo: hfRepo } })}
            />
          ) : null}
          <Button
            size="sm"
            variant="secondary"
            disabled={!!lock || busy || !preset?.sources.includes("local")}
            onClick={() => setPicking("model")}
            className="w-52 justify-start font-mono text-xs"
          >
            <span className="truncate">
              {local ? fileName(local.path) : baseModel.kind === "hf" ? baseModel.repo : ""}
            </span>
          </Button>
        </span>
      </Row>
      {local
        ? (["textEncoder", "vae"] as const).map((role) =>
            preset?.pick[role] ? (
              <Row key={role} label={PICKS[role]} tip={lock ?? local[role] ?? ""}>
                <span className="flex min-w-0 items-center gap-1">
                  {local[role] ? (
                    <IconButton
                      icon="x"
                      size="xs"
                      label={`Use ai-toolkit's own ${PICKS[role].toLowerCase()}`}
                      disabled={!!lock || busy}
                      onClick={() => void swap({ [role]: null })}
                    />
                  ) : null}
                  <Button
                    size="sm"
                    variant="secondary"
                    disabled={!!lock || busy}
                    onClick={() => setPicking(role)}
                    className="w-52 justify-start font-mono text-xs"
                  >
                    <span className="truncate">
                      {local[role] ? fileName(local[role]) : "ai-toolkit's own"}
                    </span>
                  </Button>
                </span>
              </Row>
            ) : null,
          )
        : null}
      <Row label="Trigger word" tip={concept?.triggerRequired ? "Required for this type" : ""}>
        <TriggerField
          job={job}
          lock={status === "running" || status === "queued" || status === "done"}
          required={!!concept?.triggerRequired}
        />
      </Row>
      {job.job.trainer ? (
        <Row label="Trained with" tip="">
          <span className="text-xs text-fg-2">ai-toolkit {job.job.trainer.version}</span>
        </Row>
      ) : null}
      {preset ? (
        <ModelPicker
          open={picking !== null}
          onClose={() => setPicking(null)}
          title={
            picking && picking !== "model"
              ? PICKS[picking]
              : preset.pick.kind === "checkpoints"
                ? "Checkpoint"
                : "Diffusion model"
          }
          spec={specOf(preset, picking ?? "model")}
          value={null}
          onPick={(m) => {
            const file = { root: m.root, id: m.id };
            setPicking(null);
            void swap(
              picking && picking !== "model"
                ? { [picking]: file }
                : { baseModel: { kind: "local", ...file } },
            );
          }}
        />
      ) : null}
      {preset ? (
        <GetBaseModelDialog
          open={getting}
          onClose={() => setGetting(false)}
          preset={preset}
          onUse={
            lock || busy
              ? undefined
              : ({ model, textEncoder, vae }) => {
                  setGetting(false);
                  // One change: the model with the text encoder and VAE found beside it.
                  void swap(
                    model
                      ? { baseModel: { kind: "local", ...model, textEncoder, vae } }
                      : { textEncoder, vae },
                  );
                }
          }
        />
      ) : null}
    </Section>
  );
}

/** "model.safetensors" from a path (either slash). */
const fileName = (p: string) => p.split(/[\\/]/).pop() ?? p;

/** The job's one trigger word, for every dataset; saved when the field is left or on Enter. */
function TriggerField({
  job,
  lock,
  required,
}: {
  job: TrainingJob;
  lock: boolean;
  required: boolean;
}) {
  const saved = job.job.triggerWord;
  const [text, setText] = useState(saved);
  const [shown, setShown] = useState(saved);
  // A change from elsewhere (another window, a clone's reload) replaces what's typed.
  if (saved !== shown) {
    setShown(saved);
    setText(saved);
  }
  const commit = () => {
    const word = text.trim();
    if (word === saved) return setText(saved);
    void api
      .setJobTrigger(job.name, word)
      .then(() => queryClient.invalidateQueries({ queryKey: ["training"] }))
      .catch((e: Error) => {
        toast(e.message, "error");
        setText(saved);
      });
  };
  return (
    <TextField
      size="sm"
      value={text}
      maxLength={80}
      disabled={lock}
      invalid={required && !text.trim()}
      placeholder={required ? "Required" : "None"}
      aria-label="Trigger word"
      className="w-52"
      onChange={(e) => setText(e.target.value)}
      onBlur={commit}
      onKeyDown={(e: KeyboardEvent<HTMLInputElement>) => {
        if (e.key === "Enter") e.currentTarget.blur();
        if (e.key === "Escape") setText(saved);
      }}
    />
  );
}
