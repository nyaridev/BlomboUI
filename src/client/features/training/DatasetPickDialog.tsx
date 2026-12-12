/**
 * Pick a library dataset: a gallery of their first pictures, searchable by name. Copy settings
 * (the dataset settings' last section) and a job's Add dataset take a click; with `confirm`, a
 * click only marks one and the footer's button picks it (a job's Replace, which can trash the
 * job's copy), beside the caller's `footer`.
 */
import { Icon } from "@client/icons/Icon";
import { cn } from "@client/lib/cn";
import { useTrainingDatasets } from "@client/lib/queries";
import { Button, Dialog, EmptyState, TextField } from "@client/ui";
import { datasetCounts } from "@shared/training";
import { type ReactNode, useEffect, useState } from "react";

export function DatasetPickDialog({
  open,
  title,
  exclude,
  confirm,
  footer,
  busy = false,
  onClose,
  onPick,
}: {
  open: boolean;
  title: string;
  /** Datasets left out of the gallery (any case). */
  exclude: string[];
  /** The footer button's label; without it, a click picks. */
  confirm?: string;
  /** Beside the footer's buttons (a confirm dialog's options). */
  footer?: ReactNode;
  busy?: boolean;
  onClose: () => void;
  onPick: (name: string) => void;
}) {
  const [query, setQuery] = useState("");
  const [marked, setMarked] = useState<string | null>(null);
  const datasets = useTrainingDatasets().data ?? [];
  const q = query.trim().toLowerCase();
  const out = new Set(exclude.map((n) => n.toLowerCase()));
  const others = datasets.filter((d) => !out.has(d.name.toLowerCase()));
  const shown = others
    .filter((d) => d.name.toLowerCase().includes(q))
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
  // Each opening starts unmarked.
  useEffect(() => {
    if (!open) setMarked(null);
  }, [open]);
  return (
    <Dialog
      open={open}
      onOpenChange={(o) => !o && onClose()}
      title={title}
      width={960}
      footer={
        confirm ? (
          <>
            <span className="mr-auto">{footer}</span>
            <Button variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            <Button
              variant="primary"
              disabled={!marked}
              loading={busy}
              onClick={() => marked && onPick(marked)}
            >
              {confirm}
            </Button>
          </>
        ) : (
          footer
        )
      }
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
                    disabled={busy}
                    onClick={() => (confirm ? setMarked(d.name) : onPick(d.name))}
                    onDoubleClick={() => confirm && onPick(d.name)}
                    aria-pressed={confirm ? marked === d.name : undefined}
                    className={cn(
                      "focus-ring flex w-full flex-col gap-1.5 rounded-lg p-1.5 text-left",
                      marked === d.name ? "bg-field ring-2 ring-accent" : "hover:bg-field",
                    )}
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
                      {datasetCounts(d)}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <EmptyState
              icon="search"
              title={
                others.length
                  ? "No datasets match"
                  : datasets.length
                    ? "No other datasets"
                    : "No datasets yet"
              }
              className="h-full"
            />
          )}
        </div>
      </div>
    </Dialog>
  );
}
