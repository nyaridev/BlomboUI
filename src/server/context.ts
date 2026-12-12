/**
 * Builds the server's services and wires them together: the supervisor's ComfyUI events feed
 * the job queue and the live bus, the bus decides when GPU stats are sampled and logs are
 * followed, finished images go into the gallery index, finished downloads refresh the model
 * lists, and opening a profile points everything (ComfyUI, the profile database, the model
 * * list, the download queue, the Civitai lookup and site) at that profile. Custom node packs installed
 * for a stage refresh ComfyUI's node list and the stage checks.
 */
import { randomUUID } from "node:crypto";
import path from "node:path";
import { CIVITAI_SITE_URLS } from "../shared/civitai.ts";
import type { AppError } from "../shared/live.ts";
import type { RenameChange } from "../shared/prompt/renames.ts";
import { loraWeights } from "../shared/scripts.ts";
import { ModelSettings, type Settings } from "../shared/settings.ts";
import { SAGE_PACK } from "../shared/speed.ts";
import { GGUF_PACK, SVDQUANT_PACK } from "../shared/workflow/packs.ts";
import type { ServerConfig } from "./config.ts";
import { ProfileDbs } from "./db/profileDb.ts";
import { AutocompleteService } from "./services/autocomplete.ts";
import { ProfileBackup } from "./services/backup.ts";
import { BatchService } from "./services/batch.ts";
import { BridgeService } from "./services/bridge.ts";
import { CivitaiApi } from "./services/civitai/api.ts";
import { ImageProxy } from "./services/civitai/images.ts";
import { CivitaiService } from "./services/civitai/index.ts";
import { installBridge } from "./services/comfy/bridge.ts";
import { fakeInstallOps } from "./services/comfy/fixtures/fake-install-ops.ts";
import { ComfyInstaller } from "./services/comfy/installer.ts";
import { NodePackInstaller } from "./services/comfy/nodepacks.ts";
import { applyPackConfigs, readPackConfigs } from "./services/comfy/packconfig.ts";
import { OWN_SLOT } from "./services/comfy/slots.ts";
import { gpuMemoryTotal, StatsSampler } from "./services/comfy/stats.ts";
import { ComfySupervisor } from "./services/comfy/supervisor.ts";
import { CompareService } from "./services/compare.ts";
import { DevInfoService } from "./services/devinfo.ts";
import { DownloadQueue } from "./services/downloads.ts";
import { ImportService } from "./services/gallery/imports.ts";
import { GalleryService } from "./services/gallery/index.ts";
import { GlobalService } from "./services/global.ts";
import { HistoryService } from "./services/history.ts";
import { JobQueue } from "./services/jobs.ts";
import { LayoutService } from "./services/layouts.ts";
import { LeftoverService } from "./services/leftovers.ts";
import { LiveBus } from "./services/live.ts";
import { LongVideoService } from "./services/longvideo.ts";
import { ModelLookup } from "./services/lookup.ts";
import { ManagerCatalog } from "./services/manager.ts";
import { ModelService } from "./services/models.ts";
import { NodeMap } from "./services/nodemap.ts";
import { OutputSaver } from "./services/outputs.ts";
import { ProfileService } from "./services/profiles.ts";
import { ScopeService } from "./services/scopes.ts";
import { ScriptService } from "./services/scripts.ts";
import { SettingsService } from "./services/settings.ts";
import { SnippetService } from "./services/snippets.ts";
import { StageService } from "./services/stages.ts";
import { TrainingHub } from "./services/training/hub.ts";
import { TrainerInstaller } from "./services/training/installer.ts";
import { TrainingJobs } from "./services/training/jobs.ts";
import { TrainingParts } from "./services/training/parts.ts";
import { TrainingRunner } from "./services/training/runner.ts";
import { TrashService } from "./services/trash.ts";
import { WildcardPictures } from "./services/wildcardpics.ts";
import { WildcardWatcher } from "./services/wildcardwatch.ts";
import { WorkflowCheck } from "./services/workflowcheck.ts";
import { installPreset, listPresets } from "./services/workflows/presets.ts";
import { WorkflowService } from "./services/workflows/store.ts";

export interface Services {
  config: ServerConfig;
  /** What a workflow needs that ComfyUI doesn't have, and the fixes (ADR-0018). */
  workflowCheck: WorkflowCheck;
  /** The dev-only Saved data view (routes registered in dev mode only). */
  devInfo: DevInfoService;
  profiles: ProfileService;
  supervisor: ComfySupervisor;
  workflows: WorkflowService;
  queue: JobQueue;
  bus: LiveBus;
  settings: SettingsService;
  gallery: GalleryService;
  imports: ImportService;
  models: ModelService;
  global: GlobalService;
  installer: ComfyInstaller;
  nodePacks: NodePackInstaller;
  /** Installs the pinned OneTrainer for LoRA training (ADR-0024). */
  trainer: TrainerInstaller;
  /** The Hugging Face key and repo access checks for training. */
  trainingHub: TrainingHub;
  /** Training jobs in the open profile's training folders. */
  trainingJobs: TrainingJobs;
  /** Get base model: a training preset's parts and their downloads. */
  trainingParts: TrainingParts;
  /** Runs training jobs one at a time. */
  training: TrainingRunner;
  dbs: ProfileDbs;
  civitai: CivitaiService;
  lookup: ModelLookup;
  catalog: ManagerCatalog;
  downloads: DownloadQueue;
  layouts: LayoutService;
  stages: StageService;
  autocomplete: AutocompleteService;
  bridge: BridgeService;
  scripts: ScriptService;
  longVideo: LongVideoService;
  compare: CompareService;
  wildcardPictures: WildcardPictures;
  /** Wildcard names changed: their pictures and favorites follow. */
  wildcardsRenamed: (changes: RenameChange[]) => Promise<void>;
  leftovers: LeftoverService;
  trash: TrashService;
  batch: BatchService;
  history: HistoryService;
  snippets: SnippetService;
  scopes: ScopeService;
  backup: ProfileBackup;
  /** Install starter presets into a new profile; unknown ids are skipped with a warning. */
  installPresets: (profileId: string, presetIds: string[]) => Promise<void>;
  shutdown: () => Promise<void>;
}

export function createServices(config: ServerConfig): Services {
  const profiles = new ProfileService(config);
  const workflows = new WorkflowService(profiles);
  // ComfyUI's page reaches this server here (the bridge's Save to Blombo, Send to Blombo).
  const apiOrigin = `http://${config.host}:${config.port}`;
  const bridgeSource = path.join(config.root, "src", "comfy-bridge");
  // Models and wildcards shared with every profile (ADR-0026); the bridge reads it too.
  const globalFile = path.join(config.dataDir, "global.json");
  const supervisor = new ComfySupervisor({
    runtimeDir: config.runtimeDir,
    keepAlive: config.dev,
    // Every managed slot gets the current blombo-bridge before ComfyUI starts (ADR-0009), and
    // Blombo's own slots ComfyUI-GGUF and presets/packs' entries in installed packs (a ComfyUI
    // folder of the user's is left as it is).
    prepareSlot: async (layout) => {
      const customNodes = path.join(layout.comfyDir, "custom_nodes");
      const result = await installBridge(customNodes, {
        source: bridgeSource,
        api: apiOrigin,
        global: globalFile,
      });
      const own = layout.slot === OWN_SLOT;
      const gguf = own ? null : await nodePacks.ensureBase(layout, [GGUF_PACK]);
      const packConfig = own
        ? null
        : await applyPackConfigs(customNodes, await readPackConfigs(config.presetsDir));
      const bridgeNote = result === "current" ? null : `Blombo bridge ${result} in custom_nodes/.`;
      return [bridgeNote, gguf, packConfig].filter(Boolean).join(" ") || null;
    },
    // --fake-comfy (dev checks): the fake ComfyUI stands in for the slot's main.py and only
    // shows the stage packs that are in the slot's custom_nodes/.
    launch: config.fakeComfy
      ? (layout, args) => ({
          command: process.execPath,
          args: [
            path.join(config.root, "src/server/services/comfy/fixtures/fake-comfy.ts"),
            ...args.slice(2),
            "--step-ms",
            "120",
            "--custom-nodes",
            path.join(layout.comfyDir, "custom_nodes"),
          ],
          cwd: layout.dir,
        })
      : undefined,
  });

  // The bus greets each window with the current state; the queues are created right after.
  let queue: JobQueue | null = null;
  let downloadQueue: DownloadQueue | null = null;
  const bus = new LiveBus(() => ({
    t: "hello",
    comfy: supervisor.status(),
    queue: queue?.snapshot() ?? { jobs: [], loop: false, waiting: false, held: false },
    profileId: profiles.active,
    downloads: downloadQueue?.snapshot(),
  }));

  const settings = new SettingsService((id) => profiles.dir(id));
  const dbs = new ProfileDbs((id) => path.join(profiles.dir(id), "blombo.sqlite"));
  const cache = (...parts: string[]) => path.join(config.runtimeDir, "cache", ...parts);
  const gallery = new GalleryService({
    profiles,
    dbs,
    settings,
    runtimeDir: config.runtimeDir,
    publish: (topic, msg) => bus.publish(topic, msg),
    workflowExists: (id) =>
      workflows.get(id).then(
        () => true,
        () => false,
      ),
    localModels: () => models.list().then((l) => l.models),
  });
  // The lookup fills in models without info files; it's created after the model service.
  let lookupRef: ModelLookup | null = null;
  const modelsChanged = () => {
    supervisor.refreshObjectInfo();
    bus.publish(null, { t: "models.changed" });
  };
  // Shared models and wildcards (ADR-0026): a change refreshes every list, ComfyUI's too.
  const global = new GlobalService({
    file: globalFile,
    onChanged: () => {
      models.invalidate();
      modelsChanged();
      bus.publish(null, { t: "wildcards.changed" });
      const active = profiles.active;
      if (active)
        void profiles
          .get(active)
          .then((p) => watchWildcards(p.folders.wildcards))
          .catch(() => undefined);
    },
  });
  const sharedWildcards = (own: readonly string[]) => global.wildcardRoots(own);
  const followShared = (work: Promise<void>) =>
    work.catch((error) => console.error("[global] couldn't update the shared list:", error));
  const models = new ModelService({
    profiles,
    shared: () => global.models(),
    onPathsMoved: (moves) => followShared(global.pathsMoved(moves)),
    onPathsRemoved: (paths) => followShared(global.pathsRemoved(paths)),
    runtimeDir: config.runtimeDir,
    onChanged: () => {
      modelsChanged();
      lookupRef?.start();
    },
    lookup: (profileId, id, size, mtime) => lookupRef?.infoFor(profileId, id, size, mtime) ?? null,
    hash: (profileId, id, size, mtime) => lookupRef?.storedHash(profileId, id, size, mtime) ?? null,
    civitaiSite: () => civitaiApi.baseUrl,
    onRenamed: (kind, changes) => history.renameMarks(kind, changes),
    pictures: async () =>
      profiles.active
        ? (await settings.get(profiles.active)).models.pictures
        : ModelSettings.parse({}).pictures,
  });

  const civitaiApi = new CivitaiApi({
    baseUrl: config.civitaiUrl ?? CIVITAI_SITE_URLS.com,
    cacheDir: cache("civitai", "api"),
  });
  const images = new ImageProxy({
    dir: cache("civitai", "images"),
    civitaiOrigin: civitaiApi.origin,
  });
  const civitai = new CivitaiService({ profiles, settings, models, dbs, api: civitaiApi, images });
  const imports = new ImportService({ gallery, civitai });
  const lookup = new ModelLookup({
    profiles,
    settings,
    dbs,
    models,
    api: civitaiApi,
    allowedImage: civitai.allowedImage,
    get site() {
      return civitai.site;
    },
    publish: (topic, msg) => bus.publish(topic, msg),
    onFound: () => {
      models.invalidate();
      bus.publish(null, { t: "models.changed" });
    },
  });
  lookupRef = lookup;
  const catalog = new ManagerCatalog({
    url: config.catalogUrl,
    cacheDir: cache("manager"),
    profiles,
    hfApi: config.huggingfaceUrl ?? undefined,
  });
  const downloads = new DownloadQueue({
    profiles,
    settings,
    dbs,
    models,
    civitai,
    catalog,
    lookup,
    publish: (topic, msg) => bus.publish(topic, msg),
    onFinished: () => {
      models.invalidate();
      modelsChanged();
    },
    training: {
      root: path.join(config.runtimeDir, "cache", "training"),
      hfOrigin: new URL(config.huggingfaceUrl ?? "https://huggingface.co").origin,
      hfKey: async (id) => (await profiles.secrets(id)).huggingface.key,
    },
  });
  downloadQueue = downloads;
  // The profile picks civitai.com or civitai.red, unless --civitai fixed an address.
  const applyCivitaiSite = (s: Settings) => {
    if (!config.civitaiUrl) civitaiApi.setSite(CIVITAI_SITE_URLS[s.civitai.site]);
  };
  settings.on("updated", (profileId, next, previous) => {
    if (profileId !== profiles.active) return;
    if (next.civitai.site !== previous.civitai.site) applyCivitaiSite(next);
    if (next.civitai.downloads.parallel !== previous.civitai.downloads.parallel)
      downloads.setParallel(next.civitai.downloads.parallel);
    if (next.civitai.lookup && !previous.civitai.lookup) lookup.start();
    if (!next.civitai.lookup && previous.civitai.lookup) lookup.stop();
  });
  const installer = new ComfyInstaller(config.runtimeDir);
  installer.on("state", (install) => bus.publish("install", { t: "install", install }));
  // --fake-comfy (dev checks) fakes this install too: a made-up source zip, uv that only prints.
  const trainer = new TrainerInstaller(
    config.runtimeDir,
    config.fakeComfy ? fakeInstallOps() : undefined,
  );
  trainer.on("state", (install) => bus.publish("install", { t: "trainer.install", install }));
  installer.on("installed", (slot) => {
    const s = supervisor.status();
    // The open profile was waiting for this slot: start it now.
    if (s.mode === "managed" && s.slot === slot && s.state === "missing") void supervisor.start();
  });

  // Finished runs and errors are logged in the profile database (History, Errors, Overview).
  const history = new HistoryService({ profiles, dbs, gallery });
  const wildcardPictures = new WildcardPictures(profiles);
  const leftovers = new LeftoverService({
    profiles,
    models,
    history,
    pictures: wildcardPictures,
    sharedWildcards,
  });
  const backup = new ProfileBackup({ profiles, dbs, runtimeDir: config.runtimeDir });
  const snippets = new SnippetService(profiles);
  const scopes = new ScopeService({
    profiles,
    removePictures: (scopeId) => models.removeScopePictures(scopeId),
  });
  const reportError = (source: AppError["source"], title: string, detail: string) => {
    const error: AppError = { id: randomUUID(), at: Date.now(), source, title, detail };
    bus.publish(null, { t: "error", error });
    try {
      history.addError(error);
    } catch (e) {
      console.warn("Couldn't log an error:", e);
    }
  };

  const layouts = new LayoutService({ presetsDir: config.presetsDir, profiles });
  const stages = new StageService({
    presetsDir: config.presetsDir,
    profiles,
    workflows,
    supervisor,
    gallery,
  });
  const autocomplete = new AutocompleteService({
    presetsDir: config.presetsDir,
    profiles,
    settings,
    dbs,
    models,
    sharedWildcards,
  });

  const outputs = new OutputSaver({
    profiles,
    settings,
    ingest: (ref) => gallery.ingestOutput(ref),
  });

  queue = new JobQueue({
    sharedWildcards,
    outputs,
    supervisor,
    workflows,
    profiles,
    stages,
    recordPrompts: (texts) => void autocomplete.record(texts),
    localModels: async () => (await models.list()).models,
    svdquantFiles: (names) => models.svdquantFiles(names),
    publish: (topic, msg) => {
      bus.publish(topic, msg);
      // New outputs appear in the gallery as they land, without a rescan.
      if (msg.t === "job.image") {
        const jobId = msg.jobId;
        void gallery
          .ingestOutput(msg.image)
          .then((image) => compare.onImage(jobId, image))
          .catch((error) => console.warn("Couldn't index a new image:", error));
      }
    },
    publishBinary: (topic, frame) => bus.publishBinary(topic, frame),
    reportError,
  });
  const jobs = queue;
  jobs.on("finished", (job, run) => {
    if (run?.unhashed?.length) lookup.hashLater(run.unhashed);
    const record = () => {
      try {
        history.record(job, run);
      } catch (error) {
        console.warn("Couldn't log a finished run:", error);
      }
    };
    // A stopped run's images move to its workflow's interrupted/ folder first, so the log
    // records where they are.
    if (job.state === "interrupted" && run?.profileId) {
      const profileId = run.profileId;
      void gallery
        .markInterrupted(profileId, job.images, (ref) =>
          outputs.interruptedPath(profileId, run.vars ?? {}, ref),
        )
        .catch((error) => console.warn("Couldn't move a stopped run's images:", error))
        .finally(record);
    } else record();
  });

  jobs.holdComfy = () => installer.running || nodePacks.running || training.busy;

  // LoRA training (ADR-0023): one job at a time, and it takes the GPU. A training job waits
  // for the Generate run on ComfyUI to finish and frees ComfyUI's VRAM; new runs wait for it.
  const trainingJobs = new TrainingJobs({
    profiles,
    presetsDir: config.presetsDir,
    runtimeDir: config.runtimeDir,
    onLorasCopied: () => {
      models.invalidate();
      modelsChanged();
    },
    shared: () => global.models(),
  });
  const trainingHub = new TrainingHub({ profiles, api: config.huggingfaceUrl ?? undefined });
  const trainingParts = new TrainingParts({
    profiles,
    jobs: trainingJobs,
    hub: trainingHub,
    models,
    downloads,
    cacheDir: path.join(config.runtimeDir, "cache", "training"),
  });
  const training = new TrainingRunner({
    jobs: trainingJobs,
    hub: trainingHub,
    runtimeDir: config.runtimeDir,
    root: config.root,
    fakeTrainer: config.fakeTrainer,
    // The fake trainer needs no GPU, so dev checks may start any tier.
    gpuMemory: config.fakeTrainer ? undefined : gpuMemoryTotal,
    claimGpu: async () => {
      // shortcut: polls once a second while a Generate run finishes; use a JobQueue event if
      // that second ever matters.
      while (jobs.busy) await new Promise((resolve) => setTimeout(resolve, 1000));
      await supervisor.api?.free(true, true).catch(() => undefined);
    },
  });
  jobs.holdRuns = () => training.busy;
  training.on("job", (job) => bus.publish("training", { t: "training.job", job }));
  trainingJobs.datasets.on("duplicates", (name, check) =>
    bus.publish("training", { t: "training.duplicates", name, check }),
  );
  training.on("idle", () => jobs.resume());
  training.on("files", (ref) => bus.publish("training", { t: "training.files", name: ref.name }));
  training.on("log", (piece) => bus.publish("training-log", { t: "training.log", ...piece }));
  // Settings → Trash: each kind is put back by the service that owns it.
  const trash = new TrashService({
    profiles,
    runtimeDir: config.runtimeDir,
    galleryTrash: () => gallery.trashList(),
    emptyGallery: () => gallery.emptyTrash(),
    restore: {
      gallery: async (unit) => {
        await gallery.restore([path.basename(unit.abs)]);
        return unit.name;
      },
      "dataset-image": async (unit) =>
        trainingJobs.datasets.restore(
          await trainingJobs.datasets.find(path.basename(path.dirname(unit.abs))),
          path.basename(unit.abs),
        ),
      dataset: (unit) => trainingJobs.datasets.untrash(unit.abs),
      job: (unit) => trainingJobs.untrash(unit.abs),
      workflow: (unit) => workflows.untrash(unit.abs),
    },
  });

  void training
    .reattach()
    .catch((error) => console.warn("Couldn't pick up the last training run:", error));

  // Packs Blombo's own packages list: stages, the built-in batch workflows, and SageAttention
  // (Settings → ComfyUI → Attention).
  const knownPacks = async () => [
    SAGE_PACK,
    GGUF_PACK,
    SVDQUANT_PACK,
    ...(await stages.packages()).flatMap((s) => s.pkg.packs),
    ...(await listPresets(config.presetsDir)).flatMap((p) => p.manifest.packs),
  ];
  const nodePacks = new NodePackInstaller({
    runtimeDir: config.runtimeDir,
    // A slot on CUDA 12.8, so dev checks can switch it to 13.0.
    ops: config.fakeComfy ? fakeInstallOps(undefined, "2.11.0+cu128") : undefined,
    known: () => knownPacks(),
    blocked: () => {
      if (installer.running) return "ComfyUI is being installed. Wait for it to finish.";
      const busy = jobs.snapshot().jobs.some((j) => j.state === "running" || j.state === "queued");
      return busy
        ? "Installing restarts ComfyUI. Wait for the queue to finish (or stop it), then install."
        : null;
    },
    comfy: {
      target: () => {
        const s = supervisor.status();
        if (!profiles.active) return null;
        if (s.mode === "external") return { mode: "external", url: s.url };
        if (s.dir) return { mode: "managed", slot: OWN_SLOT, dir: s.dir };
        return s.slot ? { mode: "managed", slot: s.slot } : null;
      },
      running: () => supervisor.isRunning,
      stop: async () => {
        await supervisor.stop();
      },
      startAndWait: async (timeoutMs) => {
        const ready = supervisor.whenConnected(timeoutMs);
        await supervisor.start();
        return ready;
      },
      objectInfo: () => {
        supervisor.refreshObjectInfo();
        return supervisor.objectInfo();
      },
    },
  });
  nodePacks.on("state", (install) => bus.publish("install", { t: "nodes.install", install }));
  nodePacks.on("installed", () => {
    supervisor.refreshObjectInfo();
    supervisor.forgetSpeedInfo();
  });

  const bridge = new BridgeService({
    workflows,
    profiles,
    supervisor,
    publish: (msg) => bus.publish(null, msg),
    apiOrigin,
    source: bridgeSource,
    globalFile,
    compileView: (id, values, stages) => jobs.compileView(id, values, stages),
  });
  const scripts = new ScriptService({
    queue: jobs,
    profiles,
    outputs,
    pictures: async (id) => (await settings.get(id)).models.pictures,
    supervisor,
    publish: (msg) => bus.publish(null, msg),
    ingest: (ref) => gallery.ingestOutput(ref),
    modelFile: (kind, comfyName) => models.fileFor(kind, comfyName),
    onThumbs: () => {
      models.invalidate();
      bus.publish(null, { t: "models.changed" });
    },
  });
  const longVideo = new LongVideoService({
    queue: jobs,
    profiles,
    workflows,
    stages,
    publish: (msg) => bus.publish(null, msg),
  });
  const compare = new CompareService({
    queue: jobs,
    profiles,
    workflows,
    publish: (msg) => bus.publish("compare", msg),
    loraWeight: async () => loraWeights(await models.list()),
  });
  const batch = new BatchService({
    queue: jobs,
    workflows,
    profiles,
    supervisor,
    publish: (topic, msg) => bus.publish(topic, msg),
    runtimeDir: config.runtimeDir,
    trustedPacks: async () => (await knownPacks()).map((p) => p.url),
  });

  supervisor.on("status", (status) => {
    bus.publish("comfy", { t: "comfy.status", status });
    if (status.state === "crashed")
      reportError("comfy", "ComfyUI stopped unexpectedly", status.message ?? "");
  });
  supervisor.on("log", (lines) => bus.publish("logs", { t: "comfy.log", lines }));
  bus.on("logs", (any) => supervisor.followLogs(any));

  const stats = new StatsSampler(
    (s) => bus.publish("system", { t: "system", stats: s }),
    async () => (supervisor.api ? supervisor.api.systemStats().catch(() => null) : null),
  );
  bus.on("visible", (any) => stats.setActive(any));

  // Wildcard files changed on disk (by Blombo or anything else) reach every window.
  const wildcardWatch = new WildcardWatcher(() => bus.publish(null, { t: "wildcards.changed" }));
  // Shared files' folders too (ADR-0026), so another profile's edit to one reaches the pickers.
  const watchWildcards = async (folders: readonly { path: string }[]) => {
    const own = folders.map((f) => f.path);
    const shared = await sharedWildcards(own).catch(() => []);
    wildcardWatch.watch([...own, ...shared.map((r) => r.path)]);
  };

  profiles.on("opened", (profile, previousId) => {
    void (async () => {
      await workflows.flush();
      applyCivitaiSite(await settings.get(profile.id));
      if (previousId !== profile.id) {
        await jobs.reset();
        lookup.stop();
      }
      models.invalidate();
      await watchWildcards(profile.folders.wildcards);
      await gallery.open(profile.id);
      gallery.startSync();
      downloads.restore(profile.id);
      await supervisor.applyProfile(profile);
      bus.publish(null, { t: "profile.switched", profileId: profile.id });
      // Matching local models on Civitai waits a moment so the gallery sync goes first.
      setTimeout(() => {
        if (profiles.active === profile.id) lookup.start();
      }, 4000).unref();
    })().catch((error) => console.error("Opening the profile failed:", error));
  });
  // Removing a profile: stop what still uses its folder (Windows can't move open files, and a
  // late write would bring the folder back).
  profiles.beforeRemove = async (id) => {
    if (profiles.active === id) {
      await jobs.reset();
      lookup.stop();
      wildcardWatch.close();
      await gallery.close();
    }
    downloads.dropProfile(id);
    dbs.close(id);
    settings.forget(id);
  };
  profiles.on("updated", (profile, previous) => {
    if (profile.id !== profiles.active) return;
    void supervisor.applyProfile(profile, "flag").catch((error) => console.error(error));
    models.invalidate();
    void watchWildcards(profile.folders.wildcards);
    // An output folder whose id changed (same path) keeps its gallery rows and marks.
    const renamed = previous.folders.outputs.flatMap((before) => {
      const after = profile.folders.outputs.find((f) => f.path === before.path);
      return after && after.id !== before.id ? [[before.id, after.id] as const] : [];
    });
    if (JSON.stringify(previous.folders.outputs) !== JSON.stringify(profile.folders.outputs))
      void (async () => {
        for (const [from, to] of renamed) await gallery.relabelLibrary(from, to);
      })()
        .catch((error) => console.error("Couldn't move the gallery's marks to the new id:", error))
        .finally(() => gallery.startSync());
    lookup.start();
  });

  const workflowCheck = new WorkflowCheck({
    workflows,
    supervisor,
    installer: nodePacks,
    downloads,
    catalog,
    nodeMap: new NodeMap({ catalogUrl: config.catalogUrl, cacheDir: cache("manager") }),
    known: () => knownPacks(),
    svdquantFiles: (names) => models.svdquantFiles(names),
    huggingface: config.huggingfaceUrl,
    presetsDir: config.presetsDir,
  });

  return {
    config,
    workflowCheck,
    devInfo: new DevInfoService({ profiles, dbs, gallery }),
    profiles,
    supervisor,
    workflows,
    queue: jobs,
    bus,
    settings,
    gallery,
    imports,
    models,
    global,
    installer,
    nodePacks,
    trainer,
    trainingHub,
    trainingJobs,
    trainingParts,
    training,
    dbs,
    civitai,
    lookup,
    catalog,
    downloads,
    layouts,
    stages,
    autocomplete,
    bridge,
    scripts,
    longVideo,
    compare,
    wildcardPictures,
    wildcardsRenamed: async (changes) => {
      await wildcardPictures.rename(changes);
      history.renameMarks("wildcards", changes);
    },
    leftovers,
    trash,
    batch,
    history,
    snippets,
    scopes,
    backup,
    installPresets: async (profileId, presetIds) => {
      for (const id of presetIds) {
        try {
          await installPreset(config.presetsDir, workflows, id, profileId);
        } catch (error) {
          console.warn(
            `Preset "${id}" wasn't installed: ${error instanceof Error ? error.message : error}`,
          );
        }
      }
    },
    shutdown: async () => {
      stats.setActive(false);
      installer.cancel();
      nodePacks.cancel();
      trainer.cancel();
      training.shutdown();
      downloads.shutdown();
      lookup.stop();
      wildcardWatch.close();
      await workflows.flush().catch(() => undefined);
      await gallery.close().catch(() => undefined);
      await supervisor.shutdown().catch(() => undefined);
      dbs.closeAll();
      bus.close();
    },
  };
}
