/**
 * The batch's side of the screen, laid out like Generate's image stage: the picked file in a
 * square box (its result, its original, or both under a slider), the batch's progress on the
 * box's top edge while it runs, a strip of every file (virtualized: a batch can hold thousands)
 * and, under it, tiles for the picked file: the caption or tags it got, what was saved, any error.
 * Until a file is picked the stage follows the batch (the running file, else the last one done).
 */
import { Icon, type IconName } from "@client/icons/Icon";
import { batchItemUrl } from "@client/lib/api";
import { cn } from "@client/lib/cn";
import { useLive } from "@client/lib/live";
import {
  CopyButton,
  IconButton,
  ImageCompare,
  ImageViewer,
  Notice,
  RunBar,
  Segmented,
  Spinner,
} from "@client/ui";
import { type BatchItem, type BatchRun, batchCounts, followedItem } from "@shared/batch";
import type { WorkflowManifest } from "@shared/workflow/manifest";
import { useVirtualizer } from "@tanstack/react-virtual";
import { useEffect, useRef, useState } from "react";
import { Tile } from "../blocks/RunInfo";

const STATE: Record<BatchItem["state"], { icon: IconName; label: string; ink: string }> = {
  queued: { icon: "clock", label: "Waiting", ink: "text-fg-3" },
  running: { icon: "play", label: "Running", ink: "text-accent-ink" },
  done: { icon: "check-circle", label: "Done", ink: "text-success" },
  skipped: { icon: "skip", label: "Already done", ink: "text-fg-3" },
  error: { icon: "x-circle", label: "Failed", ink: "text-danger" },
  cancelled: { icon: "stop", label: "Stopped", ink: "text-fg-3" },
};

type View = "result" | "original" | "compare";

const isPicture = (name: string) => /\.(png|jpe?g|webp|bmp)$/i.test(name);
const hasPicture = (item: BatchItem) => item.outputs.some(isPicture);

/** The batch's progress: files finished, plus the running one's share. */
export function useBatchProgress(run: BatchRun): { value: number; finished: number; live: number } {
  const counts = batchCounts(run);
  const finished = run.items.length - counts.queued - counts.running;
  const current = run.items.find((i) => i.state === "running");
  const live = useLive((s) =>
    current && s.progress?.jobId === current.jobId ? s.progress.progress.overall : 0,
  );
  return { value: run.items.length ? (finished + live) / run.items.length : 1, finished, live };
}

export function BatchStage({
  run,
  manifest,
}: {
  run: BatchRun | null;
  manifest: Pick<WorkflowManifest, "name" | "description">;
}) {
  const [picked, setPicked] = useState<number | null>(null);
  const [view, setView] = useState<View>("result");
  const [viewing, setViewing] = useState(false);
  // A new batch starts by following again.
  const runId = run?.id;
  // biome-ignore lint/correctness/useExhaustiveDependencies: reset when the batch changes
  useEffect(() => setPicked(null), [runId]);

  if (!run) return <EmptyStage manifest={manifest} />;
  const index = Math.min(picked ?? followedItem(run), run.items.length - 1);
  const item = run.items[index];
  if (!item) return <EmptyStage manifest={manifest} />;
  const step = (dir: 1 | -1) => setPicked((index + dir + run.items.length) % run.items.length);
  const made = hasPicture(item);
  const shown: View = made ? view : "original";
  const pictures = run.items.filter(hasPicture);

  return (
    <div className="flex min-w-0 flex-col gap-2">
      <div className="relative aspect-square w-full overflow-hidden rounded-xl border border-line bg-sunken">
        {shown === "compare" ? (
          // A wrapper: the slider sets its own `relative`, which would beat `absolute`.
          <div className="absolute inset-0">
            <ImageCompare
              mode="slider"
              className="h-full"
              a={{ src: batchItemUrl(run.id, index, "input", 1280), label: "Original" }}
              b={{ src: batchItemUrl(run.id, index, "output", 1280), label: "Result" }}
            />
          </div>
        ) : (
          <button
            type="button"
            onClick={() => made && setViewing(true)}
            aria-label={made ? "Show full screen" : item.name}
            className="absolute inset-0 cursor-default focus-ring"
          >
            <Picture
              key={`${run.id}-${index}-${shown}-${item.outputs.length}`}
              src={batchItemUrl(run.id, index, shown === "result" ? "output" : "input", 1280)}
              alt={item.name}
              className="h-full w-full object-contain"
            />
          </button>
        )}

        {run.state === "running" ? <StageBars run={run} item={item} /> : null}

        {made ? (
          <div className="absolute right-2 bottom-2 rounded-md shadow-pop">
            <Segmented
              size="sm"
              label="Show"
              value={shown}
              onChange={setView}
              options={[
                { value: "result", label: "Result" },
                { value: "original", label: "Original" },
                { value: "compare", label: "Compare" },
              ]}
            />
          </div>
        ) : null}

        <span
          className={cn(
            "pointer-events-none absolute bottom-3 left-3 flex items-center gap-1.5 rounded-md bg-black/55 px-2 py-1 font-mono text-2xs text-white/85 backdrop-blur-[2px]",
            // Room for the view switch on the right.
            made ? "max-w-[calc(100%-13rem)]" : "max-w-[calc(100%-1.5rem)]",
          )}
        >
          <Icon name={STATE[item.state].icon} size={12} />
          <span className="truncate">{item.name}</span>
          <span className="text-white/40">·</span>
          <span className="shrink-0 tabular">
            {index + 1} / {run.items.length}
          </span>
        </span>
      </div>

      {run.items.length > 1 ? (
        <Strip run={run} index={index} onPick={setPicked} onStep={step} />
      ) : null}

      <ItemTiles run={run} item={item} />

      {viewing && made ? (
        <ImageViewer
          images={pictures.map((p) => ({
            key: String(p.index),
            src: batchItemUrl(run.id, p.index, "output"),
            alt: p.name,
          }))}
          index={Math.max(0, pictures.indexOf(item))}
          onIndex={(i) => setPicked(pictures[i]?.index ?? index)}
          onClose={() => setViewing(false)}
        />
      ) : null}
    </div>
  );
}

/** A picture that says so when it can't load (a moved file, a format the browser can't show). */
function Picture({ src, alt, className }: { src: string; alt: string; className?: string }) {
  const [failed, setFailed] = useState(false);
  if (failed)
    return (
      <span className="grid h-full w-full place-items-center text-fg-4">
        <Icon name="image" size={28} />
      </span>
    );
  return (
    <img
      src={src}
      alt={alt}
      className={className}
      draggable={false}
      onError={() => setFailed(true)}
    />
  );
}

/** The batch's bar, and the running file's under it while the picked file is the one running. */
function StageBars({ run, item }: { run: BatchRun; item: BatchItem }) {
  const { value, finished } = useBatchProgress(run);
  const own = useLive((s) =>
    item.state === "running" && s.progress?.jobId === item.jobId
      ? s.progress.progress.overall
      : null,
  );
  return (
    <div className="absolute inset-x-0 top-0 flex flex-col">
      <RunBar
        value={value}
        label={`${Math.min(finished + 1, run.items.length)} of ${run.items.length}`}
      />
      {own !== null ? <RunBar value={own} label={`${Math.round(own * 100)}%`} /> : null}
    </div>
  );
}

const TILE = 64;

/** Every file as a small picture (its result once it has one), with its state on it. */
function Strip({
  run,
  index,
  onPick,
  onStep,
}: {
  run: BatchRun;
  index: number;
  onPick: (index: number) => void;
  onStep: (dir: 1 | -1) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const v = useVirtualizer({
    horizontal: true,
    count: run.items.length,
    getScrollElement: () => ref.current,
    estimateSize: () => TILE + 6,
    overscan: 6,
  });
  useEffect(() => {
    v.scrollToIndex(index, { align: "auto" });
  }, [index, v]);
  return (
    <div className="flex h-16 items-stretch gap-1.5">
      <IconButton
        icon="chevron-left"
        label="Previous file"
        size="tall"
        variant="secondary"
        onClick={() => onStep(-1)}
      />
      <div ref={ref} className="scroll-quiet min-w-0 flex-1 overflow-x-auto">
        <div className="relative h-full" style={{ width: v.getTotalSize() }}>
          {v.getVirtualItems().map((col) => {
            const item = run.items[col.index] as BatchItem;
            const st = STATE[item.state];
            return (
              <button
                key={col.key}
                type="button"
                onClick={() => onPick(col.index)}
                aria-label={`${item.name}: ${st.label}`}
                aria-pressed={col.index === index}
                title={`${item.name} · ${st.label}`}
                className={cn(
                  "absolute top-0 h-16 w-16 overflow-hidden rounded-md border-2 bg-surface transition-colors focus-ring",
                  col.index === index
                    ? "border-accent"
                    : "border-transparent opacity-75 hover:opacity-100",
                  item.state === "queued" && "opacity-45",
                )}
                style={{ left: col.start }}
              >
                <Picture
                  key={hasPicture(item) ? "output" : "input"}
                  src={batchItemUrl(run.id, col.index, hasPicture(item) ? "output" : "input", 256)}
                  alt=""
                  className="absolute inset-0 h-full w-full object-cover"
                />
                {item.state === "running" ? (
                  <span className="absolute inset-0 grid place-items-center bg-black/40 text-white">
                    <Spinner size={16} />
                  </span>
                ) : item.state !== "done" && item.state !== "queued" ? (
                  <span
                    className={cn(
                      "absolute right-0.5 bottom-0.5 grid h-4 w-4 place-items-center rounded-full bg-surface-3",
                      st.ink,
                    )}
                  >
                    <Icon name={st.icon} size={11} />
                  </span>
                ) : null}
              </button>
            );
          })}
        </div>
      </div>
      <IconButton
        icon="chevron-right"
        label="Next file"
        size="tall"
        variant="secondary"
        onClick={() => onStep(1)}
      />
    </div>
  );
}

/** What the picked file got: its caption or tags, what was saved, or why it failed. */
function ItemTiles({ run, item }: { run: BatchRun; item: BatchItem }) {
  const st = STATE[item.state];
  const txt = item.outputs.find((o) => o.endsWith(".txt"));
  return (
    <div className="grid grid-cols-2 gap-2">
      {item.error ? (
        <Notice tone="danger" className="col-span-full">
          {item.error}
        </Notice>
      ) : null}
      {item.text !== null ? (
        <Tile label={txt ? `Caption · ${txt}` : "Caption"} wide raised>
          <span className="flex items-start gap-2">
            <span className="min-w-0 flex-1 font-mono text-xs whitespace-pre-wrap">
              {item.text || "(empty)"}
            </span>
            {item.text ? <CopyButton text={item.text} label="Copy the caption" /> : null}
          </span>
        </Tile>
      ) : null}
      <Tile label="File">
        <span className="font-mono text-xs">{item.name}</span>
      </Tile>
      <Tile label={item.outputs.length ? "Saved as" : "State"}>
        {item.outputs.length ? (
          <span className="font-mono text-xs">{item.outputs.join(", ")}</span>
        ) : (
          <span className={cn("flex items-center gap-1.5", st.ink)}>
            <Icon name={st.icon} size={13} />
            {st.label}
          </span>
        )}
      </Tile>
      <Tile label="Output folder" wide>
        <span className="font-mono text-xs">{run.output}</span>
      </Tile>
    </div>
  );
}

function EmptyStage({ manifest }: { manifest: Pick<WorkflowManifest, "name" | "description"> }) {
  return (
    <div className="grid aspect-square w-full place-items-center rounded-xl border border-line bg-sunken p-6">
      <div className="flex max-w-xs flex-col items-center gap-2 text-center">
        <span className="grid h-12 w-12 place-items-center rounded-xl bg-field text-fg-3">
          <Icon name="stack" size={22} />
        </span>
        <span className="text-sm font-medium text-fg-2">{manifest.name}</span>
        <span className="text-xs text-fg-3">
          {manifest.description ?? "Runs this workflow once for every image."}
        </span>
        <span className="text-xs text-fg-4">
          Pick the images and where the results go, then Run batch. Each file shows here as it's
          done.
        </span>
      </div>
    </div>
  );
}
