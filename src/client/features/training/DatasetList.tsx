/**
 * The Training tab's dataset library (ADR-0023 §6), in its side column: each dataset with its
 * first image, image count and captioned count (right-click: the dataset's actions), and New
 * dataset, which makes an empty one in the main training folder's _datasets/.
 */
import { Icon } from "@client/icons/Icon";
import { api } from "@client/lib/api";
import { cn } from "@client/lib/cn";
import { qk, queryClient } from "@client/lib/queries";
import { useSession } from "@client/lib/session";
import {
  Button,
  Dialog,
  Field,
  type MenuEntry,
  openContextMenu,
  TextField,
  toast,
} from "@client/ui";
import { DatasetName, type TrainingDataset } from "@shared/training";
import { useState } from "react";
import { DeleteDatasetDialog, revealDataset, useDatasetBatch } from "./datasetActions";

export function DatasetList({
  datasets,
  picked,
  onPick,
}: {
  datasets: TrainingDataset[];
  picked: string | null;
  onPick: (name: string) => void;
}) {
  const [creating, setCreating] = useState(false);
  const [deleting, setDeleting] = useState<TrainingDataset | null>(null);
  const batch = useDatasetBatch();
  const menu = (d: TrainingDataset): MenuEntry[] => [
    {
      id: "caption",
      label: "Auto caption",
      icon: "text",
      disabled: !d.images,
      onSelect: () => void batch(d.name, "caption"),
    },
    {
      id: "prep",
      label: "Dataset prep",
      icon: "layers",
      disabled: !d.images,
      onSelect: () => void batch(d.name, "dataset-prep"),
    },
    {
      id: "reveal",
      label: "Open folder",
      icon: "folder-open",
      onSelect: () => revealDataset(d.name),
    },
    { type: "separator", id: "sep" },
    {
      id: "delete",
      label: "Delete…",
      icon: "trash",
      tone: "danger",
      onSelect: () => setDeleting(d),
    },
  ];
  return (
    <>
      <Button variant="primary" icon="plus" onClick={() => setCreating(true)}>
        New dataset
      </Button>
      <ul className="flex min-h-0 flex-col gap-0.5 overflow-auto">
        {datasets.map((d) => (
          <li key={d.name} onContextMenu={(e) => openContextMenu(e, menu(d))}>
            <button
              type="button"
              onClick={() => onPick(d.name)}
              aria-current={d.name === picked ? "true" : undefined}
              className={cn(
                "focus-ring flex w-full items-center gap-2.5 rounded-md px-2 py-2 text-left",
                d.name === picked ? "bg-field" : "hover:bg-field/60",
              )}
            >
              {d.cover ? (
                <img
                  src={d.cover}
                  alt=""
                  loading="lazy"
                  className="size-10 shrink-0 rounded-sm bg-sunken object-cover"
                />
              ) : (
                <span className="grid size-10 shrink-0 place-items-center rounded-sm bg-sunken text-fg-4">
                  <Icon name="image" size={16} />
                </span>
              )}
              <span className="flex min-w-0 flex-1 flex-col gap-1">
                <span className="truncate font-mono text-sm text-fg">{d.name}</span>
                <span className="text-2xs text-fg-3 tabular">
                  {d.images} image{d.images === 1 ? "" : "s"} · {d.captioned} captioned
                </span>
              </span>
            </button>
          </li>
        ))}
      </ul>
      {creating ? (
        <NewDatasetDialog
          taken={datasets.map((d) => d.name)}
          onClose={() => setCreating(false)}
          onCreated={onPick}
        />
      ) : null}
      {deleting ? (
        <DeleteDatasetDialog
          open
          name={deleting.name}
          images={deleting.images}
          onClose={() => setDeleting(null)}
        />
      ) : null}
    </>
  );
}

function NewDatasetDialog({
  taken,
  onClose,
  onCreated,
}: {
  taken: string[];
  onClose: () => void;
  onCreated: (name: string) => void;
}) {
  const profileId = useSession((s) => s.profileId);
  const [name, setName] = useState("");
  const [saving, setSaving] = useState(false);
  // A space typed after a word is a "_" a name can't end with yet: it's dropped, not an error.
  const clean = name.replace(/_+$/, "");
  const parsed = DatasetName.safeParse(clean);
  const error =
    clean && !parsed.success
      ? parsed.error.issues[0]?.message
      : taken.includes(clean)
        ? "There's already a dataset with that name"
        : undefined;
  const create = async () => {
    if (!parsed.success || error) return;
    setSaving(true);
    try {
      await api.createTrainingDataset(clean);
      await queryClient.invalidateQueries({ queryKey: qk.trainingDatasets(profileId) });
      onCreated(clean);
      onClose();
    } catch (e) {
      toast((e as Error).message, "error");
    } finally {
      setSaving(false);
    }
  };
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title="New dataset"
      width={460}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button
            variant="primary"
            icon="plus"
            loading={saving}
            disabled={!parsed.success || !!error}
            onClick={() => void create()}
          >
            Create dataset
          </Button>
        </>
      }
    >
      <Field label="Name" error={error}>
        {(id) => (
          <TextField
            id={id}
            value={name}
            onChange={(e) =>
              setName(e.target.value.toLowerCase().replace(/\s+/g, "_").replace(/_{2,}/g, "_"))
            }
            onKeyDown={(e) => e.key === "Enter" && void create()}
            placeholder="my_dataset"
            mono
            autoFocus
            invalid={!!error}
          />
        )}
      </Field>
    </Dialog>
  );
}
