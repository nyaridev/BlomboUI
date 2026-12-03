/**
 * The live bus client (ADR-0008): one WebSocket per window at /api/live, reconnecting with
 * backoff. Messages land in the `useLive` store; components select the smallest slice they
 * need (a progress number, the ComfyUI state), so a progress tick never re-renders the queue.
 * Preview frames are decoded off the main paint with createImageBitmap.
 */
import type { BatchRun } from "@shared/batch";
import type { ResyncReport } from "@shared/bridge";
import type { ComfyLogLine, ComfyStatus, SystemStats } from "@shared/comfy";
import type { CompareTask } from "@shared/compare";
import type { Download, DownloadProgress } from "@shared/downloads";
import type { GalleryImage, SyncState } from "@shared/gallery";
import type { InstallState, NodeInstallState } from "@shared/install";
import type { JobProgress, QueueSnapshot } from "@shared/jobs";
import {
  type AppError,
  type ClientMessage,
  decodePreviewFrame,
  type LiveTopic,
  ServerMessage,
} from "@shared/live";
import type { LookupState } from "@shared/models";
import type { TrainerInstallState, TrainingJob, TrainingOverview } from "@shared/training";
import { create } from "zustand";
import { type GalleryPages, qk, queryClient } from "./queries";
import { reopenProfile, useSession } from "./session";

export interface LivePreview {
  jobSeq: number;
  bitmap: ImageBitmap;
}

interface LiveState {
  connected: boolean;
  comfy: ComfyStatus | null;
  stats: SystemStats | null;
  queue: QueueSnapshot;
  /** Step progress of the running job, kept apart from `queue` so ticks stay cheap. */
  progress: { jobId: string; seq: number; progress: JobProgress } | null;
  preview: LivePreview | null;
  errors: AppError[];
  logs: ComfyLogLine[];
  /** Gallery folder scan progress (while a gallery view follows the topic). */
  gallerySync: SyncState | null;
  /** Images added since the open gallery list was loaded, for lists that can't show them. */
  galleryNew: number;
  /** The ComfyUI installer, while an installer view is open. */
  install: InstallState | null;
  /** Custom node packs being installed for a stage (follows the same topic). */
  nodeInstall: NodeInstallState | null;
  /** The LoRA trainer (OneTrainer) being installed (follows the same topic). */
  trainerInstall: TrainerInstallState | null;
  /** Training jobs as they last changed, by name (while the Training tab follows the topic). */
  trainingJobs: Record<string, TrainingJob>;
  /** The last piece of a running job's log (while a Log view follows `training-log`). */
  trainingLog: { name: string; from: number; to: number; text: string } | null;
  /** The download queue: running, queued and paused first, then this session's finished ones. */
  downloads: Download[];
  /** Bytes and speed of running downloads, kept apart so ticks don't re-render lists. */
  downloadProgress: Record<string, DownloadProgress>;
  /** Background hashing and Civitai matching of local models. */
  lookup: LookupState | null;
  /** The batch runner's current or last run (while a batch view follows the topic). */
  batch: BatchRun | null;
  /** The last workflow saved from ComfyUI (blombo-bridge), for a toast in this window. */
  bridgeSaved: {
    at: number;
    workflowId: string;
    name: string;
    created: boolean;
    report: ResyncReport | null;
  } | null;
}

export const useLive = create<LiveState>(() => ({
  connected: false,
  comfy: null,
  stats: null,
  queue: { jobs: [], loop: false, waiting: false, held: false },
  progress: null,
  preview: null,
  errors: [],
  logs: [],
  gallerySync: null,
  galleryNew: 0,
  install: null,
  nodeInstall: null,
  trainerInstall: null,
  trainingJobs: {},
  trainingLog: null,
  downloads: [],
  downloadProgress: {},
  lookup: null,
  batch: null,
  bridgeSaved: null,
}));

const BASE_TOPICS: LiveTopic[] = ["comfy", "system", "jobs", "downloads"];
const BACKOFF_MS = [400, 1000, 2000, 4000, 8000];
const MAX_LOGS = 2000;

let socket: WebSocket | null = null;
let started = false;
let attempt = 0;
const extra = new Map<LiveTopic, number>();

function send(msg: ClientMessage): void {
  if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify(msg));
}

function sendVisible(): void {
  send({ t: "visible", visible: document.visibilityState === "visible" });
}

/** Open the bus once per window (the Shell calls this when a profile is open). */
export function startLive(): void {
  if (started) return;
  started = true;
  document.addEventListener("visibilitychange", sendVisible);
  connect();
}

function connect(): void {
  const proto = location.protocol === "https:" ? "wss" : "ws";
  const ws = new WebSocket(`${proto}://${location.host}/api/live`);
  ws.binaryType = "arraybuffer";
  socket = ws;
  ws.onopen = () => {
    attempt = 0;
    useLive.setState({ connected: true });
    send({ t: "subscribe", topics: [...BASE_TOPICS, ...extra.keys()] });
    sendVisible();
    // Back after a drop (sleep, a server restart): what was announced meanwhile was missed.
    if (everOpen) {
      // Jobs heard of before the drop may have changed since: the list is the server's again.
      useLive.setState({ trainingJobs: {} });
      for (const key of RESYNC_KEYS) void queryClient.invalidateQueries({ queryKey: [key] });
    }
    everOpen = true;
  };
  ws.onmessage = (e) => {
    if (typeof e.data === "string") onJson(e.data);
    else void onBinary(e.data as ArrayBuffer);
  };
  ws.onclose = () => {
    if (socket !== ws) return;
    socket = null;
    useLive.setState({ connected: false });
    const delay = BACKOFF_MS[Math.min(attempt++, BACKOFF_MS.length - 1)];
    setTimeout(connect, delay);
  };
}

let everOpen = false;
/** Server data that changes with bus messages; refetched after a reconnect. */
const RESYNC_KEYS = [
  "gallery",
  "history",
  "workflows",
  "workflow",
  "download-history",
  "error-log",
  "training",
];

/**
 * What a topic keeps in the store. Nobody follows it any more, so it stops being updated: drop
 * it, so the next view that follows the topic starts from the server's snapshot, not a stale run.
 */
const TOPIC_STATE: Partial<Record<LiveTopic, () => void>> = {
  batch: () => useLive.setState({ batch: null }),
  install: () => useLive.setState({ install: null, nodeInstall: null, trainerInstall: null }),
  gallery: () => useLive.setState({ gallerySync: null }),
  training: () => useLive.setState({ trainingJobs: {} }),
  "training-log": () => useLive.setState({ trainingLog: null }),
  // Not updated while nobody follows: the next view reads the server's list again.
  compare: () => void queryClient.invalidateQueries({ queryKey: ["compare"] }),
};

/** Follow an extra topic while a component is mounted (e.g. logs while the log view is open). */
export function followTopic(topic: LiveTopic): () => void {
  const n = extra.get(topic) ?? 0;
  extra.set(topic, n + 1);
  if (n === 0) send({ t: "subscribe", topics: [topic] });
  return () => {
    const left = (extra.get(topic) ?? 1) - 1;
    if (left > 0) extra.set(topic, left);
    else {
      extra.delete(topic);
      send({ t: "unsubscribe", topics: [topic] });
      TOPIC_STATE[topic]?.();
    }
  };
}

/**
 * A job as a request's answer has it (a settings save). The bus says the same, but a view that
 * shows the answer doesn't wait for it, or miss it while the socket is down. The live entry is
 * only replaced, never made: with nobody following the topic it would stay behind.
 */
export function takeSavedJob(job: TrainingJob): void {
  queryClient.setQueryData<TrainingOverview>(
    qk.training(useSession.getState().profileId),
    (o) => o && { ...o, jobs: o.jobs.map((j) => (j.name === job.name ? job : j)) },
  );
  const { trainingJobs } = useLive.getState();
  if (trainingJobs[job.name])
    useLive.setState({ trainingJobs: { ...trainingJobs, [job.name]: job } });
}

export function dismissErrors(): void {
  useLive.setState({ errors: [] });
}

/** Seed the log view with what the server already has. */
export function setLogs(lines: ComfyLogLine[]): void {
  useLive.setState({ logs: lines.slice(-MAX_LOGS) });
}

function onJson(text: string): void {
  let parsed: ReturnType<typeof ServerMessage.safeParse>;
  try {
    parsed = ServerMessage.safeParse(JSON.parse(text));
  } catch {
    return;
  }
  if (!parsed.success) return;
  const msg = parsed.data;
  const s = useLive.getState();
  switch (msg.t) {
    case "hello": {
      useLive.setState({ comfy: msg.comfy, queue: msg.queue });
      const mine = useSession.getState().profileId;
      // No profile open on the server: it restarted. (Another window switching is not this.)
      if (mine && msg.profileId === null) reopenProfile(mine);
      if (msg.downloads) onDownloads(msg.downloads.items);
      break;
    }
    case "comfy.status": {
      const wasRunning = s.comfy?.state === "running";
      useLive.setState({ comfy: msg.status });
      // Fresh model lists and choices once ComfyUI (re)connects.
      if (msg.status.state === "running" && !wasRunning) {
        void queryClient.invalidateQueries({ queryKey: qk.modelsAll });
        void queryClient.invalidateQueries({ queryKey: ["workflow"] });
        void queryClient.invalidateQueries({ queryKey: ["stage-report"] });
        void queryClient.invalidateQueries({ queryKey: ["batch-check"] });
        void queryClient.invalidateQueries({ queryKey: ["workflow-health"] });
      }
      // Whether the bridge is loaded can only change when ComfyUI (re)starts.
      if (msg.status.state !== s.comfy?.state)
        void queryClient.invalidateQueries({ queryKey: ["bridge-status"] });
      break;
    }
    case "system":
      useLive.setState({ stats: msg.stats });
      break;
    case "queue": {
      const running = msg.queue.jobs.find((j) => j.state === "running");
      // A run left the queue: the job log, stats and prompt history have a new row.
      const before = new Map(s.queue.jobs.map((j) => [j.id, j.state]));
      const live = (state: string | undefined) => state === "queued" || state === "running";
      // A node may have downloaded the model it ran with.
      if (msg.queue.jobs.some((j) => !live(j.state) && live(before.get(j.id)))) {
        void queryClient.invalidateQueries({ queryKey: ["history"] });
        void queryClient.invalidateQueries({ queryKey: ["downloaded-choices"] });
      }
      useLive.setState({
        queue: msg.queue,
        progress: running && s.progress?.jobId === running.id ? s.progress : null,
      });
      break;
    }
    case "job.progress":
      useLive.setState({ progress: { jobId: msg.jobId, seq: msg.seq, progress: msg.progress } });
      break;
    case "job.image": {
      const jobs = s.queue.jobs.map((j) =>
        j.id === msg.jobId && !j.images.some((i) => i.filename === msg.image.filename)
          ? { ...j, images: [...j.images, msg.image] }
          : j,
      );
      useLive.setState({ queue: { ...s.queue, jobs } });
      break;
    }
    case "error":
      useLive.setState({ errors: [msg.error, ...s.errors].slice(0, 50) });
      void queryClient.invalidateQueries({ queryKey: ["error-log"] });
      break;
    case "comfy.log":
      useLive.setState({ logs: [...s.logs, ...msg.lines].slice(-MAX_LOGS) });
      break;
    case "profile.switched":
      void queryClient.invalidateQueries({ queryKey: ["workflows"] });
      void queryClient.invalidateQueries({ queryKey: ["layouts"] });
      break;
    case "gallery.added":
      onGalleryAdded(msg.image);
      break;
    case "gallery.changed":
      useLive.setState({ galleryNew: 0 });
      void queryClient.invalidateQueries({ queryKey: ["gallery"] });
      break;
    case "gallery.sync": {
      const wasRunning = s.gallerySync?.running;
      useLive.setState({ gallerySync: msg.sync });
      if (wasRunning && !msg.sync.running)
        void queryClient.invalidateQueries({ queryKey: ["gallery"] });
      break;
    }
    case "install":
      useLive.setState({ install: msg.install });
      if (msg.install.state === "done")
        void queryClient.invalidateQueries({ queryKey: qk.comfySlots });
      break;
    case "nodes.install": {
      const was = s.nodeInstall?.state;
      useLive.setState({ nodeInstall: msg.install });
      // Finished (or failed after changing the slot): ComfyUI's nodes may differ now.
      if (was === "running" && msg.install.state !== "running") {
        void queryClient.invalidateQueries({ queryKey: ["stage-report"] });
        void queryClient.invalidateQueries({ queryKey: ["batch-check"] });
        void queryClient.invalidateQueries({ queryKey: ["workflow-health"] });
        void queryClient.invalidateQueries({ queryKey: ["comfy-speed"] });
        if (msg.install.build) void queryClient.invalidateQueries({ queryKey: qk.comfySlots });
      }
      break;
    }
    case "trainer.install":
      useLive.setState({ trainerInstall: msg.install });
      if (msg.install.state !== "running")
        void queryClient.invalidateQueries({ queryKey: qk.trainer });
      break;
    case "training.job": {
      const was = s.trainingJobs[msg.job.name]?.job.status;
      useLive.setState({ trainingJobs: { ...s.trainingJobs, [msg.job.name]: msg.job } });
      // A new state (not just progress): lists and counts read the server again.
      if (was !== msg.job.job.status)
        void queryClient.invalidateQueries({ queryKey: ["training"] });
      break;
    }
    case "training.duplicates":
      queryClient.setQueryData(
        qk.datasetDuplicates(useSession.getState().profileId, msg.name),
        msg.check,
      );
      break;
    case "training.files":
      // New samples or checkpoints: the job's results and the list's covers.
      void queryClient.invalidateQueries({ queryKey: ["training"] });
      break;
    case "training.log": {
      const { t: _, ...piece } = msg;
      useLive.setState({ trainingLog: piece });
      break;
    }
    case "models.changed":
      void queryClient.invalidateQueries({ queryKey: ["local-models"] });
      // A model you now have can make Civitai images show in the model and LoRA filters.
      void queryClient.invalidateQueries({
        queryKey: ["gallery"],
        predicate: (q) => q.queryKey[2] === "facets",
      });
      void queryClient.invalidateQueries({ queryKey: qk.modelsAll });
      // The workflow carries ComfyUI's choices, which mark a model card as missing.
      void queryClient.invalidateQueries({ queryKey: ["workflow"] });
      // A downloaded detector or ControlNet model can fix a stage.
      void queryClient.invalidateQueries({ queryKey: ["stage-report"] });
      void queryClient.invalidateQueries({ queryKey: ["batch-check"] });
      void queryClient.invalidateQueries({ queryKey: ["workflow-health"] });
      break;
    case "wildcards.changed":
      // The open file refetches too: its editor shows the new text unless it has unsaved edits.
      for (const key of ["wildcard-tree", "wildcards", "wildcard-file", "wildcard-info"])
        void queryClient.invalidateQueries({ queryKey: [key] });
      void queryClient.invalidateQueries({
        queryKey: qk.modelMarks(useSession.getState().profileId),
      });
      break;
    case "models.lookup":
      useLive.setState({ lookup: msg.lookup });
      break;
    case "downloads":
      onDownloads(msg.downloads.items);
      break;
    case "workflow.saved":
      void queryClient.invalidateQueries({ queryKey: ["workflows"] });
      void queryClient.invalidateQueries({ queryKey: ["workflow"] });
      void queryClient.invalidateQueries({ queryKey: ["stage-report"] });
      void queryClient.invalidateQueries({ queryKey: ["batch-check"] });
      void queryClient.invalidateQueries({ queryKey: ["workflow-health"] });
      useLive.setState({
        bridgeSaved: {
          at: Date.now(),
          workflowId: msg.workflowId,
          name: msg.name,
          created: msg.created,
          report: msg.report,
        },
      });
      break;
    case "batch":
      useLive.setState({ batch: msg.run });
      break;
    case "batch.item": {
      const run = s.batch;
      if (!run || run.id !== msg.batchId) break;
      const items = run.items.slice();
      items[msg.item.index] = msg.item;
      useLive.setState({ batch: { ...run, items } });
      break;
    }
    case "compare": {
      const key = qk.compare(useSession.getState().profileId);
      const task = msg.task;
      queryClient.setQueryData<CompareTask[]>(key, (old) =>
        old
          ? task
            ? [task, ...old.filter((t) => t.id !== msg.id)]
            : old.filter((t) => t.id !== msg.id)
          : old,
      );
      break;
    }
    case "compare.result": {
      const key = qk.compare(useSession.getState().profileId);
      queryClient.setQueryData<CompareTask[]>(key, (old) =>
        old?.map((t) =>
          t.id === msg.id
            ? {
                ...t,
                running: msg.running,
                results: t.results.map((r) => (r.key === msg.result.key ? msg.result : r)),
              }
            : t,
        ),
      );
      break;
    }
    case "download.progress": {
      const next = { ...s.downloadProgress };
      for (const p of msg.items) next[p.id] = p;
      useLive.setState({ downloadProgress: next });
      break;
    }
  }
}

/**
 * A new queue snapshot. When a download finishes, what depends on the models folder refetches:
 * Civitai pages (installed marks), the Manager store (installed state) and the history.
 */
function onDownloads(items: Download[]): void {
  const prev = new Map(useLive.getState().downloads.map((d) => [d.id, d.state]));
  const progress = useLive.getState().downloadProgress;
  const kept: Record<string, DownloadProgress> = {};
  for (const d of items)
    if (d.state === "running" && progress[d.id]) kept[d.id] = progress[d.id] as DownloadProgress;
  useLive.setState({ downloads: items, downloadProgress: kept });
  const changed = items.some((d) => prev.get(d.id) !== d.state);
  if (!changed) return;
  void queryClient.invalidateQueries({ queryKey: ["download-history"] });
  if (items.some((d) => d.state === "done" && prev.has(d.id) && prev.get(d.id) !== "done")) {
    void queryClient.invalidateQueries({ queryKey: ["catalog"] });
    void queryClient.invalidateQueries({
      queryKey: ["civitai"],
      predicate: (q) => q.queryKey[2] === "model",
    });
    void queryClient.invalidateQueries({ queryKey: ["download-plan"] });
  }
}

/**
 * A new image: lists showing everything newest-first get it on top at once; filtered or
 * differently sorted lists count it so the view can offer to refresh.
 */
function onGalleryAdded(image: GalleryImage): void {
  const profileId = useSession.getState().profileId;
  let shown = false;
  for (const [key, data] of queryClient.getQueriesData<GalleryPages>({
    queryKey: [...qk.gallery(profileId), "images"],
  })) {
    const q = (key[3] ?? {}) as Record<string, unknown>;
    const plain =
      (q.library === "all" || q.library === image.library) &&
      !q.q &&
      !q.model &&
      !q.lora &&
      !q.rating &&
      !q.tag &&
      !q.collection &&
      q.favorites !== "1" &&
      (typeof q.origins !== "string" || q.origins.split(",").includes(image.origin)) &&
      (q.sort ?? "newest") === "newest";
    if (!plain || !data?.pages[0]) continue;
    // A file written again (same path) moves to the top with its new thumbnail.
    const known = data.pages.some((p) => p.items.some((i) => i.id === image.id));
    const pages = data.pages.map((p) => ({
      ...p,
      items: p.items.filter((i) => i.id !== image.id),
    }));
    const first = pages[0] as (typeof pages)[number];
    queryClient.setQueryData<GalleryPages>(key, {
      ...data,
      pages: [
        { ...first, items: [image, ...first.items], total: first.total + (known ? 0 : 1) },
        ...pages.slice(1),
      ],
    });
    shown = true;
  }
  if (!shown) useLive.setState((st) => ({ galleryNew: st.galleryNew + 1 }));
  void queryClient.invalidateQueries({ queryKey: qk.galleryOverview(profileId) });
  void queryClient.invalidateQueries({ queryKey: qk.galleryHome(profileId) });
}

async function onBinary(data: ArrayBuffer): Promise<void> {
  const frame = decodePreviewFrame(data);
  if (!frame) return;
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(new Blob([frame.image as BlobPart], { type: frame.mime }));
  } catch {
    return;
  }
  const prev = useLive.getState().preview;
  useLive.setState({ preview: { jobSeq: frame.jobSeq, bitmap } });
  prev?.bitmap.close();
}
