/**
 * A stand-in for ai-toolkit's trainer (no GPU, no Python), like fake-comfy for ComfyUI:
 *
 *   node fake-trainer.ts <config.json>
 *
 * Reads the config BlomboUI wrote, then behaves as `diffusion_trainer` does towards BlomboUI:
 * updates the control row (`AITK_JOB_ID` in `sqlite_db_path`: status, info, step, speed),
 * writes loss and learning rate per step to BLOMBO_LOSS_LOG in UILogger's tables, saves small
 * checkpoint files (`<name>_<step>.safetensors`, then `<name>.safetensors`) and sample images
 * into <training_folder>/output/, and honors stop, save_now and sample_now. A run resumes from
 * the newest checkpoint, as ai-toolkit does. FAKE_TRAINER_STEP_MS sets the pace (default 40).
 * FAKE_TRAINER_SAVE_MS makes a save_now save take that long, as ai-toolkit's does: the flag is
 * cleared first, the file is partial until the save ends, and a stop meanwhile leaves it partial.
 * Its first lines name the base model and whether HF_TOKEN was set.
 */
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

const config = JSON.parse(fs.readFileSync(process.argv[2] ?? "", "utf8"));
const name: string = config.config.name;
const p = config.config.process[0];
const id = process.env.AITK_JOB_ID ?? "";
const stepMs = Number(process.env.FAKE_TRAINER_STEP_MS) || 40;
const out = path.join(p.training_folder, p.name);
const samples = path.join(out, "samples");
fs.mkdirSync(samples, { recursive: true });

const control = new DatabaseSync(p.sqlite_db_path, { timeout: 30_000 });
const set = (sql: string, ...args: (string | number)[]) =>
  control.prepare(`UPDATE Job SET ${sql} WHERE id = ?`).run(...args, id);
const flag = (key: string) =>
  Number((control.prepare(`SELECT ${key} AS v FROM Job WHERE id = ?`).get(id) as { v: number }).v);

const lossPath = process.env.BLOMBO_LOSS_LOG ?? path.join(out, "loss_log.db");
const losses = new DatabaseSync(lossPath, { timeout: 30_000 });
losses.exec(`CREATE TABLE IF NOT EXISTS steps (step INTEGER PRIMARY KEY, wall_time REAL);
  CREATE TABLE IF NOT EXISTS metric_keys (key TEXT PRIMARY KEY, first_seen_step INTEGER, last_seen_step INTEGER);
  CREATE TABLE IF NOT EXISTS metrics (step INTEGER, key TEXT, value_real REAL, value_text TEXT, PRIMARY KEY (step, key));`);

const pad = (n: number) => String(n).padStart(9, "0");
const saveMs = Number(process.env.FAKE_TRAINER_SAVE_MS) || 0;
const lora = (step: number | null) =>
  path.join(out, `${name}${step === null ? "" : `_${pad(step)}`}.safetensors`);
const keep: number = p.save.max_step_saves_to_keep ?? 4;
const save = (step: number | null, content = "fake lora") => {
  fs.writeFileSync(lora(step), content);
  // ai-toolkit's clean_up_saves: only the newest few step saves stay.
  const steps = fs
    .readdirSync(out)
    .filter((f) => new RegExp(`^${name}_\\d{9}\\.safetensors$`).test(f))
    .sort();
  for (const f of steps.slice(0, Math.max(0, steps.length - keep))) fs.rmSync(path.join(out, f));
};
// What ai-toolkit prints after each save; the Results tab lists a job's LoRAs from it.
const saved = (step: number | null) => console.log(`\nSaved checkpoint to ${lora(step)}`);
/** A slow save_now save under way (FAKE_TRAINER_SAVE_MS): steps wait until it ends. */
let saving: { step: number; until: number } | null = null;
// A 1×1 PNG: enough for lists and thumbnails.
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);
const sample = (step: number) => {
  const prompts: unknown[] = p.sample?.samples ?? [];
  for (let i = 0; i < prompts.length; i++)
    fs.writeFileSync(path.join(samples, `${Date.now()}__${pad(step)}_${i}.png`), PNG);
};

// Resume from the newest checkpoint, like ai-toolkit.
let step = 0;
for (const f of fs.readdirSync(out)) {
  const m = new RegExp(`^${name}_(\\d{9})\\.safetensors$`).exec(f);
  if (m) step = Math.max(step, Number(m[1]));
}
const total: number = p.train.steps;
console.log(`fake trainer: ${name}, steps ${step}/${total}`);
// Whether a Hugging Face key arrived (never the key), so the runner's tests can check the path.
console.log(
  `fake trainer: base model ${p.model.name_or_path}, HF_TOKEN ${process.env.HF_TOKEN ? "set" : "unset"}`,
);
set("status = 'running', info = ?", "Training");

const timer = setInterval(() => {
  if (flag("stop")) {
    if (saving)
      console.log(`
fake trainer: stopped while saving step ${saving.step}`);
    set("status = 'stopped', info = ?", "Job stopped");
    console.log("\nfake trainer: stopped");
    clearInterval(timer);
    return;
  }
  if (saving) {
    if (Date.now() < saving.until) return;
    save(saving.step);
    saved(saving.step);
    saving = null;
  }
  step++;
  const loss = 0.2 * Math.exp(-step / Math.max(1, total / 3)) + 0.02 * Math.random();
  losses
    .prepare("INSERT OR REPLACE INTO steps (step, wall_time) VALUES (?, ?)")
    .run(step, Date.now() / 1000);
  for (const [key, value] of [
    ["loss/loss", loss],
    ["learning_rate", p.train.lr],
  ] as const) {
    losses
      .prepare(
        "INSERT OR REPLACE INTO metrics (step, key, value_real, value_text) VALUES (?, ?, ?, NULL)",
      )
      .run(step, key, value);
    losses
      .prepare(
        "INSERT INTO metric_keys (key, first_seen_step, last_seen_step) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET last_seen_step = excluded.last_seen_step",
      )
      .run(key, step, step);
  }
  set("step = ?, speed_string = ?", step, `${(1000 / stepMs).toFixed(2)} iter/sec`);
  // A tqdm bar like ai-toolkit's, redrawn with \r (its █ is three bytes).
  const done = Math.round((step / total) * 10);
  process.stdout.write(
    `${name}: ${Math.round((step / total) * 100)}%|${"█".repeat(done)}${" ".repeat(10 - done)}| ${step}/${total} [loss: ${loss.toFixed(3)}]\r`,
  );
  if (flag("save_now") && saveMs) {
    set("save_now = 0");
    save(step, "fake lora (partial)");
    saving = { step, until: Date.now() + saveMs };
  } else if (step % p.save.save_every === 0 || flag("save_now")) {
    save(step);
    set("save_now = 0");
    saved(step);
  }
  if (step % p.sample.sample_every === 0 || flag("sample_now")) {
    sample(step);
    set("sample_now = 0");
    console.log(`\nGenerated samples at step ${step}`);
  }
  if (step >= total) {
    save(null);
    saved(null);
    set("status = 'completed', info = ?", "Training completed");
    console.log("\nfake trainer: done");
    clearInterval(timer);
  }
}, stepMs);
