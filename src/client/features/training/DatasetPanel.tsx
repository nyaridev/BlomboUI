/**
 * One library dataset (ADR-0023 §6): its images as a grid (DatasetGrid) or one at a time with what
 * matters for training (DatasetViewer), a filter for images without captions, the duplicate check
 * (Find duplicates, its progress, and what it found as the Duplicates view: DatasetDuplicates),
 * the images removed from it (the Removed view: DatasetRemoved; a removal's toast has Undo), and
 * its training settings on the right (DatasetSettings). The header holds the dataset's actions
 * (Add, Auto caption, Auto rename, Find duplicates, and a menu for the rest); the row under it
 * picks the view, kept when another dataset opens (the grid there while it isn't offered). Auto rename names the images 1.png, 2.png… after asking (JPEG and WebP ones
 * become PNG); what this view keeps by file name (picks, kept duplicates, crop undo) starts over.
 * Dropping files or folders anywhere on it, or Add, adds the images with their same-named .txt
 * captions, one at a time under a progress bar (`pairCaptions`). Auto caption opens Generate's
 * batch screen on the dataset's folder (ADR-0023 M7): captions go next to its images (ones that
 * have a caption are skipped).
 */
import { Icon } from "@client/icons/Icon";
import { api } from "@client/lib/api";
import { type DroppedFile, filesFromDrop, filesFromInput } from "@client/lib/dropFiles";
import { useSettings, useTrainingDataset, useUpdateSettings } from "@client/lib/queries";
import {
  Button,
  Dialog,
  EmptyState,
  IconButton,
  ImageViewer,
  Menu,
  Notice,
  Panel,
  ProgressBar,
  Segmented,
  Slider,
  Spinner,
  Switch,
  toast,
} from "@client/ui";
import { type DatasetImage, smallForTraining } from "@shared/training";
import { type DragEvent, type MouseEvent, useMemo, useRef, useState } from "react";
import { draftKey, saveCaption, setDraft, useDrafts } from "./captions";
import { forgetCropHistory } from "./DatasetCrop";
import {
  DuplicateStatus,
  DuplicatesView,
  RemoveCopiesDialog,
  useDuplicateCheck,
} from "./DatasetDuplicates";
import { DatasetGrid } from "./DatasetGrid";
import { NO_PICKS, PickedBar, type Picks, pickClick } from "./DatasetPicks";
import { RemovedView, restoreRemoved } from "./DatasetRemoved";
import { DatasetSettingsPanel } from "./DatasetSettings";
import { DatasetViewer } from "./DatasetViewer";
import {
  DeleteDatasetDialog,
  refreshDatasets,
  revealDataset,
  useDatasetBatch,
} from "./datasetActions";
import { pairCaptions } from "./datasetFiles";
import {
  type DuplicateGroup,
  duplicateNote,
  groupDuplicates,
  removableCopies,
} from "./duplicateGroups";
import { type DatasetView, useTrainingUi } from "./state";

const hasFiles = (e: DragEvent) => Array.from(e.dataTransfer.types).includes("Files");
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
/** The settings column's scroll: each dataset's view is new (keyed by name), the column stays put. */
let settingsScroll = 0;
const restoreSettingsScroll = (el: HTMLElement | null) => {
  if (el) el.scrollTop = settingsScroll;
};

export function DatasetPanel({ name, onDeleted }: { name: string; onDeleted: () => void }) {
  const detail = useTrainingDataset(name);
  const view = useTrainingUi((s) => s.datasetView);
  const setView = useTrainingUi((s) => s.setDatasetView);
  /** The one-by-one view's image, by its place in what's shown. */
  const at = useTrainingUi((s) => s.datasetAt[name] ?? 0);
  const setDatasetAt = useTrainingUi((s) => s.setDatasetAt);
  const setAt = (i: number) => setDatasetAt(name, i);
  const [onlyUncaptioned, setOnlyUncaptioned] = useState(false);
  const [onlySmall, setOnlySmall] = useState(false);
  const [adding, setAdding] = useState<{ done: number; total: number } | null>(null);
  const [over, setOver] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [viewing, setViewing] = useState<number | null>(null);
  const filesInput = useRef<HTMLInputElement>(null);
  const folderInput = useRef<HTMLInputElement>(null);
  const drafts = useDrafts((s) => s.drafts);

  const trainingSize = detail.data?.settings.trainingSize ?? null;
  const all = useMemo(() => detail.data?.images ?? [], [detail.data?.images]);
  const captioned = all.filter((i) => i.caption?.trim()).length;
  // Under its minimum size (marked red).
  const small = useMemo(
    () => all.filter((i) => smallForTraining(i, trainingSize)),
    [all, trainingSize],
  );
  // Only small counts only while there's a size to be small against.
  const smallOnly = onlySmall && !!trainingSize;
  const shown = useMemo(() => {
    const smallFiles = new Set(small.map((i) => i.file));
    return all.filter(
      (i) =>
        (!onlyUncaptioned || !i.caption?.trim() || drafts[draftKey(name, i.file)] !== undefined) &&
        (!smallOnly || smallFiles.has(i.file)),
    );
  }, [all, small, onlyUncaptioned, smallOnly, drafts, name]);

  // Tile size is a setting; the slider updates at once and saves when it rests.
  const savedSize = useSettings().data?.ui.datasetTileSize ?? 200;
  const updateSettings = useUpdateSettings();
  const [size, setSize] = useState<number | null>(null);
  const saveSize = useRef<ReturnType<typeof setTimeout> | null>(null);
  const changeSize = (v: number) => {
    setSize(v);
    if (saveSize.current) clearTimeout(saveSize.current);
    saveSize.current = setTimeout(() => updateSettings.mutate({ ui: { datasetTileSize: v } }), 500);
  };

  const [allPicks, setPicks] = useState<Picks>(NO_PICKS);
  // Only the picked images still here (one removed on its own drops out).
  const picks = useMemo(() => {
    const files = new Set(all.map((i) => i.file));
    const ids = [...allPicks.ids].filter((f) => files.has(f));
    return ids.length === allPicks.ids.size ? allPicks : { ...allPicks, ids: new Set(ids) };
  }, [allPicks, all]);
  const order = useMemo(() => shown.map((i) => i.file), [shown]);
  const clickTile = (index: number, e: MouseEvent) => {
    const file = order[index];
    if (file === undefined) return;
    const next = pickClick(picks, file, e, order);
    if (next) setPicks(next);
    else setViewing(index);
  };

  const duplicates = useDuplicateCheck(name);
  const checking = duplicates.check?.running ?? false;
  /** Pictures you picked with Keep, latest first. */
  const [preferred, setPreferred] = useState<string[]>([]);
  const pairs = duplicates.check?.result?.duplicates;
  const groups = useMemo(
    () => groupDuplicates(pairs ?? [], all, new Set(preferred)),
    [pairs, all, preferred],
  );
  // The view picked for every dataset, or the grid where it isn't offered.
  const shownView =
    (view === "duplicates" && !groups.length) ||
    (view !== "grid" && !all.length && !detail.data?.removed)
      ? "grid"
      : view;
  /** Copies Remove all (or a group's Remove copies) would take, while it asks. */
  const [removing, setRemoving] = useState<{ file: string; keep: string }[] | null>(null);
  const [removingBusy, setRemovingBusy] = useState<"move" | "delete" | null>(null);
  const askRemove = (from: DuplicateGroup[]) => setRemoving(removableCopies(from));
  const duplicateOf = useMemo(() => {
    const out = new Map<string, string>();
    for (const g of groups)
      for (const file of [g.keep, ...g.others.map((o) => o.file)]) {
        const note = duplicateNote(groups, file);
        if (note) out.set(file, note);
      }
    return out;
  }, [groups]);

  const add = async (picked: DroppedFile[]) => {
    const { images, skipped } = pairCaptions(picked);
    if (!images.length) {
      toast(
        skipped
          ? `Nothing to add: ${plural(skipped, "file")} and none a PNG, JPEG or WebP image.`
          : "Nothing to add.",
        "warning",
      );
      return;
    }
    let added = 0;
    let withCaption = 0;
    let failures = 0;
    let firstFailure = "";
    setAdding({ done: 0, total: images.length });
    for (const [i, upload] of images.entries()) {
      try {
        const { file } = await api.addDatasetImage(name, upload.file);
        added++;
        if (upload.caption) {
          await api.setDatasetCaption(name, file, await upload.caption.text());
          withCaption++;
        }
      } catch (e) {
        failures++;
        firstFailure ||= `${upload.file.name}: ${(e as Error).message}`;
      }
      setAdding({ done: i + 1, total: images.length });
    }
    setAdding(null);
    await refreshDatasets();
    const summary = `Added ${plural(added, "image")} (${withCaption} with captions)${skipped ? `, skipped ${plural(skipped, "other file")}` : ""}.`;
    if (failures) toast(`${summary} ${failures} didn't go in: ${firstFailure}`, "error");
    else toast(summary, "success");
  };

  /** Move one image to Removed (Undo on the toast); false when it didn't go. */
  const remove = async (image: DatasetImage): Promise<boolean> => {
    try {
      const { id } = await api.deleteDatasetImage(name, image.file);
      setDraft(draftKey(name, image.file), null);
      await refreshDatasets();
      toast(`Moved ${image.file} to Removed.`, "success", {
        label: "Undo",
        run: () => void restoreRemoved(name, [id]),
      });
      return true;
    } catch (e) {
      toast((e as Error).message, "error");
      return false;
    }
  };

  /** Keep a group's pictures together: it leaves the duplicates, and Undo brings it back. */
  const keepAll = async (g: DuplicateGroup) => {
    const files = [g.keep, ...g.others.map((o) => o.file)];
    try {
      await duplicates.keep(files, true);
      toast(`Kept ${g.keep} and ${plural(g.others.length, "duplicate")}.`, "success", {
        label: "Undo",
        run: () =>
          void duplicates.keep(files, false).catch((e: Error) => toast(e.message, "error")),
      });
    } catch (e) {
      toast((e as Error).message, "error");
    }
  };

  /** Remove the image the full-screen viewer shows, then show the next one (or close at none). */
  const [removingOne, setRemovingOne] = useState(false);
  const removeViewed = async (index: number) => {
    const image = shown[index];
    if (!image || removingOne) return;
    const left = shown.length - 1;
    setRemovingOne(true);
    const gone = await remove(image);
    setRemovingOne(false);
    if (!gone) return;
    // The list has refreshed: the next image now sits where this one was.
    setViewing(left ? Math.min(index, left - 1) : null);
  };

  /**
   * Move images to Removed, or (`forever`) delete them for good, one at a time; `before` runs
   * first. Says how many went, and the first that didn't.
   */
  const removeFiles = async (
    files: string[],
    forever: boolean,
    word: string,
    before?: () => Promise<void>,
  ) => {
    let moved = 0;
    let firstFailure = "";
    setRemovingBusy(forever ? "delete" : "move");
    try {
      await before?.();
      for (const file of files) {
        try {
          const { id } = await api.deleteDatasetImage(name, file);
          setDraft(draftKey(name, file), null);
          if (forever) await api.clearDatasetRemoved(name, id);
          moved++;
        } catch (e) {
          firstFailure ||= `${file}: ${(e as Error).message}`;
        }
      }
    } catch (e) {
      firstFailure ||= (e as Error).message;
    } finally {
      setRemovingBusy(null);
      setRemoving(null);
      await refreshDatasets();
    }
    const summary = forever
      ? `Deleted ${plural(moved, word)} for good.`
      : `Moved ${plural(moved, word)} to Removed.`;
    if (firstFailure) toast(`${summary} Some didn't move: ${firstFailure}`, "error");
    else toast(summary, "success");
  };

  /**
   * Remove the copies; a kept picture without a caption first takes the caption of a copy that
   * has one.
   */
  const removeCopies = (copies: { file: string; keep: string }[], forever: boolean) => {
    const byFile = new Map(all.map((i) => [i.file, i]));
    return removeFiles(
      copies.map((c) => c.file),
      forever,
      "duplicate",
      async () => {
        for (const keep of new Set(copies.map((c) => c.keep))) {
          const kept = byFile.get(keep);
          if (!kept || kept.caption?.trim() || drafts[draftKey(name, keep)] !== undefined) continue;
          const donor = copies.find((c) => c.keep === keep && byFile.get(c.file)?.caption?.trim());
          const caption = donor ? byFile.get(donor.file)?.caption : null;
          if (caption) await api.setDatasetCaption(name, keep, caption);
        }
      },
    );
  };

  /** Auto rename: asking, or under way. */
  const [renaming, setRenaming] = useState<"ask" | "busy" | null>(null);
  const toConvert = all.filter((i) => !/\.png$/i.test(i.file)).length;
  const numbered = all.every((i, n) => i.file === `${n + 1}.png`);
  const renumber = async () => {
    setRenaming("busy");
    try {
      // Captions being typed are saved under the names they were typed for; one that didn't
      // save (it said why) would land on another image.
      await Promise.all(all.map((i) => saveCaption(name, i)));
      const unsaved = useDrafts.getState().drafts;
      if (all.some((i) => unsaved[draftKey(name, i.file)] !== undefined)) return;
      const { renamed, converted } = await api.renumberDataset(name);
      forgetCropHistory(name);
      setPicks(NO_PICKS);
      setPreferred([]);
      await refreshDatasets();
      toast(
        `Renamed ${plural(renamed, "image")}${converted ? ` (${converted} converted to PNG)` : ""}.`,
        "success",
      );
    } catch (e) {
      toast((e as Error).message, "error");
      // One that stopped halfway has renamed some.
      await refreshDatasets();
    } finally {
      setRenaming(null);
    }
  };

  /** Show one image in the one-by-one view (the filter off when it hides it). */
  const showOne = (file: string) => {
    let index = shown.findIndex((i) => i.file === file);
    if (index < 0) {
      setOnlyUncaptioned(false);
      setOnlySmall(false);
      index = all.findIndex((i) => i.file === file);
    }
    setAt(Math.max(0, index));
    setView("one");
  };

  const batch = useDatasetBatch();

  if (detail.isLoading)
    return (
      <div className="grid h-full place-items-center">
        <Spinner size={20} />
      </div>
    );
  if (detail.error || !detail.data)
    return (
      <Notice tone="danger" title="Couldn't read the dataset">
        {detail.error?.message}
      </Notice>
    );

  return (
    <div
      className="relative flex h-full min-h-0 gap-6 max-lg:h-auto max-lg:flex-col"
      onDragOver={(e) => {
        if (!hasFiles(e) || adding || renaming) return;
        e.preventDefault();
        setOver(true);
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver(false);
      }}
      onDrop={(e) => {
        if (!hasFiles(e)) return;
        e.preventDefault();
        setOver(false);
        if (adding || renaming) return;
        // Before any await: the browser empties the drop's data once this handler returns.
        void filesFromDrop(e.dataTransfer)
          .then(add)
          .catch((err: Error) => toast(err.message, "error"));
      }}
    >
      <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-4 max-lg:min-h-[75svh]">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          <h2 className="font-mono text-lg font-medium text-fg">{name}</h2>
          <span className="text-xs text-fg-3 tabular">
            {plural(all.length, "image")}
            {all.length ? ` · ${captioned} captioned` : ""}
          </span>
          <div className="ml-auto flex flex-wrap items-center gap-1.5">
            <Menu
              trigger={
                <Button size="sm" variant="secondary" icon="upload" disabled={!!adding}>
                  Add
                </Button>
              }
              items={[
                {
                  id: "files",
                  label: "Images…",
                  icon: "image",
                  onSelect: () => filesInput.current?.click(),
                },
                {
                  id: "folder",
                  label: "A folder…",
                  icon: "folder-plus",
                  onSelect: () => folderInput.current?.click(),
                },
              ]}
            />
            <Button
              size="sm"
              variant="ghost"
              icon="text"
              disabled={!!adding || !all.length}
              onClick={() => void batch(name, "caption")}
            >
              Auto caption
            </Button>
            <Button
              size="sm"
              variant="ghost"
              icon="hash"
              disabled={!!adding || numbered}
              onClick={() => setRenaming("ask")}
            >
              Auto rename
            </Button>
            <Button
              size="sm"
              variant="ghost"
              icon="duplicate"
              loading={checking}
              disabled={!!adding || checking || all.length < 2}
              onClick={duplicates.start}
            >
              Find duplicates
            </Button>
            <Menu
              trigger={<IconButton icon="more-horizontal" size="sm" label={`More for ${name}`} />}
              items={[
                {
                  id: "reveal",
                  label: "Open folder",
                  icon: "folder-open",
                  onSelect: () => revealDataset(name),
                },
                { id: "sep", type: "separator" },
                {
                  id: "delete",
                  label: "Delete dataset…",
                  icon: "trash",
                  tone: "danger",
                  disabled: !!adding,
                  onSelect: () => setDeleting(true),
                },
              ]}
            />
          </div>
        </div>
        {all.length || detail.data.removed ? (
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
            <Segmented<DatasetView>
              size="sm"
              label="How the images show"
              value={shownView}
              onChange={setView}
              options={[
                { value: "grid", icon: "layout-grid", label: "Grid" },
                { value: "one", icon: "image", label: "One by one" },
                ...(groups.length
                  ? [
                      {
                        value: "duplicates" as const,
                        icon: "duplicate" as const,
                        label: "Duplicates",
                      },
                    ]
                  : []),
                {
                  value: "removed",
                  icon: "trash",
                  label: detail.data.removed ? `Removed ${detail.data.removed}` : "Removed",
                },
              ]}
            />
            {all.length && (shownView === "grid" || shownView === "one") ? (
              <label className="flex cursor-pointer items-center gap-2 text-xs text-fg-2">
                <Switch
                  checked={onlyUncaptioned}
                  onCheckedChange={setOnlyUncaptioned}
                  label="Only images without a caption"
                  size="sm"
                />
                Only without a caption ({all.length - captioned})
              </label>
            ) : null}
            {all.length && trainingSize && (shownView === "grid" || shownView === "one") ? (
              <label className="flex cursor-pointer items-center gap-2 text-xs text-fg-2">
                <Switch
                  checked={onlySmall}
                  onCheckedChange={setOnlySmall}
                  label="Only small images"
                  size="sm"
                />
                Only small ({small.length})
              </label>
            ) : null}
            {all.length && shownView === "grid" ? (
              <div className="ml-auto flex w-40 items-center gap-2 max-lg:hidden" title="Tile size">
                <Icon name="layout-grid" size={13} className="shrink-0 text-fg-3" />
                <div className="min-w-0 flex-1">
                  <Slider
                    value={size ?? savedSize}
                    onChange={changeSize}
                    min={120}
                    max={400}
                    step={10}
                    size="sm"
                    ariaLabel="Tile size"
                  />
                </div>
              </div>
            ) : null}
          </div>
        ) : null}
        <input
          ref={filesInput}
          type="file"
          multiple
          hidden
          accept="image/png,image/jpeg,image/webp,.txt"
          onChange={(e) => {
            const picked = filesFromInput(e.target.files);
            e.target.value = "";
            void add(picked);
          }}
        />
        <input
          ref={folderInput}
          type="file"
          hidden
          // Not in React's types: a folder picker whose files carry their paths.
          {...({ webkitdirectory: "" } as object)}
          onChange={(e) => {
            const picked = filesFromInput(e.target.files);
            e.target.value = "";
            void add(picked);
          }}
        />

        {adding ? (
          <Panel className="flex flex-col gap-2 p-3">
            <span className="text-sm text-fg">
              Adding {adding.done} of {plural(adding.total, "image")}…
            </span>
            <ProgressBar value={adding.done / adding.total} label="Adding images" />
          </Panel>
        ) : null}

        <DuplicateStatus
          check={duplicates.check}
          groups={groups}
          images={all}
          showing={shownView === "duplicates"}
          onStop={duplicates.stop}
          onShow={() => setView("duplicates")}
          onRemoveAll={() => askRemove(groups)}
        />

        {shownView === "removed" ? (
          <RemovedView name={name} />
        ) : shownView === "duplicates" ? (
          <DuplicatesView
            groups={groups}
            images={all}
            onOpen={showOne}
            onKeep={(file) => setPreferred((p) => [file, ...p.filter((f) => f !== file)])}
            onRemove={(image) => void remove(image)}
            onRemoveCopies={(g) => askRemove([g])}
            onKeepAll={(g) => void keepAll(g)}
          />
        ) : all.length ? (
          !shown.length ? (
            <EmptyState
              icon="check"
              title={
                smallOnly
                  ? onlyUncaptioned
                    ? "No small images without a caption"
                    : "No small images"
                  : "Every image has a caption"
              }
            />
          ) : shownView === "grid" ? (
            <DatasetGrid
              images={shown}
              duplicates={duplicateOf}
              size={size ?? savedSize}
              trainingSize={trainingSize}
              picked={picks.ids}
              onClick={clickTile}
              onRemove={(image) => void remove(image)}
            />
          ) : (
            <DatasetViewer
              dataset={name}
              images={shown}
              index={at}
              onIndex={setAt}
              duplicateOf={duplicateOf}
              trainingSize={trainingSize}
              onFullScreen={() => setViewing(Math.min(at, shown.length - 1))}
              onRemove={(image) => void remove(image)}
            />
          )
        ) : (
          <div className="grid min-h-0 flex-1 place-items-center">
            <EmptyState
              icon="image"
              title="Drop images here"
              action={
                <Button icon="upload" onClick={() => filesInput.current?.click()}>
                  Add images
                </Button>
              }
            />
          </div>
        )}
      </div>

      <aside
        ref={restoreSettingsScroll}
        onScroll={(e) => {
          settingsScroll = e.currentTarget.scrollTop;
        }}
        className="scroll-quiet w-72 shrink-0 overflow-y-auto border-l border-line pl-6 max-lg:w-full max-lg:overflow-visible max-lg:border-t max-lg:border-l-0 max-lg:pt-5 max-lg:pl-0"
      >
        <DatasetSettingsPanel name={name} settings={detail.data.settings} images={all.length} />
      </aside>

      {over ? (
        <div className="pointer-events-none absolute inset-0 z-20 grid place-items-center rounded-xl border-2 border-accent-ink/70 border-dashed bg-accent/8">
          <span className="flex items-center gap-2 rounded-lg bg-surface-3 px-3 py-2 text-sm text-fg shadow-pop">
            <Icon name="upload" size={15} />
            Drop to add the images and their captions
          </span>
        </div>
      ) : null}

      {viewing !== null && shown[viewing] ? (
        <ImageViewer
          images={shown.map((i) => ({ key: i.file, src: i.url, alt: i.caption || i.file }))}
          index={viewing}
          onIndex={setViewing}
          onClose={() => setViewing(null)}
          actions={(i) => (
            <IconButton
              icon="trash"
              label={`Remove ${shown[i]?.file ?? "this image"} and its caption`}
              disabled={removingOne}
              onClick={() => void removeViewed(i)}
              className="text-fg-2 hover:text-fg"
            />
          )}
        />
      ) : null}

      <PickedBar
        name={name}
        picks={picks}
        shown={order}
        active={shownView === "grid" && viewing === null && shown.length > 0}
        onPicks={setPicks}
      />

      <RemoveCopiesDialog
        copies={removing}
        busy={removingBusy}
        onClose={() => setRemoving(null)}
        onConfirm={(forever) => removing && void removeCopies(removing, forever)}
      />

      <Dialog
        open={renaming !== null}
        onOpenChange={(o) => !o && renaming !== "busy" && setRenaming(null)}
        title={`Rename ${plural(all.length, "image")} to 1.png, 2.png…?`}
        width={460}
        footer={
          <>
            <Button
              variant="ghost"
              disabled={renaming === "busy"}
              onClick={() => setRenaming(null)}
            >
              Cancel
            </Button>
            <Button
              variant="primary"
              icon="hash"
              loading={renaming === "busy"}
              onClick={() => void renumber()}
            >
              Rename
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-2 text-sm text-fg-2">
          <p>The names they have now can't be brought back.</p>
          {toConvert ? (
            <p>
              {plural(toConvert, "image")} will be converted to PNG. The originals are deleted for
              good.
            </p>
          ) : null}
        </div>
      </Dialog>

      <DeleteDatasetDialog
        open={deleting}
        name={name}
        images={all.length}
        onClose={() => setDeleting(false)}
        onDeleted={onDeleted}
      />
    </div>
  );
}
