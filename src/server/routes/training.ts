import path from "node:path";
import { Hono } from "hono";
import { DatasetGroupsFile } from "../../shared/datasetgroups.ts";
import {
  type AddedDatasetImage,
  AddJobPartBody,
  CaptionBody,
  type CopiedLora,
  CopyLoraBody,
  CreateDatasetBody,
  CreateJobBody,
  DATASET_MAX_IMAGE,
  DATASET_THUMB,
  DatasetSettings,
  ImportSettingsPresetBody,
  JobModelBody,
  JobSettings,
  JobTriggerBody,
  KeepDuplicatesBody,
  type PartsQueued,
  RenameDatasetBody,
  type RenumberedDataset,
  ReplaceJobPartBody,
  RevealJobBody,
  SAMPLE_THUMB,
  SaveSettingsPresetBody,
  SetCropBody,
  SetHuggingFaceKeyBody,
  StopJobBody,
  TrainerInstallBody,
  type TrainerStatus,
  type TrainingCurves,
  type TrainingJob,
  type TrainingLog,
  type TrainingOverview,
} from "../../shared/training.ts";
import { HttpError, readBodyToFile, readJson } from "../lib/http.ts";
import { sendFile } from "../lib/send.ts";
import { revealInFileManager } from "../services/system.ts";
import type { TrainingHub } from "../services/training/hub.ts";
import type { TrainerInstaller } from "../services/training/installer.ts";
import type { JobRef, TrainingJobs } from "../services/training/jobs.ts";
import { readLogTail } from "../services/training/logfile.ts";
import { readCurves } from "../services/training/metrics.ts";
import {
  currentTrainer,
  installFolderName,
  listTrainerInstalls,
  ONETRAINER_PIN,
  trainersRoot,
} from "../services/training/onetrainer.ts";
import type { TrainingParts } from "../services/training/parts.ts";
import type { TrainingRunner } from "../services/training/runner.ts";

/** LoRA training (ADR-0023): the trainer install, the Hugging Face key, folders and jobs. */
export function trainingRoutes(deps: {
  installer: TrainerInstaller;
  hub: TrainingHub;
  jobs: TrainingJobs;
  parts: TrainingParts;
  runner: TrainingRunner;
  runtimeDir: string;
  fakeTrainer: boolean;
}) {
  const { installer, hub, jobs, parts, runner, runtimeDir } = deps;
  const r = new Hono();

  const describe = async (ref: JobRef): Promise<TrainingJob> => ({
    name: ref.name,
    folderId: ref.folderId,
    job: await jobs.read(ref.dir),
    parts: await jobs.parts(ref.dir),
    progress: runner.progressOf(ref.name),
  });

  /* ── the trainer ─────────────────────────────────────────────────────── */

  r.get("/trainer", async (c) => {
    const body: TrainerStatus = {
      pin: { commit: ONETRAINER_PIN.commit, folder: installFolderName() },
      installs: await listTrainerInstalls(runtimeDir),
      install: installer.state(),
    };
    return c.json(body);
  });

  r.post("/trainer/install", async (c) => {
    await installer.start(await readJson(c, TrainerInstallBody));
    return c.json(installer.state(), 202);
  });

  r.post("/trainer/install/cancel", (c) => {
    installer.cancel();
    return c.json(installer.state());
  });

  /** Show the installs in Explorer (older ones are the user's to remove). */
  r.post("/trainer/reveal", async (c) => {
    const [newest] = await listTrainerInstalls(runtimeDir);
    await revealInFileManager(
      newest ? path.join(trainersRoot(runtimeDir), newest.folder) : trainersRoot(runtimeDir),
    );
    return c.json({ ok: true });
  });

  /* ── the Hugging Face key (write-only) ───────────────────────────────── */

  r.get("/huggingface", async (c) => c.json(await hub.account()));

  /* ── Get base model ──────────────────────────────────────────────────── */

  r.get("/presets/:id/parts", async (c) => c.json(await parts.status(c.req.param("id"))));
  r.post("/presets/:id/parts/:index/download", async (c) => {
    const index = Number(c.req.param("index"));
    if (!Number.isInteger(index) || index < 0)
      throw new HttpError(400, "That isn't a part of the preset.", "no_part");
    return c.json({ queued: await parts.download(c.req.param("id"), index) } satisfies PartsQueued);
  });

  r.put("/huggingface/key", async (c) => {
    const body = await readJson(c, SetHuggingFaceKeyBody);
    return c.json(await hub.setKey(body.key, body.check));
  });

  r.delete("/huggingface/key", async (c) => c.json(await hub.removeKey()));

  /* ── folders and jobs ────────────────────────────────────────────────── */

  r.get("/overview", async (c) => {
    const refs = await jobs.list();
    const listed: TrainingJob[] = [];
    const covers: Record<string, string> = {};
    const missing: TrainingOverview["missing"] = {};
    for (const ref of refs) {
      // A job.json that can't be read is left out here; opening that job says what's wrong.
      const job = await describe(ref).catch(() => null);
      if (job) {
        listed.push(job);
        const gone = await jobs.missingBase(job.job);
        if (gone.length) missing[ref.name] = gone;
      }
      const cover = await jobs.cover(ref);
      if (cover) covers[ref.name] = cover;
    }
    const body: TrainingOverview = {
      folders: await jobs.folders(),
      suggestedFolder: await jobs.suggestedFolder(),
      trainerInstalled: deps.fakeTrainer || (await currentTrainer(runtimeDir)) !== null,
      presets: await jobs.presets(),
      optimizers: await jobs.optimizers(),
      concepts: await jobs.concepts(),
      jobs: listed,
      queue: runner.queued,
      covers,
      missing,
    };
    return c.json(body);
  });

  r.post("/folder", async (c) => {
    await jobs.useSuggestedFolder();
    return c.json({ ok: true });
  });

  r.post("/jobs", async (c) => {
    const ref = await jobs.create(await readJson(c, CreateJobBody));
    return c.json(await describe(ref), 201);
  });

  r.get("/jobs/:name", async (c) => c.json(await describe(await jobs.find(c.req.param("name")))));

  r.post("/jobs/:name/start", async (c) => {
    const ref = await jobs.find(c.req.param("name"));
    await runner.start(ref);
    return c.json(await describe(ref), 202);
  });

  /** Start over: the job's earlier runs move to the profile's trash, then it starts. */
  r.post("/jobs/:name/restart", async (c) => {
    const ref = await jobs.find(c.req.param("name"));
    await runner.start(ref, { restart: true });
    return c.json(await describe(ref), 202);
  });

  r.post("/jobs/:name/stop", async (c) => {
    const ref = await jobs.find(c.req.param("name"));
    await runner.stop(ref, await readJson(c, StopJobBody));
    return c.json({ ok: true });
  });

  /** Move the job's folder to the profile's trash. */
  r.delete("/jobs/:name", async (c) => {
    const ref = await jobs.find(c.req.param("name"));
    if (runner.holds(ref.name))
      throw new HttpError(409, `Stop "${ref.name}" before deleting it.`, "running");
    await jobs.trash(ref);
    return c.json({ ok: true });
  });

  /** A job's datasets and their settings for it (its repeats rename its folder); a done job keeps its own. */
  const editPart = async (name: string) => {
    const ref = await jobs.find(name);
    if (runner.holds(ref.name))
      throw new HttpError(409, `Stop "${ref.name}" before changing its datasets.`, "running");
    await jobs.notDone(ref);
    return ref;
  };
  const changed = async (ref: JobRef) => {
    const job = await describe(ref);
    runner.announce(job);
    return job;
  };
  /* ── settings presets (the profile's training-presets.json) ────────────── */

  const presets = jobs.settingsPresets;
  r.get("/settings-presets", async (c) => c.json(await presets.list()));
  r.post("/settings-presets", async (c) =>
    c.json(await presets.save(await readJson(c, SaveSettingsPresetBody))),
  );
  r.delete("/settings-presets/:id", async (c) => {
    await presets.remove(c.req.param("id"));
    return c.json({ ok: true });
  });
  r.post("/settings-presets/import", async (c) =>
    c.json(await presets.import((await readJson(c, ImportSettingsPresetBody)).file)),
  );
  /** One preset as a .json download. */
  r.get("/settings-presets/:id/export", async (c) => {
    const out = await presets.exported(c.req.param("id"));
    return new Response(JSON.stringify(out.file, null, 2), {
      headers: {
        "content-type": "application/json; charset=utf-8",
        "content-disposition": `attachment; filename="${out.name.replace(/[^ -~]/g, "_")}"; filename*=UTF-8''${encodeURIComponent(out.name)}`,
        "cache-control": "no-store",
      },
    });
  });

  r.put("/jobs/:name/settings", async (c) => {
    const ref = await jobs.find(c.req.param("name"));
    if (runner.holds(ref.name))
      throw new HttpError(409, `Stop "${ref.name}" before changing its settings.`, "running");
    await jobs.setSettings(ref, await readJson(c, JobSettings));
    return c.json(await changed(ref));
  });

  r.put("/jobs/:name/model", async (c) => {
    const ref = await jobs.find(c.req.param("name"));
    if (runner.holds(ref.name))
      throw new HttpError(409, `Stop "${ref.name}" before changing its model.`, "running");
    await jobs.setModel(ref, await readJson(c, JobModelBody));
    return c.json(await changed(ref));
  });

  r.put("/jobs/:name/trigger", async (c) => {
    const ref = await jobs.find(c.req.param("name"));
    if (runner.holds(ref.name))
      throw new HttpError(409, `Stop "${ref.name}" before changing its trigger word.`, "running");
    await jobs.setTrigger(ref, (await readJson(c, JobTriggerBody)).triggerWord);
    return c.json(await changed(ref));
  });

  r.post("/jobs/:name/parts", async (c) => {
    const ref = await editPart(c.req.param("name"));
    await jobs.addPart(ref, await readJson(c, AddJobPartBody));
    return c.json(await changed(ref));
  });

  /** Its copy of the dataset (if it has one) moves to the profile's trash. */
  r.delete("/jobs/:name/parts/:folder", async (c) => {
    const ref = await editPart(c.req.param("name"));
    await jobs.removePart(ref, c.req.param("folder"));
    return c.json(await changed(ref));
  });

  /** Another library dataset in the part's place; the part goes as DELETE takes it. */
  r.put("/jobs/:name/parts/:folder", async (c) => {
    const ref = await editPart(c.req.param("name"));
    await jobs.replacePart(ref, c.req.param("folder"), await readJson(c, ReplaceJobPartBody));
    return c.json(await changed(ref));
  });

  r.put("/jobs/:name/parts/:folder/settings", async (c) => {
    const ref = await editPart(c.req.param("name"));
    await jobs.setPartSettings(ref, c.req.param("folder"), await readJson(c, DatasetSettings));
    return c.json(await changed(ref));
  });

  r.post("/jobs/:name/save", async (c) => {
    await runner.flag(c.req.param("name"), "save_now");
    return c.json({ ok: true });
  });

  r.post("/jobs/:name/sample", async (c) => {
    await runner.flag(c.req.param("name"), "sample_now");
    return c.json({ ok: true });
  });

  r.get("/jobs/:name/results", async (c) =>
    c.json(await jobs.results(await jobs.find(c.req.param("name")))),
  );

  r.get("/jobs/:name/curves", async (c) => {
    const body: TrainingCurves = {
      series: await readCurves((await jobs.find(c.req.param("name"))).dir),
    };
    return c.json(body);
  });

  /** The end of the job's log; while it runs, `training.log` messages continue it. */
  r.get("/jobs/:name/log", async (c) => {
    const ref = await jobs.find(c.req.param("name"));
    const log: TrainingLog = await readLogTail(
      path.join(ref.dir, "logs", "log.txt"),
      runner.logOffset(ref.name) ?? undefined,
    );
    return c.json(log);
  });

  /** A sample image (?size= for its thumbnail). */
  r.get("/jobs/:name/samples/:file", async (c) => {
    const size = c.req.query("size") ? Number(c.req.query("size")) : null;
    if (size !== null && size !== SAMPLE_THUMB)
      throw new HttpError(400, `Sample thumbnails are ${SAMPLE_THUMB} px.`, "size");
    const ref = await jobs.find(c.req.param("name"));
    return sendFile(await jobs.sampleFile(ref, c.req.param("file"), size), {
      range: c.req.header("range") ?? null,
    });
  });

  /** An image in one of the job's dataset folders (?size= for its thumbnail). */
  r.get("/jobs/:name/parts/:folder/images/:file", async (c) => {
    const size = c.req.query("size") ? Number(c.req.query("size")) : null;
    if (size !== null && size !== DATASET_THUMB)
      throw new HttpError(400, `Dataset thumbnails are ${DATASET_THUMB} px.`, "size");
    const ref = await jobs.find(c.req.param("name"));
    return sendFile(
      await jobs.partImageFile(ref, c.req.param("folder"), c.req.param("file"), size),
      { range: c.req.header("range") ?? null },
    );
  });

  /** Save one of the job's LoRAs into the models folder's loras/trained/<job>/. */
  r.post("/jobs/:name/loras", async (c) => {
    const { file } = await readJson(c, CopyLoraBody);
    const saved = await jobs.copyToLoras(await jobs.find(c.req.param("name")), file);
    if (!saved) throw new HttpError(409, `${file} is already in your LoRAs.`, "exists");
    const body: CopiedLora = { file: saved };
    return c.json(body);
  });

  r.post("/jobs/:name/reveal", async (c) => {
    const ref = await jobs.find(c.req.param("name"));
    const { folder } = await readJson(c, RevealJobBody);
    await revealInFileManager(folder === "job" ? ref.dir : path.join(ref.dir, folder));
    return c.json({ ok: true });
  });

  /* ── the dataset library ─────────────────────────────────────────────── */

  const { datasets } = jobs;
  const dataset = (c: { req: { param: (k: "name") => string } }) =>
    datasets.find(c.req.param("name"));

  /** Jobs still to copy a dataset in show its settings and counts: every window hears of them. */
  const tellUsers = async (name: string) => {
    for (const job of await jobs.usingDataset(name).catch(() => []))
      await changed(job).catch(() => undefined);
  };
  /**
   * Its images changed (added, removed, put back, cropped, captioned): told once a burst settles,
   * since adding a folder is one request per image.
   */
  const settling = new Map<string, ReturnType<typeof setTimeout>>();
  const imagesChanged = (name: string) => {
    clearTimeout(settling.get(name));
    const timer = setTimeout(() => {
      settling.delete(name);
      void tellUsers(name);
    }, 300);
    timer.unref();
    settling.set(name, timer);
  };

  r.get("/datasets", async (c) => c.json(await datasets.list()));

  /** The list's groups and order (not under /datasets/: a dataset may have any name). */
  r.get("/dataset-groups", async (c) => c.json(await datasets.groups.get()));
  r.put("/dataset-groups", async (c) =>
    c.json(await datasets.groups.save(await readJson(c, DatasetGroupsFile))),
  );

  r.post("/datasets", async (c) => {
    const { name } = await readJson(c, CreateDatasetBody);
    return c.json(await datasets.detail(await datasets.create(name)), 201);
  });

  r.get("/datasets/:name", async (c) => c.json(await datasets.detail(await dataset(c))));

  /** A job that's about to copy the dataset in would get it half renamed. */
  const refuseWhileCopied = async (name: string) => {
    const busy = (await jobs.usingDataset(name)).find((j) => runner.holds(j.name));
    if (busy)
      throw new HttpError(
        409,
        `"${busy.name}" is about to copy this dataset in. Rename it once that job has started, or stop it first.`,
        "dataset_in_use",
      );
  };

  /** Rename a dataset; jobs still to copy it in follow. Not while one of them is about to. */
  r.post("/datasets/:name/rename", async (c) => {
    const { name: to } = await readJson(c, RenameDatasetBody);
    const ref = await dataset(c);
    await refuseWhileCopied(ref.name);
    await jobs.renameDataset(ref.name, to);
    return c.json({ name: to });
  });

  /** Auto rename: its images become 1.png, 2.png… (JPEG and WebP converted), captions along. */
  r.post("/datasets/:name/renumber", async (c) => {
    const ref = await dataset(c);
    await refuseWhileCopied(ref.name);
    const done: RenumberedDataset = await datasets.renumber(ref);
    imagesChanged(ref.name);
    return c.json(done);
  });

  /** Move the dataset to the profile's trash. */
  r.delete("/datasets/:name", async (c) => {
    await datasets.trash(await dataset(c));
    return c.json({ ok: true });
  });

  /** An image (the raw body, `?file=` its name); answers with the name it got in the dataset. */
  r.post("/datasets/:name/images", async (c) => {
    const ref = await dataset(c);
    const body: AddedDatasetImage = {
      file: await datasets.addImage(ref, c.req.query("file") ?? "", (part) =>
        readBodyToFile(c, part, DATASET_MAX_IMAGE, "That image is over 200 MB."),
      ),
    };
    imagesChanged(ref.name);
    return c.json(body, 201);
  });

  /**
   * Its training settings (repeats, flips, color changes…), saved in its folder. Jobs still to
   * copy it in show them (and compare their own to them), so every window hears of those jobs.
   */
  r.put("/datasets/:name/settings", async (c) => {
    const ref = await dataset(c);
    const saved = await datasets.saveSettings(ref, await readJson(c, DatasetSettings));
    await tellUsers(ref.name);
    return c.json(saved);
  });

  /** An image's crop for training (the file stays as it is), or none. */
  r.put("/datasets/:name/crops", async (c) => {
    const { file, crop } = await readJson(c, SetCropBody);
    const ref = await dataset(c);
    await datasets.setCrop(ref, file, crop);
    imagesChanged(ref.name);
    return c.json({ ok: true });
  });

  /** Its duplicate check: progress while it runs, and the last answer. */
  r.get("/datasets/:name/duplicates", async (c) =>
    c.json(datasets.duplicateState(await dataset(c))),
  );

  /** Start a duplicate check (or join the running one); progress comes over the live bus. */
  r.post("/datasets/:name/duplicates", async (c) => {
    const ref = await dataset(c);
    void datasets.checkDuplicates(ref);
    return c.json(datasets.duplicateState(ref));
  });

  /** Keep a duplicate group's pictures together, or stop (its Undo). */
  r.post("/datasets/:name/duplicates/kept", async (c) => {
    const ref = await dataset(c);
    const { files, keep } = await readJson(c, KeepDuplicatesBody);
    return c.json(await datasets.keepDuplicates(ref, files, keep));
  });

  r.delete("/datasets/:name/duplicates", async (c) => {
    const ref = await dataset(c);
    await datasets.stopDuplicates(ref);
    return c.json(datasets.duplicateState(ref));
  });

  r.put("/datasets/:name/captions", async (c) => {
    const { file, text } = await readJson(c, CaptionBody);
    const ref = await dataset(c);
    await datasets.setCaption(ref, file, text);
    imagesChanged(ref.name);
    return c.json({ ok: true });
  });

  /** Move an image and its caption to the dataset's Removed view; its id puts it back. */
  r.delete("/datasets/:name/images/:file", async (c) => {
    const ref = await dataset(c);
    const id = await datasets.trashImage(ref, c.req.param("file"));
    imagesChanged(ref.name);
    return c.json({ id });
  });

  /** The dataset's Removed view, newest first; put one back, or clear them for good. */
  r.get("/datasets/:name/removed", async (c) => c.json(await datasets.removed(await dataset(c))));
  r.post("/datasets/:name/removed/:id/restore", async (c) => {
    const ref = await dataset(c);
    const file = await datasets.restore(ref, c.req.param("id"));
    imagesChanged(ref.name);
    return c.json({ file });
  });
  r.delete("/datasets/:name/removed/:id", async (c) =>
    c.json({ deleted: await datasets.clearRemoved(await dataset(c), c.req.param("id")) }),
  );
  r.delete("/datasets/:name/removed", async (c) =>
    c.json({ deleted: await datasets.clearRemoved(await dataset(c)) }),
  );
  r.get("/datasets/:name/removed/:id/image", async (c) => {
    const size = c.req.query("size") ? Number(c.req.query("size")) : null;
    if (size !== null && size !== DATASET_THUMB)
      throw new HttpError(400, `Dataset thumbnails are ${DATASET_THUMB} px.`, "size");
    return sendFile(await datasets.removedFile(await dataset(c), c.req.param("id"), size), {
      range: c.req.header("range") ?? null,
    });
  });

  /** An image (?size= for its thumbnail). */
  r.get("/datasets/:name/images/:file", async (c) => {
    const size = c.req.query("size") ? Number(c.req.query("size")) : null;
    if (size !== null && size !== DATASET_THUMB)
      throw new HttpError(400, `Dataset thumbnails are ${DATASET_THUMB} px.`, "size");
    return sendFile(await datasets.imageFile(await dataset(c), c.req.param("file"), size), {
      range: c.req.header("range") ?? null,
    });
  });

  r.post("/datasets/:name/reveal", async (c) => {
    await revealInFileManager((await dataset(c)).dir);
    return c.json({ ok: true });
  });

  return r;
}
