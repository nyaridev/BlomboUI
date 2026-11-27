/**
 * The live bus (ADR-0008): one WebSocket per window at /api/live. JSON messages are a Zod
 * discriminated union on `t`; preview images travel as binary frames (see encodePreviewFrame).
 *
 * Topics a client subscribes to:
 *   comfy   ComfyUI status changes
 *   system  GPU stats at 1 Hz, sampled only while at least one window is visible
 *   jobs    queue snapshots, per-step progress, finished images, preview frames
 *   logs    ComfyUI log lines (only while a log view is open)
 *   gallery new images, index changes and sync progress (while a gallery is mounted)
 *   install ComfyUI slot installer, custom node installer and trainer installer progress
 *           (while a view showing one is open)
 *   downloads the download queue and its progress (the header shows it, so every window follows)
 *   batch   the batch runner's files (while a batch workflow is open)
 *   compare comparisons changing, and each combination's run (while Compare or its script is open)
 *   training training jobs starting, running and finishing, and datasets' duplicate checks
 *           (while the Training tab is open)
 * Errors, profile switches, model-folder and wildcards-folder changes go to everyone.
 */
import { z } from "zod";
import { BatchItem, BatchRun } from "./batch.ts";
import { ResyncReport } from "./bridge.ts";
import { ComfyLogLine, ComfyStatus, SystemStats } from "./comfy.ts";
import { CompareResult, CompareTask } from "./compare.ts";
import { DownloadProgress, DownloadsSnapshot } from "./downloads.ts";
import { GalleryImage, SyncState } from "./gallery.ts";
import { InstallState, NodeInstallState } from "./install.ts";
import { JobImage, JobProgress, QueueSnapshot } from "./jobs.ts";
import { LookupState } from "./models.ts";
import { DuplicateCheckState, TrainerInstallState, TrainingJob } from "./training.ts";

export const LIVE_TOPICS = [
  "comfy",
  "system",
  "jobs",
  "logs",
  "gallery",
  "install",
  "downloads",
  "batch",
  "compare",
  "training",
  /** A training job's log lines as they're written (while its Log view is open). */
  "training-log",
] as const;
export const LiveTopic = z.enum(LIVE_TOPICS);
export type LiveTopic = z.infer<typeof LiveTopic>;

export const AppError = z.object({
  id: z.string(),
  at: z.number(),
  source: z.enum(["comfy", "job", "server"]),
  title: z.string(),
  detail: z.string(),
});
export type AppError = z.infer<typeof AppError>;

export const ServerMessage = z.discriminatedUnion("t", [
  z.object({
    t: z.literal("hello"),
    comfy: ComfyStatus,
    queue: QueueSnapshot,
    profileId: z.string().nullable(),
    downloads: DownloadsSnapshot.optional(),
  }),
  z.object({ t: z.literal("comfy.status"), status: ComfyStatus }),
  z.object({ t: z.literal("comfy.log"), lines: z.array(ComfyLogLine) }),
  z.object({ t: z.literal("system"), stats: SystemStats }),
  z.object({ t: z.literal("queue"), queue: QueueSnapshot }),
  z.object({
    t: z.literal("job.progress"),
    jobId: z.string(),
    seq: z.number().int(),
    progress: JobProgress,
  }),
  z.object({ t: z.literal("job.image"), jobId: z.string(), image: JobImage }),
  z.object({ t: z.literal("error"), error: AppError }),
  z.object({ t: z.literal("profile.switched"), profileId: z.string() }),
  /** A finished job's image was indexed (newest first in the default view). */
  z.object({ t: z.literal("gallery.added"), image: GalleryImage }),
  /** Images were trashed, restored, favorited or re-indexed: lists should refetch. */
  z.object({ t: z.literal("gallery.changed") }),
  z.object({ t: z.literal("gallery.sync"), sync: SyncState }),
  z.object({ t: z.literal("install"), install: InstallState }),
  /** Custom node packs being installed into the managed slot. */
  z.object({ t: z.literal("nodes.install"), install: NodeInstallState }),
  /** The LoRA trainer (ai-toolkit) being installed (ADR-0023). */
  z.object({ t: z.literal("trainer.install"), install: TrainerInstallState }),
  /** A training job's state or progress changed. */
  z.object({ t: z.literal("training.job"), job: TrainingJob }),
  /** A dataset's duplicate check moved on, finished or stopped. */
  z.object({ t: z.literal("training.duplicates"), name: z.string(), check: DuplicateCheckState }),
  /** A running job wrote new samples or checkpoints into its output/. */
  z.object({ t: z.literal("training.files"), name: z.string() }),
  /** New lines of the running job's logs/log.txt: bytes `from` to `to` of the file. */
  z.object({
    t: z.literal("training.log"),
    name: z.string(),
    from: z.number(),
    to: z.number(),
    text: z.string(),
  }),
  /** Model files were renamed, moved, downloaded or matched on Civitai. */
  z.object({ t: z.literal("models.changed") }),
  /** Background hashing and Civitai lookup of local models. */
  z.object({ t: z.literal("models.lookup"), lookup: LookupState }),
  /** A file or folder in the open profile's wildcards folders changed: lists and the open file
   * should refetch. */
  z.object({ t: z.literal("wildcards.changed") }),
  /** The download queue changed (added, started, finished, removed). */
  z.object({ t: z.literal("downloads"), downloads: DownloadsSnapshot }),
  /** Bytes received, batched a few times a second. */
  z.object({ t: z.literal("download.progress"), items: z.array(DownloadProgress) }),
  /** A workflow was saved from ComfyUI (blombo-bridge): lists and the open workflow refetch. */
  z.object({
    t: z.literal("workflow.saved"),
    workflowId: z.string(),
    name: z.string(),
    /** Saved as a new workflow ("Save as copy", "Send to Blombo"). */
    created: z.boolean(),
    report: ResyncReport.nullable(),
  }),
  /** The batch runner started, finished or stopped (the whole run). */
  z.object({ t: z.literal("batch"), run: BatchRun.nullable() }),
  /** One file of the running batch changed. */
  z.object({ t: z.literal("batch.item"), batchId: z.string(), item: BatchItem }),
  /** A comparison was made, changed, started or stopped (null task: removed). */
  z.object({ t: z.literal("compare"), id: z.string(), task: CompareTask.nullable() }),
  /** One combination's run changed. */
  z.object({
    t: z.literal("compare.result"),
    id: z.string(),
    result: CompareResult,
    running: z.boolean(),
  }),
]);
export type ServerMessage = z.infer<typeof ServerMessage>;

export const ClientMessage = z.discriminatedUnion("t", [
  z.object({ t: z.literal("subscribe"), topics: z.array(LiveTopic) }),
  z.object({ t: z.literal("unsubscribe"), topics: z.array(LiveTopic) }),
  /** Sent when the window is shown or hidden, so stats sampling can pause. */
  z.object({ t: z.literal("visible"), visible: z.boolean() }),
]);
export type ClientMessage = z.infer<typeof ClientMessage>;

/* ── binary preview frames ───────────────────────────────────────────────────
 * [0..3] job seq (uint32, big-endian) · [4] image kind · [5..] image bytes.
 * ComfyUI's previews are already JPEG or PNG, so they are passed through unchanged.
 */

export const PREVIEW_KINDS = { 1: "image/jpeg", 2: "image/png", 3: "image/webp" } as const;
export type PreviewKind = keyof typeof PREVIEW_KINDS;
export const PREVIEW_HEADER_BYTES = 5;

export function encodePreviewFrame(
  jobSeq: number,
  kind: PreviewKind,
  image: Uint8Array,
): Uint8Array {
  const out = new Uint8Array(PREVIEW_HEADER_BYTES + image.byteLength);
  new DataView(out.buffer).setUint32(0, jobSeq >>> 0, false);
  out[4] = kind;
  out.set(image, PREVIEW_HEADER_BYTES);
  return out;
}

export function decodePreviewFrame(
  data: ArrayBuffer | Uint8Array,
): { jobSeq: number; mime: string; image: Uint8Array } | null {
  const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
  if (bytes.byteLength <= PREVIEW_HEADER_BYTES) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const kind = bytes[4] as PreviewKind;
  const mime = PREVIEW_KINDS[kind];
  if (!mime) return null;
  return { jobSeq: view.getUint32(0, false), mime, image: bytes.subarray(PREVIEW_HEADER_BYTES) };
}
