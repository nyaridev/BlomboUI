/**
 * Picking several of a dataset's images in its grid, as the gallery does (its `clicked`): Ctrl
 * (⌘) + click adds or removes one, Shift + click takes a range, and while any are picked a plain
 * click picks too. A floating bar says how many and moves them to Removed with their captions,
 * after asking. Keys while the grid shows: Ctrl+A picks all shown, Esc clears, Delete asks.
 */
import { clicked } from "@client/features/gallery/selection";
import { api } from "@client/lib/api";
import { Button, Dialog, FloatingBar, toast } from "@client/ui";
import { type MouseEvent, useEffect, useState } from "react";
import { draftKey, setDraft } from "./captions";
import { refreshDatasets } from "./datasetActions";

export interface Picks {
  ids: ReadonlySet<string>;
  /** The last one clicked: where a Shift + click range starts. */
  anchor: string | null;
}
export const NO_PICKS: Picks = { ids: new Set(), anchor: null };

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

/** What a click on `file` picks, or null when it should open the image instead. */
export function pickClick(
  picks: Picks,
  file: string,
  e: MouseEvent,
  order: string[],
): Picks | null {
  const toggle = e.ctrlKey || e.metaKey;
  const shift = e.shiftKey;
  if (!toggle && !shift && !picks.ids.size) return null;
  return { ids: clicked(picks.ids, picks.anchor, file, { shift, toggle }, order), anchor: file };
}

export function PickedBar({
  name,
  picks,
  shown,
  active,
  onPicks,
}: {
  name: string;
  /** Only the ones still in the dataset (the caller drops the gone ones). */
  picks: Picks;
  /** The files shown, in order: what Ctrl+A and Select all take. */
  shown: string[];
  /** The grid is on screen. */
  active: boolean;
  onPicks: (picks: Picks) => void;
}) {
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const count = picks.ids.size;

  const remove = async () => {
    setBusy(true);
    let moved = 0;
    let firstFailure = "";
    for (const file of picks.ids) {
      try {
        await api.deleteDatasetImage(name, file);
        setDraft(draftKey(name, file), null);
        moved++;
      } catch (e) {
        firstFailure ||= `${file}: ${(e as Error).message}`;
      }
    }
    setBusy(false);
    setAsking(false);
    onPicks(NO_PICKS);
    await refreshDatasets();
    const summary = `Moved ${plural(moved, "image")} to Removed.`;
    if (firstFailure) toast(`${summary} Some didn't move: ${firstFailure}`, "error");
    else toast(summary, "success");
  };

  const latest = { shown, count, onPicks };
  useEffect(() => {
    if (!active) return;
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (e.defaultPrevented || t?.closest("input, textarea, [contenteditable=true]")) return;
      if (e.key === "a" && (e.ctrlKey || e.metaKey)) {
        e.preventDefault();
        latest.onPicks({ ids: new Set(latest.shown), anchor: latest.shown.at(-1) ?? null });
      } else if (e.key === "Escape" && latest.count) {
        e.preventDefault();
        latest.onPicks(NO_PICKS);
      } else if (e.key === "Delete" && latest.count) {
        e.preventDefault();
        setAsking(true);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  return (
    <>
      {active && count ? (
        <FloatingBar>
          <span className="text-sm whitespace-nowrap text-fg tabular">
            {plural(count, "image")} picked
          </span>
          <span className="hidden text-2xs whitespace-nowrap text-fg-3 xl:inline">
            Ctrl+click adds one, Shift+click a range
          </span>
          <span className="ml-2 flex items-center gap-1.5">
            {count < shown.length ? (
              <Button
                size="sm"
                variant="ghost"
                onClick={() => onPicks({ ids: new Set(shown), anchor: shown.at(-1) ?? null })}
              >
                Select all {shown.length}
              </Button>
            ) : null}
            <Button size="sm" variant="ghost" onClick={() => onPicks(NO_PICKS)}>
              Clear
            </Button>
            <Button size="sm" variant="danger" icon="trash" onClick={() => setAsking(true)}>
              Remove
            </Button>
          </span>
        </FloatingBar>
      ) : null}
      <Dialog
        open={asking && count > 0}
        onOpenChange={(o) => !o && !busy && setAsking(false)}
        title={`Remove ${plural(count, "image")}?`}
        width={440}
        footer={
          <>
            <Button variant="ghost" disabled={busy} onClick={() => setAsking(false)}>
              Cancel
            </Button>
            <Button variant="danger" icon="trash" loading={busy} onClick={() => void remove()}>
              Remove
            </Button>
          </>
        }
      >
        <p className="text-sm text-fg-2">
          They move to this dataset's Removed view with their captions, where you can put them back.
          Jobs that already copied this dataset keep their copies.
        </p>
      </Dialog>
    </>
  );
}
