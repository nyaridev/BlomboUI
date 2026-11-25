/**
 * New training job (ADR-0023 §6): a name (its folder and its LoRA's name), the model preset,
 * a base model from the models folders, a trigger word, steps, and the dataset parts. Each
 * part becomes an empty `dataset/<name>_<repeats>/` folder to drop images and captions into.
 * The rest of the settings come from the preset.
 */
import { api } from "@client/lib/api";
import { queryClient, useLocalModels } from "@client/lib/queries";
import {
  Button,
  Dialog,
  Field,
  IconButton,
  NumberField,
  Select,
  TextField,
  toast,
} from "@client/ui";
import { JobName, PartName, type TrainingJob, type TrainingPreset } from "@shared/training";
import { useMemo, useState } from "react";

interface PartRow {
  key: number;
  name: string;
  repeats: number;
}

let nextKey = 0;

export function NewJobDialog({
  open,
  onClose,
  presets,
  onCreated,
}: {
  open: boolean;
  onClose: () => void;
  presets: TrainingPreset[];
  onCreated: (job: TrainingJob) => void;
}) {
  const [name, setName] = useState("");
  const [presetId, setPresetId] = useState(presets[0]?.id ?? "");
  const preset = presets.find((p) => p.id === presetId) ?? presets[0];
  const [base, setBase] = useState("");
  const [trigger, setTrigger] = useState("");
  const [steps, setSteps] = useState<number | null>(null);
  const [parts, setParts] = useState<PartRow[]>([{ key: ++nextKey, name: "", repeats: 10 }]);
  const [saving, setSaving] = useState(false);

  const models = useLocalModels(open).data?.models;
  const checkpoints = useMemo(
    () => (models ?? []).filter((m) => m.kind === "checkpoints"),
    [models],
  );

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
    !!preset && JobName.safeParse(name).success && !!base && partErrors.every((e) => !e) && !saving;

  const create = async () => {
    if (!preset || !ready) return;
    const [root, ...rest] = base.split("|");
    setSaving(true);
    try {
      const job = await api.createTrainingJob({
        name,
        preset: preset.id,
        baseModel: { kind: "local", root: root ?? "", id: rest.join("|") },
        triggerWord: trigger.trim(),
        parts: usedParts.map((p) => ({ name: p.name.trim(), repeats: p.repeats })),
        settings: steps ? { steps } : {},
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
      title="New training job"
      description="Makes a folder for the job in your training folder, with logs/, output/ and a dataset/ folder for each part."
      width={560}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button
            variant="primary"
            icon="plus"
            loading={saving}
            disabled={!ready}
            onClick={() => void create()}
          >
            Create job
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
              onChange={setPresetId}
              options={presets.map((p) => ({ value: p.id, label: p.label }))}
            />
          </Field>
          <Field label="Steps" hint={`${preset?.defaults.steps ?? ""} by default`}>
            <NumberField
              value={steps ?? preset?.defaults.steps ?? 1000}
              onChange={setSteps}
              min={10}
              max={200_000}
              step={10}
              label="Steps"
            />
          </Field>
        </div>
        <Field label="Base model" hint="A checkpoint from your models folders">
          <Select<string>
            value={base}
            onChange={setBase}
            placeholder={models ? "Pick a checkpoint" : "Loading models…"}
            options={checkpoints.map((m) => ({
              value: `${m.root}|${m.id}`,
              label: m.name,
              hint: m.baseModel ?? undefined,
            }))}
          />
        </Field>
        <Field label="Trigger word" hint="Goes into captions and sample prompts as [trigger]">
          {(id) => (
            <TextField
              id={id}
              value={trigger}
              onChange={(e) => setTrigger(e.target.value)}
              placeholder="mcstyle"
            />
          )}
        </Field>
        <Field
          label="Dataset parts"
          hint="Each part is a folder, dataset/<name>_<repeats>. A part with 100 repeats comes up twice as often as one with 50."
        >
          <div className="flex flex-col gap-2">
            {parts.map((p, i) => (
              <div key={p.key} className="flex items-center gap-2">
                <TextField
                  value={p.name}
                  onChange={(e) =>
                    setParts(
                      parts.map((x) =>
                        x.key === p.key ? { ...x, name: e.target.value.toLowerCase() } : x,
                      ),
                    )
                  }
                  placeholder={i === 0 ? "steve" : "alex"}
                  mono
                  invalid={!!partErrors[i]}
                  aria-label="Part name"
                  className="flex-1"
                />
                <NumberField
                  value={p.repeats}
                  onChange={(repeats) =>
                    setParts(parts.map((x) => (x.key === p.key ? { ...x, repeats } : x)))
                  }
                  min={1}
                  max={10_000}
                  label="Repeats"
                  unit="×"
                  className="w-32"
                />
                <IconButton
                  icon="x"
                  label="Remove part"
                  disabled={parts.length === 1}
                  onClick={() => setParts(parts.filter((x) => x.key !== p.key))}
                />
              </div>
            ))}
            <Button
              size="sm"
              variant="ghost"
              icon="plus"
              className="self-start"
              onClick={() => setParts([...parts, { key: ++nextKey, name: "", repeats: 10 }])}
            >
              Add a part
            </Button>
          </div>
        </Field>
      </div>
    </Dialog>
  );
}
