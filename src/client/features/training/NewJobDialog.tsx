/**
 * New training job (ADR-0023 §6): a name (its folder and its LoRA's name), the preset (one list:
 * each model on each of its VRAM tiers, "Krea 2 [16 GB]", then the user's saved presets, which
 * bring their model, tier, type and settings), the LoRA type (character, style, concept) and a
 * trigger word (required by some types). Everything else is set on the job: it starts from the
 * model's Hugging Face repo (its Model card picks files), trains as long as the preset says and
 * has no datasets and no samples yet.
 *
 * Clone (`cloneFrom`) starts from a job's settings under the next free `_vN` name; the server
 * keeps its base model for the same model and copies its dataset/ folders.
 */
import { api } from "@client/lib/api";
import { useLive } from "@client/lib/live";
import { queryClient, useSettingsPresets } from "@client/lib/queries";
import { Button, Dialog, Field, Segmented, Select, TextField, toast } from "@client/ui";
import {
  DEFAULT_CONCEPT,
  JobName,
  type JobSettings,
  nextVersionName,
  pickTier,
  presetChoices,
  type TrainingConcept,
  type TrainingJob,
  type TrainingPreset,
} from "@shared/training";
import { useState } from "react";

export function NewJobDialog({
  open,
  onClose,
  presets,
  concepts,
  onCreated,
  cloneFrom = null,
  taken = [],
}: {
  open: boolean;
  onClose: () => void;
  presets: TrainingPreset[];
  concepts: TrainingConcept[];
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
  // A training preset the user saved (SettingsPresetsDialog): its model, tier, type and settings.
  const savedPresets = useSettingsPresets().data ?? [];
  const [savedId, setSavedId] = useState("");
  const saved = savedPresets.find((p) => p.id === savedId);
  // A tier id the user picked, else the one the GPU's memory reaches (a clone keeps its source's).
  const vram = useLive((s) => s.stats?.gpu?.vramTotal ?? null);
  const [tierId, setTierId] = useState<string | null>(source?.tier ?? null);
  const tiers = preset?.tiers ?? [];
  const tier = tiers.find((t) => t.id === tierId) ?? pickTier(tiers, vram);
  const [conceptId, setConceptId] = useState(source?.concept ?? DEFAULT_CONCEPT);
  const concept = concepts.find((c) => c.id === conceptId);
  const [trigger, setTrigger] = useState(source?.triggerWord ?? "");
  const needsTrigger = !!concept?.triggerRequired && !trigger.trim();
  const [saving, setSaving] = useState(false);

  // The preset list: each model on each of its tiers, then the user's saved presets.
  const choices = presetChoices(presets);
  const pickPreset = (value: string) => {
    const mine = savedPresets.find((p) => `saved:${p.id}` === value);
    if (mine?.model) {
      setPresetId(mine.model);
      setTierId(mine.tier);
      if (mine.concept && concepts.some((c) => c.id === mine.concept)) setConceptId(mine.concept);
      setSavedId(mine.id);
    } else {
      const [id = "", tier = ""] = value.split(":");
      setPresetId(id);
      setTierId(tier || null);
      setSavedId("");
    }
  };

  const nameError =
    name && !JobName.safeParse(name).success
      ? JobName.safeParse(name).error?.issues[0]?.message
      : undefined;
  const ready = !!preset && JobName.safeParse(name).success && !needsTrigger && !saving;

  const create = async () => {
    if (!preset || !ready) return;
    // A clone keeps every setting of its source, its samples too (another model starts from its
    // defaults).
    let kept: Partial<JobSettings> = {};
    if (source && source.preset === preset.id) {
      const { resolution, ...others } = source.settings;
      kept = others;
      // Another tier brings its own resolution.
      if ((tier?.id ?? null) === source.tier) kept.resolution = resolution;
    }
    setSaving(true);
    try {
      const job = await api.createTrainingJob({
        name,
        preset: preset.id,
        concept: conceptId,
        triggerWord: trigger.trim(),
        tier: tier?.id,
        settings: saved?.settings ?? kept,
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
      width={480}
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
        <Field label="Name" error={nameError}>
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
        <Field label="Preset">
          <Select<string>
            label="Preset"
            value={saved ? `saved:${saved.id}` : `${preset?.id ?? ""}:${tier?.id ?? ""}`}
            onChange={pickPreset}
            options={[
              ...choices.map((c) => ({
                value: `${c.preset.id}:${c.tier?.id ?? ""}`,
                label: c.label,
                group: "Built-in",
              })),
              ...savedPresets.map((p) => ({
                value: `saved:${p.id}`,
                label: p.name,
                group: "Yours",
                disabled: !presets.some((m) => m.id === p.model),
              })),
            ]}
          />
        </Field>
        <Field label="Type">
          <Segmented<string>
            value={conceptId}
            onChange={setConceptId}
            options={concepts.map((c) => ({ value: c.id, label: c.label }))}
            label="Type"
            full
          />
        </Field>
        <Field label="Trigger word" hint={needsTrigger ? "Required" : undefined}>
          {(id) => (
            <TextField
              id={id}
              value={trigger}
              onChange={(e) => setTrigger(e.target.value)}
              placeholder="mcstyle"
            />
          )}
        </Field>
      </div>
    </Dialog>
  );
}
