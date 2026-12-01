/**
 * A stand-in for OneTrainer behind BlomboUI's launcher (no GPU, no Python), like fake-comfy for
 * ComfyUI:
 *
 *   node fake-trainer.ts <config.json> <logs folder>
 *
 * Reads the OneTrainer config BlomboUI wrote and behaves towards BlomboUI as
 * src/trainer/blombo_onetrainer.py with OneTrainer does:
 *  - <logs>/status.json: state, status, step, epoch, epoch step, epoch length, epochs, speed;
 *  - <logs>/control.json: the counters stop, save, backup, sample (and stopSave), each one that
 *    went up done at the next step;
 *  - OneTrainer's workspace (`workspace_dir`): save/<prefix><time>-save-<step>-<epoch>-<epoch
 *    step>.safetensors at every Save every, samples/<i> - <prompt>/<prefix><time>-training-
 *    sample-….<png|jpg> at every Sample every, backup/<time>-backup-…/ for Save now, a stop that
 *    saves and the end, tensorboard/<prefix><time>/ event files (loss/train_step,
 *    smooth_loss/train_step, lr/<part>), and the final LoRA at `output_model_destination`;
 *  - Continue: it starts from the newest backup, as `continue_last_backup` does.
 * An epoch is the concepts' images (× repeats, or their samples) over the batch size, rounded
 * down. FAKE_TRAINER_STEP_MS sets the pace (default 40); FAKE_TRAINER_SAVE_MS makes Save now's
 * save take that long. Its first lines name the base model and whether HF_TOKEN was set.
 */
import fs from "node:fs";
import path from "node:path";
import { encodeScalarEvent } from "../tfevents.ts";

type Json = Record<string, unknown>;
const [configFile = "", logs = ""] = process.argv.slice(2);
const config = JSON.parse(fs.readFileSync(configFile, "utf8")) as Json;
const stepMs = Number(process.env.FAKE_TRAINER_STEP_MS) || 40;
const saveMs = Number(process.env.FAKE_TRAINER_SAVE_MS) || 0;
const workspace = String(config.workspace_dir);
const prefix = String(config.save_filename_prefix ?? "");
const epochs = Number(config.epochs) || 1;
const batch = Number(config.batch_size) || 1;
const denoiser = config.model_type?.toString().startsWith("STABLE_DIFFUSION")
  ? "unet"
  : "transformer";
const lr = Number(config.learning_rate) || 0;

/** OneTrainer's time stamp (modules/util/time_util.py), the PC's own time. */
const stamp = () => {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}_${p(d.getHours())}-${p(d.getMinutes())}-${p(d.getSeconds())}`;
};
/** path_util.safe_filename. */
const safe = (text: string) =>
  [...text]
    .filter((c) => /[\p{L}\p{N} ._\-#]/u.test(c))
    .join("")
    .trim()
    .slice(0, 32)
    .trim();

/* ── the epoch's length, from the concepts ─────────────────────────────── */

const IMAGE = /\.(?:png|jpe?g|webp|bmp|tiff?|jxl|avif)$/i;
let seen = 0;
for (const c of (config.concepts as Json[] | undefined) ?? []) {
  if (c.enabled === false) continue;
  const images = fs.readdirSync(String(c.path)).filter((f) => IMAGE.test(f)).length;
  const balancing = Number(c.balancing ?? 1);
  seen += c.balancing_strategy === "SAMPLES" ? balancing : Math.floor(images * balancing);
}
const epochLength = Math.floor(seen / batch);

/* ── progress, and Continue from the newest backup ─────────────────────── */

const progress = { step: 0, epoch: 0, epochStep: 0 };
const name = () => `${progress.step}-${progress.epoch}-${progress.epochStep}`;
const backups = path.join(workspace, "backup");
if (config.continue_last_backup) {
  const last = (fs.existsSync(backups) ? fs.readdirSync(backups) : [])
    .filter((d) => /-backup-\d+-\d+-\d+$/.test(d))
    .sort()
    .at(-1);
  if (last) {
    const meta = JSON.parse(fs.readFileSync(path.join(backups, last, "meta.json"), "utf8"));
    Object.assign(progress, {
      step: meta.train_progress.global_step,
      epoch: meta.train_progress.epoch,
      epochStep: meta.train_progress.epoch_step,
    });
    console.log(`fake trainer: continuing from backup ${last}`);
  }
}

/* ── status.json and control.json ──────────────────────────────────────── */

const status: Json = {
  state: "loading",
  status: "loading the model",
  step: progress.step,
  epoch: progress.epoch,
  epochStep: progress.epochStep,
  epochLength,
  epochs,
  secondsPerStep: null,
  error: null,
};
const writeStatus = (change: Json = {}) => {
  Object.assign(status, change, { time: Date.now() / 1000 });
  const file = path.join(logs, "status.json");
  fs.writeFileSync(`${file}.tmp`, JSON.stringify(status));
  fs.renameSync(`${file}.tmp`, file);
};
const done = { stop: 0, save: 0, backup: 0, sample: 0 };
const control = () => {
  try {
    return JSON.parse(fs.readFileSync(path.join(logs, "control.json"), "utf8")) as Json;
  } catch {
    return {};
  }
};
/** Whether `key` went up since it was last asked. */
const asked = (c: Json, key: keyof typeof done) => {
  const n = Number(c[key] ?? 0);
  if (n <= done[key]) return false;
  done[key] = n;
  return true;
};

/* ── files ─────────────────────────────────────────────────────────────── */

const tensorboard = path.join(workspace, "tensorboard", `${prefix}${stamp()}`);
fs.mkdirSync(tensorboard, { recursive: true });
const events = path.join(tensorboard, `events.out.tfevents.${Math.floor(Date.now() / 1000)}.fake`);
const scalar = (tag: string, value: number) =>
  fs.appendFileSync(
    events,
    encodeScalarEvent({ tag, step: progress.step, value, wallTime: Date.now() / 1000 }),
  );

const write = (file: string, content: string | Buffer) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
};
const saveFile = () =>
  path.join(workspace, "save", `${prefix}${stamp()}-save-${name()}.safetensors`);
const save = () => {
  const file = saveFile();
  write(file, `fake lora ${name()}`);
  console.log(`Saving ${file}`);
};
const backup = () => {
  const dir = path.join(backups, `${stamp()}-backup-${name()}`);
  write(path.join(dir, "lora", "lora.safetensors"), `fake lora ${name()}`);
  write(path.join(dir, "optimizer", "optimizer.pt"), "fake optimizer");
  write(
    path.join(dir, "meta.json"),
    JSON.stringify({
      train_progress: {
        epoch: progress.epoch,
        epoch_step: progress.epochStep,
        epoch_sample: progress.epochStep * batch,
        global_step: progress.step,
      },
    }),
  );
  console.log(`Creating Backup ${dir}`);
};
// A 1×1 PNG: enough for lists and thumbnails.
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);
const sample = () => {
  const ext = config.sample_image_format === "PNG" ? ".png" : ".jpg";
  const samples = (config.samples as Json[] | undefined) ?? [];
  samples.forEach((s, i) => {
    if (s.enabled === false) return;
    const dir = path.join(workspace, "samples", `${i} - ${safe(String(s.prompt ?? ""))}`);
    write(path.join(dir, `${prefix}${stamp()}-training-sample-${name()}${ext}`), PNG);
  });
  console.log(`Sampling at step ${progress.step}`);
};

/** Whether a repeating action (`<key>` / `<key>_unit`) is due at the start of this step. */
const due = (every: unknown, unit: unknown, atZero: boolean) => {
  const n = Number(every) || 0;
  if (n <= 0) return false;
  if (unit === "EPOCH")
    return progress.epochStep === 0 && (atZero || progress.epoch > 0) && progress.epoch % n === 0;
  if (unit === "STEP") return (atZero || progress.step > 0) && progress.step % n === 0;
  return false;
};

/* ── the run ───────────────────────────────────────────────────────────── */

console.log(
  `fake trainer: ${prefix.replace(/-$/, "")}, ${epochs} epochs of ${epochLength} steps, from step ${progress.step}`,
);
// Whether a Hugging Face key arrived (never the key), so the runner's tests can check the path.
console.log(
  `fake trainer: base model ${config.base_model_name}, HF_TOKEN ${process.env.HF_TOKEN ? "set" : "unset"}, trigger "${process.env.BLOMBO_TRIGGER ?? ""}"`,
);
writeStatus();
if (epochLength < 1) {
  writeStatus({ state: "error", error: "ValueError: the dataset is smaller than one batch" });
  process.exit(1);
}

let savingUntil = 0;
let last: number | null = null;
let loss = 0.2;
const finish = (state: "done" | "stopped", saveIt: boolean, destination?: string) => {
  clearInterval(timer);
  if (saveIt) {
    writeStatus({ state: "saving" });
    backup();
    const file = destination ?? saveFile();
    write(file, `fake lora ${name()}`);
    console.log(`Saving ${file}`);
  }
  writeStatus({ state, status: state });
  console.log(`fake trainer: ${state}`);
};

const timer = setInterval(() => {
  const c = control();
  if (asked(c, "stop")) {
    // A Save now still being written is left as it is.
    finish("stopped", c.stopSave === true && Date.now() >= savingUntil);
    return;
  }
  if (Date.now() < savingUntil) return;
  if (asked(c, "backup")) backup();
  if (asked(c, "save")) {
    save();
    if (saveMs) {
      savingUntil = Date.now() + saveMs;
      return;
    }
  }
  if (asked(c, "sample")) sample();
  if (progress.epoch >= epochs) {
    finish("done", true, String(config.output_model_destination));
    return;
  }
  if (due(config.save_every, config.save_every_unit, false)) save();
  if (due(config.sample_after, config.sample_after_unit, true)) sample();
  if (due(config.backup_after, config.backup_after_unit, false)) backup();

  progress.step++;
  progress.epochStep++;
  loss =
    0.9 * loss +
    0.1 * (0.15 * Math.exp(-progress.step / (epochLength * epochs)) + 0.05 * Math.random());
  scalar("loss/train_step", loss);
  scalar("smooth_loss/train_step", loss);
  scalar(`lr/${denoiser}`, lr);
  const now = Date.now();
  if (progress.epochStep >= epochLength) {
    progress.epoch++;
    progress.epochStep = 0;
  }
  writeStatus({
    state: "training",
    status: "training",
    step: progress.step,
    epoch: progress.epoch,
    epochStep: progress.epochStep,
    secondsPerStep: last === null ? null : (now - last) / 1000,
  });
  last = now;
  process.stdout.write(
    `step: ${progress.step} epoch: ${progress.epoch}/${epochs} loss=${loss.toFixed(4)}\r`,
  );
}, stepMs);
