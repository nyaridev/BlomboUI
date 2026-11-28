/**
 * New training job (ADR-0023 §6): a name (its folder and its LoRA's name), the model preset,
 * a base model (files from the models folders, picked as cards, with a text encoder and VAE
 * where the preset takes them, or the preset's Hugging Face repo; Get base model downloads
 * them), the concept, a trigger word (required by some concepts), steps, and the dataset parts. A part is a library dataset, copied into
 * `dataset/<name>_<repeats>/` when the job first starts, or an empty folder of that name to drop
 * images and captions into. The rest of the settings come from the preset, the sample prompts
 * from the concept, unless a saved training preset is picked (Settings): then all of them.
 *
 * Clone (`cloneFrom`) starts from a job's settings under the next free `_vN` name, keeps its
 * base model unless another is picked, and copies its dataset/ folders instead of making parts.
 */
import { api } from "@client/lib/api";
import { useLive } from "@client/lib/live";
import { queryClient, useSettingsPresets } from "@client/lib/queries";
import {
  Button,
  Dialog,
  Field,
  IconButton,
  NumberField,
  Segmented,
  Select,
  TextField,
  toast,
} from "@client/ui";
import {
  type BaseModelPick,
  DEFAULT_CONCEPT,
  JobName,
  type JobSettings,
  type LocalFilePick,
  nextVersionName,
  PartName,
  pickTier,
  type TrainingConcept,
  type TrainingDataset,
  type TrainingJob,
  type TrainingPreset,
} from "@shared/training";
import { useState } from "react";
import { GetBaseModelDialog } from "./GetBaseModelDialog";
import { ModelField, type PickSpec } from "./ModelPicker";

interface PartRow {
  key: number;
  /** A library dataset's name, or EMPTY for an empty folder. */
  dataset: string;
  name: string;
  repeats: number;
}

let nextKey = 0;
/** No library dataset: an empty folder ("_" can't start a dataset's name). */
const EMPTY = "_empty";

/** Where the base model comes from: files picked here, the repo, or a clone's source's. */
type From = "files" | "hf" | "same";
type Role = "model" | "textEncoder" | "vae";

/** A card picker's kind and the preset's recommended file for a role. */
function specOf(preset: TrainingPreset, role: Role): PickSpec {
  const part = preset.parts.find((p) => p.to === "models" && p.role === role);
  const kind = role === "model" ? preset.pick.kind : role === "vae" ? "vae" : "text_encoders";
  return {
    kind,
    recommended: part?.to === "models" ? (part.name ?? part.file.split("/").at(-1) ?? null) : null,
    fits: role === "model" ? preset.baseModels : [],
  };
}

const fromFor = (preset: TrainingPreset | undefined, clonedPreset?: string): From =>
  preset?.id === clonedPreset ? "same" : preset?.sources.includes("local") ? "files" : "hf";

export function NewJobDialog({
  open,
  onClose,
  presets,
  concepts,
  datasets,
  onCreated,
  cloneFrom = null,
  taken = [],
}: {
  open: boolean;
  onClose: () => void;
  presets: TrainingPreset[];
  concepts: TrainingConcept[];
  /** The library, for the parts. */
  datasets: TrainingDataset[];
  onCreated: (job: TrainingJob) => void;
  /** Clone this job; mount the dialog with a `key` per source so the fields start from it. */
  cloneFrom?: TrainingJob | null;
  /** Every job's name, for the clone's next free version. */
  taken?: string[];
}) {
  const source = cloneFrom?.job;
  const [name, setName] = useState(() => (cloneFrom ? nextVersionName(cloneFrom.name, taken) : ""));
  const [presetId, setPresetId] = useState(source?.preset ?? presets[0]?.id ?? "");
  const preset = presets.find((p) => p.id === presetId) ?? presets[0];
  const hfRepo = preset?.sources.includes("hf") ? preset.hfRepo : null;
  const [from, setFrom] = useState<From>(() => fromFor(preset, source?.preset));
  const [files, setFiles] = useState<Record<Role, LocalFilePick | null>>({
    model: null,
    textEncoder: null,
    vae: null,
  });
  const [getting, setGetting] = useState(false);
  // A tier id the user picked, else the one the GPU's memory reaches (a clone keeps its source's).
  const vram = useLive((s) => s.stats?.gpu?.vramTotal ?? null);
  const [tierId, setTierId] = useState<string | null>(source?.tier ?? null);
  const tiers = preset?.tiers ?? [];
  const tier = tiers.find((t) => t.id === tierId) ?? pickTier(tiers, vram);
  const [conceptId, setConceptId] = useState(source?.concept ?? DEFAULT_CONCEPT);
  const concept = concepts.find((c) => c.id === conceptId);
  const [trigger, setTrigger] = useState(source?.triggerWord ?? "");
  const needsTrigger = !!concept?.triggerRequired && !trigger.trim();
  const [steps, setSteps] = useState<number | null>(source?.settings.steps ?? null);
  // A training preset the user saved (SettingsPresetsDialog): all of its settings.
  const savedPresets = useSettingsPresets().data ?? [];
  const [savedId, setSavedId] = useState("");
  const saved = savedPresets.find((p) => p.id === savedId);
  // None to start with: datasets can be added on the job too.
  const [parts, setParts] = useState<PartRow[]>([]);
  const editPart = (key: number, patch: Partial<PartRow>) =>
    setParts((rows) => rows.map((r) => (r.key === key ? { ...r, ...patch } : r)));
  const [saving, setSaving] = useState(false);

  const baseModel: BaseModelPick | undefined =
    from === "hf" && hfRepo
      ? { kind: "hf", repo: hfRepo }
      : from === "files" && files.model
        ? {
            kind: "local",
            ...files.model,
            textEncoder: files.textEncoder ?? undefined,
            vae: files.vae ?? undefined,
          }
        : undefined;
  const fromOptions = [
    ...(preset?.sources.includes("local")
      ? [{ value: "files" as const, label: "Your files" }]
      : []),
    ...(hfRepo ? [{ value: "hf" as const, label: "Hugging Face" }] : []),
    ...(source && source.preset === preset?.id
      ? [{ value: "same" as const, label: `Same as ${cloneFrom?.name}` }]
      : []),
  ];

  const nameError =
    name && !JobName.safeParse(name).success
      ? JobName.safeParse(name).error?.issues[0]?.message
      : undefined;
  const partErrors = parts.map((p) =>
    p.name && !PartName.safeParse(p.name).success
      ? "Use lowercase letters, digits, _, - and ."
      : undefined,
  );
  const usedParts = parts.filter((p) => p.name.trim());
  const ready =
    !!preset &&
    JobName.safeParse(name).success &&
    (from === "same" || !!baseModel) &&
    !needsTrigger &&
    partErrors.every((e) => !e) &&
    !saving;

  const create = async () => {
    if (!preset || !ready) return;
    // A clone keeps every setting of its source (another model starts from its defaults, and
    // another concept brings its own sample prompts).
    let kept: Partial<JobSettings> = {};
    if (source && source.preset === preset.id) {
      const { samplePrompts, resolution, ...others } = source.settings;
      kept = conceptId === source.concept ? { ...others, samplePrompts } : others;
      // Another tier brings its own resolution.
      if ((tier?.id ?? null) === source.tier) kept.resolution = resolution;
    }
    setSaving(true);
    try {
      const job = await api.createTrainingJob({
        name,
        preset: preset.id,
        concept: conceptId,
        baseModel,
        triggerWord: trigger.trim(),
        tier: tier?.id,
        parts: cloneFrom
          ? []
          : usedParts.map((p) => ({
              name: p.name.trim(),
              repeats: p.repeats,
              dataset: p.dataset === EMPTY ? undefined : p.dataset,
            })),
        settings: { ...(saved?.settings ?? kept), ...(steps ? { steps } : {}) },
        cloneOf: cloneFrom?.name,
      });
      await queryClient.invalidateQueries({ queryKey: ["training"] });
      onCreated(job);
      onClose();
    } catch (e) {
      toast((e as Error).message, "error");
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(o) => !o && onClose()}
      title={cloneFrom ? `Clone ${cloneFrom.name}` : "New training job"}
      description={
        cloneFrom
          ? "A new job with these settings and a copy of its dataset folders. Its LoRAs, samples and logs stay where they are."
          : "Makes a folder for the job in your training folder, with logs/, output/ and a dataset/ folder for each part."
      }
      width={560}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button
            variant="primary"
            icon={cloneFrom ? "duplicate" : "plus"}
            loading={saving}
            disabled={!ready}
            onClick={() => void create()}
          >
            {cloneFrom ? "Clone job" : "Create job"}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        <Field
          label="Name"
          hint="The folder's name and the LoRA's file name, like minecraft_style_k2_v1"
          error={nameError}
        >
          {(id) => (
            <TextField
              id={id}
              value={name}
              onChange={(e) => setName(e.target.value.toLowerCase().replace(/\s+/g, "_"))}
              placeholder="minecraft_style_k2_v1"
              mono
              invalid={!!nameError}
            />
          )}
        </Field>
        <div className="grid grid-cols-2 gap-3 max-lg:grid-cols-1">
          <Field label="Model">
            <Select<string>
              value={preset?.id ?? ""}
              onChange={(id) => {
                setPresetId(id);
                setTierId(id === source?.preset ? source.tier : null);
                // Files picked for another model don't fit this one.
                setFrom(
                  fromFor(
                    presets.find((p) => p.id === id),
                    source?.preset,
                  ),
                );
                setFiles({ model: null, textEncoder: null, vae: null });
              }}
              options={presets.map((p) => ({ value: p.id, label: p.label }))}
            />
          </Field>
          <Field label="Steps" hint={`${preset?.defaults.steps ?? ""} by default`}>
            <NumberField
              value={steps ?? saved?.settings.steps ?? preset?.defaults.steps ?? 1000}
              onChange={setSteps}
              min={10}
              max={200_000}
              step={10}
              label="Steps"
            />
          </Field>
        </div>
        {savedPresets.length ? (
          <Field label="Settings">
            <Select<string>
              label="Settings"
              value={savedId}
              onChange={setSavedId}
              options={[
                {
                  value: "",
                  label: cloneFrom ? `Same as ${cloneFrom.name}` : "The model's defaults",
                },
                ...savedPresets.map((p) => ({ value: p.id, label: p.name })),
              ]}
            />
          </Field>
        ) : null}
        {preset ? (
          <Field
            label="Base model"
            hint={
              from === "hf"
                ? `${hfRepo} from Hugging Face, downloaded on the job's first start`
                : from === "same"
                  ? source?.baseModel.kind === "local"
                    ? source.baseModel.path
                    : source?.baseModel.repo
                  : "Files from your models folders. Get base model downloads what's missing."
            }
            action={
              preset.parts.length ? (
                <Button size="sm" variant="ghost" icon="download" onClick={() => setGetting(true)}>
                  Get base model
                </Button>
              ) : null
            }
          >
            {fromOptions.length > 1 ? (
              <Segmented<From>
                value={from}
                onChange={setFrom}
                options={fromOptions}
                label="Base model from"
                full
              />
            ) : null}
          </Field>
        ) : null}
        {preset && from === "files" ? (
          <>
            <ModelField
              label={preset.pick.kind === "checkpoints" ? "Checkpoint" : "Diffusion model"}
              spec={specOf(preset, "model")}
              value={files.model}
              onChange={(model) => setFiles((f) => ({ ...f, model }))}
              placeholder="Pick a model"
            />
            {preset.pick.textEncoder ? (
              <ModelField
                label="Text encoder"
                hint="Optional: without one, ai-toolkit downloads its own"
                spec={specOf(preset, "textEncoder")}
                value={files.textEncoder}
                onChange={(textEncoder) => setFiles((f) => ({ ...f, textEncoder }))}
                placeholder="ai-toolkit's own"
                optional
              />
            ) : null}
            {preset.pick.vae ? (
              <ModelField
                label="VAE"
                hint="Optional: without one, ai-toolkit downloads its own"
                spec={specOf(preset, "vae")}
                value={files.vae}
                onChange={(vae) => setFiles((f) => ({ ...f, vae }))}
                placeholder="ai-toolkit's own"
                optional
              />
            ) : null}
          </>
        ) : null}
        {preset ? (
          <GetBaseModelDialog
            open={getting}
            onClose={() => setGetting(false)}
            preset={preset}
            onUse={(role, file) => {
              setFrom("files");
              setFiles((f) => ({ ...f, [role]: file }));
            }}
          />
        ) : null}
        {preset && tier ? (
          <Field
            label="GPU memory"
            hint={
              vram === null
                ? "Your GPU's memory isn't known yet, so the smallest is picked"
                : `Your GPU has ${Math.round(vram)} GB. A smaller size trains at a lower resolution, and may run slower`
            }
          >
            <Select<string>
              value={tier.id}
              onChange={setTierId}
              options={tiers.map((t) => ({
                value: t.id,
                label: t.label,
                hint: `${t.settings.resolution ?? preset.defaults.resolution} px`,
              }))}
            />
          </Field>
        ) : null}
        <Field label="Concept" hint={concept?.description}>
          <Segmented<string>
            value={conceptId}
            onChange={setConceptId}
            options={concepts.map((c) => ({ value: c.id, label: c.label }))}
            label="Concept"
            full
          />
        </Field>
        <Field
          label="Trigger word"
          hint={
            concept?.triggerRequired
              ? `${concept.label} LoRAs need one: the word that calls the LoRA up in a prompt`
              : "Optional: goes into captions and sample prompts as [trigger]"
          }
        >
          {(id) => (
            <TextField
              id={id}
              value={trigger}
              onChange={(e) => setTrigger(e.target.value)}
              placeholder="mcstyle"
            />
          )}
        </Field>
        {cloneFrom ? (
          <Field label="Dataset" hint="Copied from the job you clone">
            <ul className="flex flex-col gap-1 rounded-md bg-sunken px-3 py-2 font-mono text-xs text-fg-2">
              {cloneFrom.parts.length ? (
                cloneFrom.parts.map((p) => (
                  <li key={p.folder} className="flex justify-between gap-3">
                    <span>dataset/{p.folder}</span>
                    <span className="text-fg-3 tabular">
                      {p.dataset ? `from ${p.dataset} on the first start · ` : ""}
                      {p.images} image{p.images === 1 ? "" : "s"}
                    </span>
                  </li>
                ))
              ) : (
                <li className="text-fg-3">No dataset folders yet</li>
              )}
            </ul>
          </Field>
        ) : (
          <Field
            label="Datasets"
            hint="Optional: add them on the job later too. Each is a folder, dataset/<name>_<repeats>: a library dataset, copied in when the job starts, or an empty folder to fill in Explorer. A part with 100 repeats comes up twice as often as one with 50. A job trains only once it has images."
          >
            <div className="flex flex-col gap-2">
              {parts.map((p, i) => (
                <div key={p.key} className="flex flex-wrap items-center gap-2">
                  <Select<string>
                    value={p.dataset}
                    onChange={(dataset) =>
                      editPart(p.key, {
                        dataset,
                        // The part takes the dataset's name unless one was typed.
                        ...(!p.name || p.name === p.dataset
                          ? { name: dataset === EMPTY ? "" : dataset }
                          : {}),
                        // …and its repeats (its settings').
                        ...(datasets.find((d) => d.name === dataset)
                          ? {
                              repeats:
                                datasets.find((d) => d.name === dataset)?.repeats ?? p.repeats,
                            }
                          : {}),
                      })
                    }
                    options={[
                      { value: EMPTY, label: "Empty folder" },
                      ...datasets.map((d) => ({
                        value: d.name,
                        label: d.name,
                        hint: `${d.images} image${d.images === 1 ? "" : "s"}`,
                      })),
                    ]}
                    label="Dataset"
                    className="w-40 max-lg:w-full"
                  />
                  <TextField
                    value={p.name}
                    onChange={(e) => editPart(p.key, { name: e.target.value.toLowerCase() })}
                    placeholder={i === 0 ? "steve" : "alex"}
                    mono
                    invalid={!!partErrors[i]}
                    aria-label="Part name"
                    className="min-w-24 flex-1"
                  />
                  <NumberField
                    value={p.repeats}
                    onChange={(repeats) => editPart(p.key, { repeats })}
                    min={1}
                    max={10_000}
                    label="Repeats"
                    unit="×"
                    className="w-32"
                  />
                  <IconButton
                    icon="x"
                    label="Remove part"
                    onClick={() => setParts(parts.filter((x) => x.key !== p.key))}
                  />
                </div>
              ))}
              <Button
                size="sm"
                variant="ghost"
                icon="plus"
                className="self-start"
                onClick={() =>
                  setParts([...parts, { key: ++nextKey, dataset: EMPTY, name: "", repeats: 10 }])
                }
              >
                Add a dataset
              </Button>
            </div>
          </Field>
        )}
      </div>
    </Dialog>
  );
}
