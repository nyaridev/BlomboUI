/**
 * A dataset's Removed view: the images moved out of it, each with its caption, newest first,
 * kept in the profile's trash until they're put back or cleared (services/training/datasets.ts).
 * Put back returns one under a free name; Clear removed deletes them all for good, after asking.
 * Tiles are picked as in the grid (DatasetPicks.tsx: Ctrl / Shift + click, Ctrl+A, Esc), and a
 * floating bar puts the picked ones back together.
 */
import { Icon } from "@client/icons/Icon";
import { api } from "@client/lib/api";
import { cn } from "@client/lib/cn";
import { useDatasetRemoved } from "@client/lib/queries";
import { Button, Dialog, EmptyState, FloatingBar, Spinner, toast } from "@client/ui";
import type { RemovedDatasetImage } from "@shared/training";
import { type MouseEvent, useEffect, useMemo, useState } from "react";
import { NO_PICKS, type Picks, pickClick } from "./DatasetPicks";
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
  const order = useMemo(() => (removed.data ?? []).map((i) => i.id), [removed.data]);
  const [allPicks, setPicks] = useState<Picks>(NO_PICKS);
  // Only the picked ones still here (one put back on its own drops out).
  const picks = useMemo(() => {
    const here = new Set(order);
    const ids = [...allPicks.ids].filter((id) => here.has(id));
    return ids.length === allPicks.ids.size ? allPicks : { ...allPicks, ids: new Set(ids) };
  }, [allPicks, order]);
  const count = picks.ids.size;
  const pickAll = () => setPicks({ ids: new Set(order), anchor: order.at(-1) ?? null });

  const latest = { count, pickAll };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (e.defaultPrevented || t?.closest("input, textarea, [contenteditable=true]")) return;
      if (e.key === "a" && (e.ctrlKey || e.metaKey)) {
        e.preventDefault();
        latest.pickAll();
      } else if (e.key === "Escape" && latest.count) {
        e.preventDefault();
        setPicks(NO_PICKS);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  const putBack = async (what: string, ids: string[]) => {
    setBusy(what);
    await restoreRemoved(name, ids);
    setBusy(null);
    setPicks(NO_PICKS);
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
        <EmptyState icon="trash" title="Nothing removed" />
      </div>
    );

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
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
      {/* Padded for a picked tile's ring, which the scroller would clip. */}
      <ul className="scroll-quiet grid min-h-0 flex-1 auto-rows-min grid-cols-[repeat(auto-fill,minmax(10rem,1fr))] gap-3 overflow-auto p-1 select-none max-lg:grid-cols-[repeat(auto-fill,minmax(8rem,1fr))] max-lg:gap-2">
        {items.map((item) => (
          <Tile
            key={item.id}
            item={item}
            picked={picks.ids.has(item.id)}
            busy={busy === item.id}
            disabled={busy !== null}
            onClick={(e) => {
              const next = pickClick(picks, item.id, e, order);
              if (next) setPicks(next);
            }}
            onPutBack={() => void putBack(item.id, [item.id])}
          />
        ))}
      </ul>

      {count ? (
        <FloatingBar>
          <span className="text-sm whitespace-nowrap text-fg tabular">
            {plural(count, "image")} picked
          </span>
          <span className="ml-2 flex items-center gap-1.5">
            {count < order.length ? (
              <Button size="sm" variant="ghost" disabled={busy !== null} onClick={pickAll}>
                Select all {order.length}
              </Button>
            ) : null}
            <Button
              size="sm"
              variant="ghost"
              disabled={busy !== null}
              onClick={() => setPicks(NO_PICKS)}
            >
              Clear
            </Button>
            <Button
              size="sm"
              variant="secondary"
              icon="undo"
              loading={busy === "picked"}
              disabled={busy !== null}
              onClick={() =>
                void putBack(
                  "picked",
                  order.filter((id) => picks.ids.has(id)),
                )
              }
            >
              Put back
            </Button>
          </span>
        </FloatingBar>
      ) : null}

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
  picked,
  busy,
  disabled,
  onClick,
  onPutBack,
}: {
  item: RemovedDatasetImage;
  picked: boolean;
  busy: boolean;
  disabled: boolean;
  /** Picks it with Ctrl / Shift, or plainly once any are picked (`pickClick`). */
  onClick: (e: MouseEvent) => void;
  onPutBack: () => void;
}) {
  return (
    // Room inside for the picked ring (content-visibility clips what's outside), not taken from the grid.
    <li className="-m-1 flex flex-col gap-1.5 p-1 [contain-intrinsic-size:auto_16rem] [content-visibility:auto]">
      <button
        type="button"
        onClick={onClick}
        aria-label={`Pick ${item.file}`}
        aria-pressed={picked}
        className={cn(
          "relative block aspect-square overflow-hidden rounded-md bg-sunken focus-ring",
          picked && "ring-2 ring-accent ring-offset-2 ring-offset-bg",
        )}
      >
        <img
          src={item.thumb}
          alt=""
          loading="lazy"
          draggable={false}
          className="size-full object-contain"
        />
        {picked ? (
          <span className="absolute top-1.5 left-1.5 grid size-5 place-items-center rounded-full bg-accent text-on-accent shadow-pop">
            <Icon name="check" size={13} />
          </span>
        ) : null}
      </button>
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
