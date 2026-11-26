/**
 * One library dataset (ADR-0023 §6): its images in a virtualized grid, each with its caption
 * under it, edited in place and saved when the box loses focus, a corner button that moves an
 * image (and its caption) to the trash, and a filter for images without captions. Dropping
 * files or folders anywhere on it, or Add images / Add a folder, adds the images with their
 * same-named .txt captions, one at a time under a progress bar (`pairCaptions`). Auto caption
 * and Dataset prep open Generate's batch screen on the dataset's folder (ADR-0023 M7): captions
 * go next to its images (ones that have a caption are skipped), prepped images and their
 * captions into a new `<name>_prep` dataset, so the originals stay as they are.
 *
 * Captions being typed live in a store outside the grid, so a cell that scrolls out (and
 * unmounts) keeps its unsaved text.
 */
import { Icon } from "@client/icons/Icon";
import { api } from "@client/lib/api";
import { cn } from "@client/lib/cn";
import { type DroppedFile, filesFromDrop, filesFromInput } from "@client/lib/dropFiles";
import { useElementWidth } from "@client/lib/hooks";
import { qk, queryClient, useTrainingDataset, useTrainingDatasets } from "@client/lib/queries";
import { useSession } from "@client/lib/session";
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
  Spinner,
  Switch,
  TextArea,
  toast,
} from "@client/ui";
import { type DatasetDetail, type DatasetImage, prepDatasetName } from "@shared/training";
import { useNavigate } from "@tanstack/react-router";
import { useVirtualizer } from "@tanstack/react-virtual";
import { type DragEvent, useEffect, useMemo, useRef, useState } from "react";
import { create } from "zustand";
import { openBatch } from "../generate/batch/handoff";
import { pairCaptions } from "./datasetFiles";

const GAP = 12;
const MIN_CELL = 180;
/** The caption box under each image (h-16) and the gap above it. */
const CAPTION_H = 64 + 6;

/** Captions being typed, by "<dataset>/<file>". */
const useDrafts = create<{ drafts: Record<string, string> }>(() => ({ drafts: {} }));
const setDraft = (key: string, text: string | null) =>
  useDrafts.setState((s) => ({
    drafts:
      text === null
        ? Object.fromEntries(Object.entries(s.drafts).filter(([k]) => k !== key))
        : { ...s.drafts, [key]: text },
  }));

const hasFiles = (e: DragEvent) => Array.from(e.dataTransfer.types).includes("Files");
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

export function DatasetPanel({ name, onDeleted }: { name: string; onDeleted: () => void }) {
  const profileId = useSession((s) => s.profileId);
  const detail = useTrainingDataset(name);
  const [onlyUncaptioned, setOnlyUncaptioned] = useState(false);
  const [adding, setAdding] = useState<{ done: number; total: number } | null>(null);
  const [over, setOver] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [viewing, setViewing] = useState<number | null>(null);
  const filesInput = useRef<HTMLInputElement>(null);
  const folderInput = useRef<HTMLInputElement>(null);
  const drafts = useDrafts((s) => s.drafts);

  const all = detail.data?.images ?? [];
  const captioned = all.filter((i) => i.caption?.trim()).length;
  const shown = useMemo(
    () =>
      onlyUncaptioned
        ? all.filter((i) => !i.caption?.trim() || drafts[`${name}/${i.file}`] !== undefined)
        : all,
    [all, onlyUncaptioned, drafts, name],
  );

  // The list's counts, the dataset and the jobs that wait for it (their parts count its images).
  const refresh = () =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: qk.trainingDatasets(profileId) }),
      queryClient.invalidateQueries({ queryKey: ["training"] }),
    ]);

  const add = async (files: DroppedFile[]) => {
    const { images, skipped } = pairCaptions(files);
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
    await refresh();
    const summary = `Added ${plural(added, "image")} (${withCaption} with captions)${skipped ? `, skipped ${plural(skipped, "other file")}` : ""}.`;
    if (failures) toast(`${summary} ${failures} didn't go in: ${firstFailure}`, "error");
    else toast(summary, "success");
  };

  const remove = async (image: DatasetImage) => {
    try {
      await api.deleteDatasetImage(name, image.file);
      setDraft(`${name}/${image.file}`, null);
      await refresh();
    } catch (e) {
      toast((e as Error).message, "error");
    }
  };

  const reveal = () =>
    void api.revealTrainingDataset(name).catch((e: Error) => toast(e.message, "error"));

  // Auto caption and Dataset prep: Generate's batch screen, filled in (the user presses Run).
  const navigate = useNavigate();
  const datasets = useTrainingDatasets().data ?? [];
  const batch = async (preset: "caption" | "dataset-prep") => {
    const folder = detail.data?.path;
    if (!folder || !profileId) return;
    const sep = folder.includes("\\") ? "\\" : "/";
    const output =
      preset === "caption"
        ? folder
        : `${folder.slice(0, folder.lastIndexOf(sep))}${sep}${prepDatasetName(
            name,
            datasets.map((d) => d.name),
          )}`;
    if (await openBatch(preset, folder, output))
      void navigate({ to: "/p/$profileId/$view", params: { profileId, view: "generate" } });
  };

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
      className="relative flex h-full min-h-0 flex-col gap-4"
      onDragOver={(e) => {
        if (!hasFiles(e) || adding) return;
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
        if (adding) return;
        // Before any await: the browser empties the drop's data once this handler returns.
        void filesFromDrop(e.dataTransfer)
          .then(add)
          .catch((err: Error) => toast(err.message, "error"));
      }}
    >
      <div className="flex flex-wrap items-center gap-3">
        <h2 className="font-mono text-lg font-medium text-fg">{name}</h2>
        <span className="text-xs text-fg-3 tabular">
          {plural(all.length, "image")} · {captioned} captioned
        </span>
        <div className="ml-auto flex flex-wrap gap-2">
          <Button
            size="sm"
            variant="ghost"
            icon="text"
            disabled={!!adding || !all.length}
            onClick={() => void batch("caption")}
          >
            Auto caption
          </Button>
          <Button
            size="sm"
            variant="ghost"
            icon="layers"
            disabled={!!adding || !all.length}
            onClick={() => void batch("dataset-prep")}
          >
            Dataset prep
          </Button>
          <Button
            size="sm"
            variant="ghost"
            icon="upload"
            disabled={!!adding}
            onClick={() => filesInput.current?.click()}
          >
            Add images
          </Button>
          <Button
            size="sm"
            variant="ghost"
            icon="folder-plus"
            disabled={!!adding}
            onClick={() => folderInput.current?.click()}
          >
            Add a folder
          </Button>
          <Button size="sm" variant="ghost" icon="folder-open" onClick={reveal}>
            Open folder
          </Button>
          <Menu
            trigger={<IconButton icon="more-horizontal" size="sm" label="More for this dataset" />}
            items={[
              {
                id: "delete",
                label: "Delete…",
                icon: "trash",
                tone: "danger",
                disabled: !!adding,
                onSelect: () => setDeleting(true),
              },
            ]}
          />
        </div>
      </div>
      <input
        ref={filesInput}
        type="file"
        multiple
        hidden
        accept="image/png,image/jpeg,image/webp,.txt"
        onChange={(e) => {
          const files = filesFromInput(e.target.files);
          e.target.value = "";
          void add(files);
        }}
      />
      <input
        ref={folderInput}
        type="file"
        hidden
        // Not in React's types: a folder picker whose files carry their paths.
        {...({ webkitdirectory: "" } as object)}
        onChange={(e) => {
          const files = filesFromInput(e.target.files);
          e.target.value = "";
          void add(files);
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

      {all.length ? (
        <>
          <label className="flex w-fit cursor-pointer items-center gap-2 text-sm text-fg-2">
            <Switch
              checked={onlyUncaptioned}
              onCheckedChange={setOnlyUncaptioned}
              label="Only images without a caption"
            />
            Only images without a caption ({all.length - captioned})
          </label>
          {shown.length ? (
            <Grid
              dataset={name}
              images={shown}
              onOpen={(i) => setViewing(i)}
              onRemove={(image) => void remove(image)}
            />
          ) : (
            <EmptyState
              icon="check"
              title="Every image has a caption"
              text="Turn the filter off to see them all."
            />
          )}
        </>
      ) : (
        <div className="grid min-h-0 flex-1 place-items-center">
          <EmptyState
            icon="image"
            title="Drop images here"
            text="PNG, JPEG or WebP, each with a same-named .txt caption next to it if it has one. A dropped folder brings everything in it."
            action={
              <Button icon="upload" onClick={() => filesInput.current?.click()}>
                Add images
              </Button>
            }
          />
        </div>
      )}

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
        />
      ) : null}

      <Dialog
        open={deleting}
        onOpenChange={(o) => !o && setDeleting(false)}
        title={`Delete ${name}?`}
        width={460}
        footer={
          <>
            <Button variant="ghost" onClick={() => setDeleting(false)}>
              Cancel
            </Button>
            <Button
              variant="danger"
              icon="trash"
              onClick={() =>
                void api
                  .deleteTrainingDataset(name)
                  .then(refresh)
                  .then(() => {
                    setDeleting(false);
                    onDeleted();
                  })
                  .catch((e: Error) => toast(e.message, "error"))
              }
            >
              Move to trash
            </Button>
          </>
        }
      >
        <p className="text-sm text-fg-2">
          Its folder ({plural(all.length, "image")} and their captions) moves to the profile's
          trash. Jobs that have started keep their own copy; a job that hasn't started yet can't
          start without it.
        </p>
      </Dialog>
    </div>
  );
}

function Grid({
  dataset,
  images,
  onOpen,
  onRemove,
}: {
  dataset: string;
  images: DatasetImage[];
  onOpen: (index: number) => void;
  onRemove: (image: DatasetImage) => void;
}) {
  const scroller = useRef<HTMLDivElement>(null);
  const width = useElementWidth(scroller);
  const columns = Math.max(1, Math.floor((width + GAP) / (MIN_CELL + GAP)));
  const cell = width > 0 ? Math.floor((width - GAP * (columns - 1)) / columns) : MIN_CELL;
  const rowHeight = cell + CAPTION_H + GAP;
  const virtual = useVirtualizer({
    count: Math.ceil(images.length / columns),
    getScrollElement: () => scroller.current,
    estimateSize: () => rowHeight,
    overscan: 2,
  });
  // Row height follows the column width; re-measure when it changes.
  // biome-ignore lint/correctness/useExhaustiveDependencies: rowHeight is the trigger, not an input
  useEffect(() => {
    virtual.measure();
  }, [rowHeight, virtual]);

  return (
    <div ref={scroller} className="scroll-quiet min-h-0 flex-1 overflow-auto pr-1">
      <div style={{ height: virtual.getTotalSize(), position: "relative" }}>
        {virtual.getVirtualItems().map((row) => (
          <div
            key={`${row.key}-${columns}`}
            className="absolute inset-x-0 grid"
            style={{
              top: row.start,
              gridTemplateColumns: `repeat(${columns}, ${cell}px)`,
              gap: GAP,
            }}
          >
            {images.slice(row.index * columns, (row.index + 1) * columns).map((image, i) => (
              <Cell
                key={image.file}
                dataset={dataset}
                image={image}
                onOpen={() => onOpen(row.index * columns + i)}
                onRemove={() => onRemove(image)}
              />
            ))}
          </div>
        ))}
      </div>
    </div>
  );
}

function Cell({
  dataset,
  image,
  onOpen,
  onRemove,
}: {
  dataset: string;
  image: DatasetImage;
  onOpen: () => void;
  onRemove: () => void;
}) {
  const profileId = useSession((s) => s.profileId);
  const key = `${dataset}/${image.file}`;
  const draft = useDrafts((s) => s.drafts[key]);
  const saved = image.caption ?? "";

  const save = async () => {
    if (draft === undefined) return;
    if (draft === saved) return setDraft(key, null);
    try {
      await api.setDatasetCaption(dataset, image.file, draft);
      queryClient.setQueryData<DatasetDetail>(qk.trainingDataset(profileId, dataset), (d) =>
        d
          ? {
              ...d,
              images: d.images.map((i) => (i.file === image.file ? { ...i, caption: draft } : i)),
            }
          : d,
      );
      setDraft(key, null);
      // The list's captioned count.
      void queryClient.invalidateQueries({
        queryKey: qk.trainingDatasets(profileId),
        exact: true,
      });
    } catch (e) {
      toast((e as Error).message, "error");
    }
  };

  return (
    <div className="group flex flex-col gap-1.5">
      <div className="relative aspect-square overflow-hidden rounded-md bg-sunken [content-visibility:auto]">
        <button
          type="button"
          onClick={onOpen}
          aria-label={`Open ${image.file}`}
          className="block size-full focus-ring"
        >
          <img
            src={image.thumb}
            alt=""
            loading="lazy"
            draggable={false}
            className="size-full object-cover"
          />
        </button>
        <button
          type="button"
          onClick={onRemove}
          aria-label={`Move ${image.file} and its caption to the trash`}
          title="Move to trash"
          className="absolute top-1.5 right-1.5 flex size-6 items-center justify-center rounded-md bg-black/55 text-white/85 opacity-0 focus-ring group-hover:opacity-100 focus-visible:opacity-100 pointer-coarse:opacity-100"
        >
          <Icon name="trash" size={13} />
        </button>
        {!saved.trim() && draft === undefined ? (
          <span className="pointer-events-none absolute bottom-1.5 left-1.5 rounded-md bg-black/60 px-1.5 py-0.5 text-2xs text-white/90">
            No caption
          </span>
        ) : null}
      </div>
      <TextArea
        autoGrow={false}
        value={draft ?? saved}
        onChange={(e) => setDraft(key, e.target.value)}
        onBlur={() => void save()}
        placeholder="No caption yet"
        aria-label={`Caption of ${image.file}`}
        className={cn(
          "h-16 text-xs",
          draft !== undefined && draft !== saved && "border-accent-ink/50",
        )}
      />
    </div>
  );
}
