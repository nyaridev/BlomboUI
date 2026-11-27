/**
 * A dataset's Removed view: the images moved out of it, each with its caption, newest first,
 * kept in the profile's trash until they're put back or cleared (services/training/datasets.ts).
 * Put back returns one under a free name; Clear removed deletes them all for good, after asking.
 */
import { api } from "@client/lib/api";
import { useDatasetRemoved } from "@client/lib/queries";
import { Button, Dialog, EmptyState, Spinner, toast } from "@client/ui";
import type { RemovedDatasetImage } from "@shared/training";
import { useState } from "react";
import { refreshDatasets } from "./datasetActions";

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

function removedAgo(at: number): string {
  const s = (Date.now() - at) / 1000;
  if (s < 60) return "Removed just now";
  if (s < 3600) return `Removed ${Math.round(s / 60)} min ago`;
  if (s < 86400) return `Removed ${Math.round(s / 3600)} h ago`;
  return `Removed ${new Date(at).toLocaleDateString()}`;
}

/** Put removed images back, one after another; says how it went. */
export async function restoreRemoved(name: string, ids: string[]): Promise<void> {
  let back = 0;
  let firstFailure = "";
  for (const id of ids) {
    try {
      await api.restoreDatasetImage(name, id);
      back++;
    } catch (e) {
      firstFailure ||= (e as Error).message;
    }
  }
  await refreshDatasets();
  const summary = `Put ${plural(back, "image")} back.`;
  if (firstFailure) toast(`${summary} ${firstFailure}`, "error");
  else toast(summary, "success");
}

export function RemovedView({ name }: { name: string }) {
  const removed = useDatasetRemoved(name);
  const [busy, setBusy] = useState<string | null>(null);
  const [clearing, setClearing] = useState(false);
  const items = removed.data ?? [];

  const putBack = async (what: string, ids: string[]) => {
    setBusy(what);
    await restoreRemoved(name, ids);
    setBusy(null);
  };
  const clear = async () => {
    setBusy("clear");
    try {
      const { deleted } = await api.clearDatasetRemoved(name);
      toast(`Deleted ${plural(deleted, "image")} for good.`, "success");
    } catch (e) {
      toast((e as Error).message, "error");
    }
    await refreshDatasets();
    setBusy(null);
    setClearing(false);
  };

  if (removed.isLoading)
    return (
      <div className="grid min-h-0 flex-1 place-items-center">
        <Spinner size={20} />
      </div>
    );
  if (!items.length)
    return (
      <div className="grid min-h-0 flex-1 place-items-center">
        <EmptyState
          icon="trash"
          title="Nothing removed"
          text="Images you remove from this dataset wait here with their captions, so you can put them back."
        />
      </div>
    );

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-xs text-fg-3">
          {plural(items.length, "removed image")}, newest first
        </span>
        <span className="ml-auto flex gap-2">
          <Button
            size="sm"
            variant="ghost"
            icon="undo"
            loading={busy === "all"}
            disabled={busy !== null}
            onClick={() =>
              void putBack(
                "all",
                items.map((i) => i.id),
              )
            }
          >
            Put all back
          </Button>
          <Button
            size="sm"
            variant="ghost"
            icon="trash"
            disabled={busy !== null}
            onClick={() => setClearing(true)}
          >
            Clear removed
          </Button>
        </span>
      </div>
      <ul className="scroll-quiet grid min-h-0 flex-1 auto-rows-min grid-cols-[repeat(auto-fill,minmax(10rem,1fr))] gap-3 overflow-auto pr-1 max-lg:grid-cols-[repeat(auto-fill,minmax(8rem,1fr))] max-lg:gap-2">
        {items.map((item) => (
          <Tile
            key={item.id}
            item={item}
            busy={busy === item.id}
            disabled={busy !== null}
            onPutBack={() => void putBack(item.id, [item.id])}
          />
        ))}
      </ul>

      <Dialog
        open={clearing}
        onOpenChange={(o) => !o && busy !== "clear" && setClearing(false)}
        title={`Delete ${plural(items.length, "removed image")} for good?`}
        width={440}
        footer={
          <>
            <Button variant="ghost" disabled={busy === "clear"} onClick={() => setClearing(false)}>
              Cancel
            </Button>
            <Button
              variant="danger"
              icon="trash"
              loading={busy === "clear"}
              onClick={() => void clear()}
            >
              Delete for good
            </Button>
          </>
        }
      >
        <p className="text-sm text-fg-2">
          They and their captions are deleted from the profile's trash and can't be put back. The
          dataset's images stay as they are.
        </p>
      </Dialog>
    </div>
  );
}

function Tile({
  item,
  busy,
  disabled,
  onPutBack,
}: {
  item: RemovedDatasetImage;
  busy: boolean;
  disabled: boolean;
  onPutBack: () => void;
}) {
  return (
    <li className="flex flex-col gap-1.5 [contain-intrinsic-size:auto_16rem] [content-visibility:auto]">
      <div className="aspect-square overflow-hidden rounded-md bg-sunken">
        <img
          src={item.thumb}
          alt=""
          loading="lazy"
          draggable={false}
          className="size-full object-contain"
        />
      </div>
      <span className="truncate font-mono text-xs text-fg" title={item.file}>
        {item.file}
      </span>
      <span className="text-2xs text-fg-3">{removedAgo(item.removedAt)}</span>
      {item.caption?.trim() ? (
        <span className="line-clamp-2 text-2xs text-fg-2" title={item.caption}>
          {item.caption}
        </span>
      ) : (
        <span className="text-2xs text-fg-4">No caption</span>
      )}
      <Button
        size="sm"
        variant="secondary"
        icon="undo"
        loading={busy}
        disabled={disabled}
        onClick={onPutBack}
        className="mt-0.5"
      >
        Put back
      </Button>
    </li>
  );
}
