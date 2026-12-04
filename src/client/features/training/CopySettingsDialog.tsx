/**
 * Copy settings from another dataset (the dataset settings' last section): the other datasets as
 * a gallery of their first pictures, searchable by name; clicking one copies its settings.
 */
import { Icon } from "@client/icons/Icon";
import { useTrainingDatasets } from "@client/lib/queries";
import { Dialog, EmptyState, TextField } from "@client/ui";
import { useState } from "react";

export function CopySettingsDialog({
  open,
  current,
  onClose,
  onPick,
}: {
  open: boolean;
  /** The dataset copying, left out of the gallery. */
  current: string;
  onClose: () => void;
  onPick: (name: string) => void;
}) {
  const [query, setQuery] = useState("");
  const datasets = useTrainingDatasets().data ?? [];
  const q = query.trim().toLowerCase();
  const others = datasets.filter((d) => d.name !== current);
  const shown = others
    .filter((d) => d.name.toLowerCase().includes(q))
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
  return (
    <Dialog
      open={open}
      onOpenChange={(o) => !o && onClose()}
      title="Copy settings from a dataset"
      width={960}
    >
      <div className="flex flex-col gap-3">
        <TextField
          icon="search"
          size="sm"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onClear={() => setQuery("")}
          placeholder="Search datasets"
          className="w-64 max-lg:w-full"
        />
        <div className="scroll-quiet -mr-2 h-[min(60svh,640px)] min-h-[320px] overflow-y-auto pr-2">
          {shown.length ? (
            <ul className="grid grid-cols-[repeat(auto-fill,minmax(9rem,1fr))] gap-2">
              {shown.map((d) => (
                <li key={d.name}>
                  <button
                    type="button"
                    onClick={() => onPick(d.name)}
                    className="focus-ring flex w-full flex-col gap-1.5 rounded-lg p-1.5 text-left hover:bg-field"
                  >
                    {d.cover ? (
                      <img
                        src={d.cover}
                        alt=""
                        loading="lazy"
                        draggable={false}
                        className="aspect-square w-full rounded-md bg-sunken object-cover"
                      />
                    ) : (
                      <span className="grid aspect-square w-full place-items-center rounded-md border border-dashed border-line text-fg-4">
                        <Icon name="image" size={20} />
                      </span>
                    )}
                    <span className="truncate px-0.5 font-mono text-xs text-fg">{d.name}</span>
                    <span className="-mt-1 px-0.5 text-2xs text-fg-3 tabular">
                      {d.images
                        ? `${d.images} image${d.images === 1 ? "" : "s"} · ${d.repeats} repeats`
                        : "No images yet"}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <EmptyState
              icon="search"
              title={others.length ? "No datasets match" : "No other datasets"}
              className="h-full"
            />
          )}
        </div>
      </div>
    </Dialog>
  );
}
