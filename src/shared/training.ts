/**
 * LoRA training (ADR-0023). BlomboUI installs a pinned ai-toolkit into
 * runtime/trainers/ai-toolkit/<version>-<short commit>/ and runs its trainer; these are the
 * shapes the install crosses the wire with. The server runs the steps and reports this state
 * on the live bus (`install` topic, `trainer.install`); the UI only shows it.
 */
import { z } from "zod";
import { MODEL_KINDS } from "./constants.ts";

export const TRAINER_INSTALL_STEPS = [
  "tools",
  "python",
  "source",
  "torch",
  "requirements",
  "extras",
  "verify",
] as const;
export type TrainerInstallStepId = (typeof TRAINER_INSTALL_STEPS)[number];

export const TRAINER_INSTALL_STEP_LABELS: Record<TrainerInstallStepId, string> = {
  tools: "Download the installer tool (uv)",
  python: "Set up Python",
  source: "Download ai-toolkit",
  torch: "Install PyTorch",
  requirements: "Install ai-toolkit's packages",
  extras: "Install the Windows extras (Triton, TorchCodec)",
  verify: "Check the install",
};

/** PyTorch CUDA builds ai-toolkit's pinned torch comes in; "auto" asks the NVIDIA driver. */
export const CUDA_BUILDS = ["cu130", "cu126"] as const;
export type CudaBuild = (typeof CUDA_BUILDS)[number];

export const TrainerInstallBody = z.object({
  build: z.enum(["auto", ...CUDA_BUILDS]).default("auto"),
});
export type TrainerInstallBody = z.input<typeof TrainerInstallBody>;

export const TrainerInstallStep = z.object({
  id: z.enum(TRAINER_INSTALL_STEPS),
  state: z.enum(["pending", "active", "done", "error", "skipped"]),
  /** 0–1 when the step knows how far it is (downloads), else null. */
  progress: z.number().nullable(),
  detail: z.string().nullable(),
});
export type TrainerInstallStep = z.infer<typeof TrainerInstallStep>;

export const TrainerInstallState = z.object({
  state: z.enum(["idle", "running", "done", "error", "cancelled"]),
  /** The install folder's name ("0.13.43-73c84b0"), once started. */
  folder: z.string().nullable(),
  build: z.enum(CUDA_BUILDS).nullable(),
  steps: z.array(TrainerInstallStep),
  startedAt: z.number().nullable(),
  finishedAt: z.number().nullable(),
  /** What went wrong and what to do next. */
  error: z.string().nullable(),
  /** The last lines the tools printed. */
  log: z.array(z.string()),
});
export type TrainerInstallState = z.infer<typeof TrainerInstallState>;

export function idleTrainerInstall(): TrainerInstallState {
  return {
    state: "idle",
    folder: null,
    build: null,
    steps: TRAINER_INSTALL_STEPS.map((id) => ({
      id,
      state: "pending",
      progress: null,
      detail: null,
    })),
    startedAt: null,
    finishedAt: null,
    error: null,
    log: [],
  };
}

/** What the installer writes once an install is checked: <install>/blombo/install.json. */
export const TrainerInstallInfo = z.object({
  version: z.string(),
  commit: z.string(),
  torch: z.string().nullable(),
  build: z.enum(CUDA_BUILDS),
  installedAt: z.string(),
});
export type TrainerInstallInfo = z.infer<typeof TrainerInstallInfo>;

/** One folder under runtime/trainers/ai-toolkit/. */
export const TrainerInstall = z.object({
  folder: z.string(),
  /** Null while unfinished (an install that stopped part way). */
  info: TrainerInstallInfo.nullable(),
  /** This is the version BlomboUI is pinned to (the one jobs run on). */
  current: z.boolean(),
});
export type TrainerInstall = z.infer<typeof TrainerInstall>;

export const TrainerStatus = z.object({
  /** The ai-toolkit version and commit this BlomboUI is pinned to. */
  pin: z.object({ version: z.string(), commit: z.string(), folder: z.string() }),
  installs: z.array(TrainerInstall),
  install: TrainerInstallState,
});
export type TrainerStatus = z.infer<typeof TrainerStatus>;

/* ── jobs ─────────────────────────────────────────────────────────────────────
 * A job is a folder in a training folder, named after the job (ADR-0023 §3):
 *   <name>/job.json · logs/ (log.txt, loss_log.db, control.db, config.json)
 *   output/ (the LoRAs, samples/) · dataset/<part>_<repeats>/ (images + .txt captions)
 */

/** A job's name: its folder, its LoRA's file name and ai-toolkit's job name. */
export const JobName = z
  .string()
  .regex(
    /^[a-z0-9][a-z0-9._-]{0,79}$/,
    "Use lowercase letters, digits, _, - and . (starting with a letter or digit)",
  );

/** A dataset part's name; its folder is `<name>_<repeats>` (`steve_100`). */
export const PartName = z
  .string()
  .regex(/^[a-z0-9][a-z0-9.-]*(?:_[a-z0-9.-]+)*$/, "Use lowercase letters, digits, _, - and .")
  .max(64);

/** `steve_100` → steve, 100; a folder without a number repeats once. */
export function parsePartFolder(folder: string): { name: string; repeats: number } {
  const m = /^(.+)_(\d+)$/.exec(folder);
  const repeats = m ? Number(m[2]) : 1;
  return m?.[1] && repeats >= 1 ? { name: m[1], repeats } : { name: folder, repeats: 1 };
}

export function partFolderName(name: string, repeats: number): string {
  return `${name}_${repeats}`;
}

/** A library dataset's name: its folder in `_datasets/`, and a job part's name by default. */
export const DatasetName = PartName;

/** A job's part that comes from a library dataset, copied into `dataset/<part>_<repeats>/` on first start. */
export const JobDatasetRow = z.object({
  dataset: DatasetName,
  part: PartName,
  repeats: z.number().int().min(1).max(10_000),
});
export type JobDatasetRow = z.infer<typeof JobDatasetRow>;

/** How a dataset part counts per epoch: by repeats, or by a number of images. */
export const BALANCE_MODES = ["repeats", "samples"] as const;

/**
 * Tag dropout as OneTrainer does it (src/trainer/blombo_captions.py): every tag past the kept ones
 * at once, each on its own, or each with a chance growing toward the end of the caption.
 */
export const TAG_DROPOUT_MODES = ["full", "random", "weighted"] as const;
/** Special tags in tag dropout: none, never dropped (whitelist), or the only ones dropped (blacklist). */
export const SPECIAL_TAG_MODES = ["none", "whitelist", "blacklist"] as const;
/** Random capitalization's kinds: ALL CAPS, Title Case, First word, rAnDoM letters. */
export const CAPS_MODES = ["capslock", "title", "first", "random"] as const;

/** A dataset's minimum size: an image's shorter edge, in px. */
const side = z.number().int().min(256).max(4096);

/**
 * Older saved forms, from when it was the size a dataset trained at: an object with one size, or
 * a width and a height (with mode `exact`, or none and unequal), become the shorter edge it asked
 * for.
 */
function olderTrainingSize(value: unknown): unknown {
  if (typeof value !== "object" || value === null) return value;
  const { mode, size, width, height } = value as Record<string, unknown>;
  const both = typeof width === "number" && typeof height === "number";
  if (both && (mode === "exact" || (mode === undefined && width !== height)))
    return Math.min(width, height);
  if (typeof size === "number") return size;
  return both ? Math.min(width, height) : value;
}

/**
 * How a library dataset trains (ADR-0023 §6, Update 2026-11-27), OneTrainer's concept settings
 * limited to what ai-toolkit does with a dataset: kept in the dataset's folder
 * (`DATASET_SETTINGS_FILE`), frozen into a job when it copies the dataset in (`partSettings`, by
 * part name), and
 * turned into the job's dataset entry by `datasetEntry()` in services/training/config.ts. A job can
 * change its own copy of a part's settings (`JobsService.setPartSettings`). Caption dropout comes
 * from the job's concept.
 */
export const DatasetSettings = z.object({
  version: z.literal(1).default(1),
  /**
   * How a part counts per epoch (OneTrainer's balancing): every image `repeats` times, or
   * exactly `samples` of its images: whole repeats and the rest picked at random (`epochCounts`).
   */
  balance: z.enum(BALANCE_MODES).default("repeats"),
  /** A job part's repeats by default; the part's folder name keeps the job's own. */
  repeats: z.number().int().min(1).max(10_000).default(10),
  /** Images per epoch, when balanced by samples. */
  samples: z.number().int().min(1).max(1_000_000).default(100),
  /** How much its images count against the others' (ai-toolkit's loss_multiplier). */
  lossWeight: z.number().min(0).max(10).default(1),
  /** The caption of an image without a .txt. */
  defaultCaption: z.string().max(1000).default(""),
  /**
   * The minimum size: images whose shorter edge (their crop's, when cropped) is under it are
   * marked, and left out of a job with `excludeSmall` (`smallForTraining`); null: none. It's only
   * a filter: training always uses the job's resolution. Older forms: `olderTrainingSize`.
   */
  trainingSize: z.preprocess(olderTrainingSize, side.nullable()).default(null),
  /** A mirrored copy of every image (flip_x: twice the images). Older files' null reads as off. */
  mirrorCopies: z.boolean().default(false),
  /** Each step flips a picture or not, at random. */
  randomFlip: z.boolean().default(false),
  /** Each step turns a picture by up to this many degrees either way. */
  rotate: z.number().min(0).max(45).default(0),
  /** Each step changes these by up to this share either way (0–1); hue as a share of the wheel. */
  brightness: z.number().min(0).max(1).default(0),
  contrast: z.number().min(0).max(1).default(0),
  saturation: z.number().min(0).max(1).default(0),
  hue: z.number().min(0).max(0.5).default(0),
  /**
   * The text augmentation is OneTrainer's, made by BlomboUI's patch of ai-toolkit
   * (src/trainer/blombo_captions.py, `blombo_text` in the dataset entry): tags split on
   * `tagDelimiter`, the first `keepTags` always kept in place.
   */
  /** Shuffle the caption's tags each step, after the first `keepTags`. */
  shuffleTags: z.boolean().default(false),
  tagDelimiter: z.string().min(1).max(8).default(","),
  keepTags: z.number().int().min(0).max(50).default(1),
  /** How often a tag after the first `keepTags` is left out (0: never), and how they're picked. */
  tagDropout: z.number().min(0).max(1).default(0),
  tagDropoutMode: z.enum(TAG_DROPOUT_MODES).default("random"),
  specialTagsMode: z.enum(SPECIAL_TAG_MODES).default("none"),
  /** The special tags; regexes matching a whole tag with `specialTagsRegex`. */
  specialTags: z.array(z.string().trim().min(1).max(200)).max(500).default([]),
  specialTagsRegex: z.boolean().default(false),
  /** Lowercase every tag but the trigger word, before any random capitalization. */
  forceLowercase: z.boolean().default(false),
  /** How often a tag gets one of `capsModes` (0: never). */
  capsChance: z.number().min(0).max(1).default(0),
  capsModes: z
    .array(z.enum(CAPS_MODES))
    .max(4)
    .default(() => [...CAPS_MODES]),
  /**
   * Encode the images once and keep them in memory (`cache_latents`; nothing is written). Random
   * changes and random crops make it encode each step instead (`cachesLatents`).
   */
  cacheLatents: z.boolean().default(true),
  /**
   * Also keep them on disk (`cache_latents_to_disk`), so a restart or Continue doesn't encode
   * again: ai-toolkit writes `_latent_cache/` into the job's own copy of the part, never the
   * library. Only with `cacheLatents`.
   */
  cacheLatentsToDisk: z.boolean().default(false),
  /**
   * How often a caption is left out; null: the job's type's. Not `captionDropout`: older files
   * carry one from before it moved to the type, which isn't this dataset's choice.
   */
  captionDropoutRate: z.number().min(0).max(1).nullable().default(null),
  /** An upside-down copy of every image (flip_y: twice the images, four times with mirrored copies). */
  flipCopies: z.boolean().default(false),
  /** Leave the images under the minimum size out when a job copies the dataset in. */
  excludeSmall: z.boolean().default(true),
  /** Regularization images: they keep the model's idea of the class (`is_reg`, every other step). */
  regularization: z.boolean().default(false),
  /** Words added to a caption at random, at most `randomTriggersMax` of them. */
  randomTriggers: z.array(z.string().trim().min(1).max(200)).max(200).default([]),
  randomTriggersMax: z.number().int().min(1).max(20).default(1),
  /** Text swapped in every caption. */
  replacements: z
    // ai-toolkit splits each pair at its "|".
    .array(
      z.object({
        from: z
          .string()
          .min(1)
          .max(200)
          .regex(/^[^|]*$/),
        to: z
          .string()
          .max(200)
          .regex(/^[^|]*$/),
      }),
    )
    .max(50)
    .default([]),
  /** Each step crops the picture somewhere else; with random scale, at a random size too. */
  randomCrop: z.boolean().default(false),
  randomScale: z.boolean().default(false),
  /** Every image trains as a square (one square bucket). */
  squareCrop: z.boolean().default(false),
});
export type DatasetSettings = z.infer<typeof DatasetSettings>;

/** The part's images are encoded once: ai-toolkit can't with random changes, Blombo doesn't with random crops. */
export const cachesLatents = (s: DatasetSettings): boolean =>
  s.cacheLatents &&
  !s.randomFlip &&
  !s.randomCrop &&
  s.rotate === 0 &&
  !s.brightness &&
  !s.contrast &&
  !s.saturation &&
  !s.hue;

/**
 * What each part's entry lists per epoch: all its images `repeats` times, then `extra` more of
 * them, picked at random when the run starts (ai-toolkit lists a dataset's images a whole number
 * of times; the rest is BlomboUI's patch, `blombo_extra`). A part balanced by samples lists
 * exactly its samples: 150 of 35 images is 4 repeats and 10 more. When one takes fewer than all
 * its images, every part's count grows by the same factor, so the shares stay as asked (an epoch
 * gets longer, which a run counted in steps doesn't mind).
 */
export function epochCounts(
  parts: Array<{ images: number; repeats: number; settings?: DatasetSettings | null }>,
): Array<{ repeats: number; extra: number }> {
  const wanted = parts.map((p) =>
    p.settings?.balance === "samples" && p.images > 0 ? p.settings.samples : p.images * p.repeats,
  );
  const scale = Math.max(
    1,
    ...parts.map((p, i) => (p.images > 0 ? p.images / (wanted[i] ?? 1) : 1)),
  );
  return parts.map((p, i) => {
    if (p.images <= 0) return { repeats: p.repeats, extra: 0 };
    // Never under one whole pass: the scale's rounding can land a hair below it.
    const total = Math.max(p.images, Math.round((wanted[i] ?? 0) * scale));
    const repeats = Math.floor(total / p.images);
    return { repeats, extra: total - repeats * p.images };
  });
}

/**
 * Images one epoch goes through: what each part lists (`epochCounts`), twice when mirrored. A
 * part without settings (a folder made by hand) mirrors as the concept says.
 */
export function epochImageCount(
  parts: Array<{ images: number; repeats: number; settings?: DatasetSettings | null }>,
  flipX: boolean | undefined,
): number {
  const counts = epochCounts(parts);
  const training = parts.reduce((n, p, i) => {
    if (p.settings?.regularization) return n;
    const { repeats, extra } = counts[i] ?? { repeats: p.repeats, extra: 0 };
    return (
      n +
      (p.images * repeats + extra) *
        ((p.settings ? p.settings.mirrorCopies : flipX) ? 2 : 1) *
        (p.settings?.flipCopies ? 2 : 1)
    );
  }, 0);
  // With regularization parts every other step is one of theirs, so an epoch takes twice the steps.
  return parts.some((p) => p.settings?.regularization && p.images > 0) ? training * 2 : training;
}

/** A library dataset's settings file, in its folder (images and captions are all a job copies). */
export const DATASET_SETTINGS_FILE = "blombo-dataset.json";

/** Clone's suggestion: `style_v1` → `style_v2` (the next free one), `style` → `style_v2`. */
export function nextVersionName(name: string, taken: string[]): string {
  const m = /^(.*?)_v(\d+)$/.exec(name);
  const stem = m?.[1] || name;
  const used = new Set(taken.map((t) => t.toLowerCase()));
  for (let n = m ? Number(m[2]) + 1 : 2; ; n++) {
    const suffix = `_v${n}`;
    const candidate = stem.slice(0, 80 - suffix.length) + suffix;
    if (!used.has(candidate.toLowerCase())) return candidate;
  }
}

/**
 * Dataset prep's new dataset beside `name` (its originals stay as they are): `steve_prep`, then
 * `steve_prep-2`… A `_<number>` ending would read as repeats once it's a job's part.
 */
export function prepDatasetName(name: string, taken: string[]): string {
  const used = new Set(taken.map((t) => t.toLowerCase()));
  for (let n = 1; ; n++) {
    const suffix = n === 1 ? "_prep" : `_prep-${n}`;
    const candidate = name.slice(0, 64 - suffix.length) + suffix;
    if (!used.has(candidate.toLowerCase())) return candidate;
  }
}

/** A Hugging Face repo id ("stable-diffusion-v1-5/stable-diffusion-v1-5"). */
const HfRepo = z.string().regex(/^[\w.-]+\/[\w.-]+$/);

/**
 * A text encoder and a VAE file of the job's own, where the preset's loader takes one (`pick`),
 * whatever the base model is; null is ai-toolkit's own.
 */
const ownFiles = {
  textEncoder: z.string().min(1).nullable().default(null),
  vae: z.string().min(1).nullable().default(null),
};

export const BaseModel = z.discriminatedUnion("kind", [
  /**
   * A file from the models folders, passed to ai-toolkit as is: a checkpoint (SD 1.5, SDXL) or a
   * diffusion model.
   */
  z.object({ kind: z.literal("local"), path: z.string().min(1), ...ownFiles }),
  /** The model's Hugging Face repo, which ai-toolkit downloads. */
  z.object({ kind: z.literal("hf"), repo: HfRepo, ...ownFiles }),
]);
export type BaseModel = z.infer<typeof BaseModel>;

/* ── Hugging Face (ADR-0023 §5) ───────────────────────────────────────────── */

/** The profile's Hugging Face key, as the client sees it: never the key itself. */
export const HuggingFaceAccount = z.object({
  keySet: z.boolean(),
  /** The last four characters, to tell keys apart. */
  keyHint: z.string().nullable(),
  username: z.string().nullable(),
  checkedAt: z.string().nullable(),
});
export type HuggingFaceAccount = z.infer<typeof HuggingFaceAccount>;

export const SetHuggingFaceKeyBody = z.object({
  key: z
    .string()
    .trim()
    .min(8, "That's too short for a Hugging Face key.")
    .max(200)
    .regex(/^[A-Za-z0-9_-]+$/, "A Hugging Face key has only letters, numbers and _."),
  /** Check the key with Hugging Face before saving (on by default). */
  check: z.boolean().default(true),
});
export type SetHuggingFaceKeyBody = z.input<typeof SetHuggingFaceKeyBody>;

/**
 * The `root` of a file in the trainer's own models folder (`MODELS_PATH`, in the runtime's
 * training cache), where Get base model downloads model files. A profile's folder ids are a-z,
 * 0-9 and dashes, so it's never one of them.
 */
export const TRAINER_ROOT = "@trainer";

/**
 * A model file by folder and path: `root` is one of the profile's models folder ids (or
 * `TRAINER_ROOT`), `id` "checkpoints/v1-5.safetensors" inside it.
 */
export const LocalFilePick = z.object({ root: z.string().min(1), id: z.string().min(1) });
export type LocalFilePick = z.infer<typeof LocalFilePick>;

/** A job's model files: a local base model, and the text encoder and VAE picked for it. */
export const MODEL_ROLES = ["model", "textEncoder", "vae"] as const;
export type ModelRole = (typeof MODEL_ROLES)[number];

/* ── what ai-toolkit (at the pin) takes for a job's training settings ─────────── */

/** toolkit/optimizer.py: the ones its own job form offers. Prodigy picks its own rate. */
export const OPTIMIZERS = [
  "adamw8bit",
  "adamw",
  "adam",
  "adafactor",
  "prodigy",
  "prodigy8bit",
  "automagic",
  // Also in toolkit/optimizer.py and installed at the pin (bitsandbytes, ai-toolkit's own).
  "adam8bit",
  "ademamix8bit",
  "lion8bit",
  "adam8",
  "adamw8",
  "adagrad",
  "automagic2",
  "automagic3",
  "automagic4",
  "adamconvrot",
] as const;
export type Optimizer = (typeof OPTIMIZERS)[number];
/** The optimizers that take two betas (AdEMAMix takes three, the others none). */
export const BETAS_OPTIMIZERS: readonly Optimizer[] = [
  "adamw8bit",
  "adamw",
  "adam",
  "prodigy",
  "prodigy8bit",
  "adam8bit",
  "lion8bit",
  "adam8",
  "adamw8",
  "adamconvrot",
];
/**
 * toolkit/scheduler.py, the ones that work from a job's settings: cosine with restarts gets the
 * whole run as its first cycle (so it never restarts), and only constant_with_warmup warms up.
 */
export const LR_SCHEDULERS = ["constant", "constant_with_warmup", "cosine", "linear"] as const;
export const NETWORK_TYPES = ["lora", "lokr"] as const;
export const TIMESTEP_TYPES = ["sigmoid", "linear", "shift", "weighted"] as const;
export const TIMESTEP_BIASES = ["balanced", "content", "style"] as const;
export const LOSS_TYPES = ["mse", "mae", "wavelet", "stepped"] as const;
export const SAVE_DTYPES = ["bf16", "fp16", "fp32"] as const;
/**
 * What happens to the text encoder: kept, unloaded once every caption is encoded (`cache`:
 * ai-toolkit's `cache_text_embeddings`, which writes a `_t_e_cache` folder into the job's own
 * copy of each part and draws the captions' random changes once), or unloaded with captions
 * ignored (ADR-0023 → Update (49)).
 */
export const TEXT_ENCODER_MODES = ["keep", "cache", "unload"] as const;
/** Wan 2.2's two models: which get a LoRA. */
export const WAN_STAGES = ["both", "high", "low"] as const;
/** ai-toolkit's quantization types (ui/src/app/jobs/new/options.tsx), "" being none. */
export const QTYPES = [
  "qfloat8",
  "float8",
  "convrot8",
  "convrot4",
  "nvfp4",
  "convrotint7",
  "convrotint6",
  "convrotint5",
  "convrotint4",
  "convrotint3",
  "convrotint2",
  "convrotbitnet",
  "uint7",
  "uint6",
  "uint5",
  "uint4",
  "uint3",
  "uint2",
  "convrotw4a8",
] as const;
export const SAMPLE_FORMATS = ["jpg", "png", "webp"] as const;
/** A layer-name filter: one part of a module's name per entry. */
const LayerFilter = z.array(z.string().trim().min(1).max(200)).max(50);

/** What Save every and Sample every count. */
export const EVERY_UNITS = ["steps", "epochs"] as const;
export type EveryUnit = (typeof EVERY_UNITS)[number];

/** Left to the model (null): its preset, tier and ai-toolkit's defaults decide. */
const unset = <T extends z.ZodType>(t: T) => t.nullable().default(null);

const Seed = z
  .number()
  .int()
  .min(0)
  .max(2 ** 31 - 1);

/** A saved LoRA's file name pattern takes these: the job's name, and where it was in training. */
export const LORA_NAME_TOKENS = ["name", "steps", "epochs"] as const;
const LORA_NAME_TOKEN = /\[([a-z]+)\]/g;

/** What's wrong with a LoRA file name pattern (`loraName`), or null when it can be used. */
export function checkLoraName(pattern: string): string | null {
  const p = pattern.trim().replace(/\.safetensors$/i, "");
  if (!p) return "Write a file name.";
  if (p.length > 120) return "Keep it under 120 characters.";
  // biome-ignore lint/suspicious/noControlCharactersInRegex: control characters can't be in a file name
  if (/[<>:"/\\|?*\u0000-\u001f]/.test(p)) return 'Leave out < > : " / \\ | ? *.';
  if (/^\.|\.$/.test(p)) return "Don't start or end it with a dot.";
  // Windows keeps these names for devices, with any extension.
  if (/^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(p))
    return "Windows can't have a file of that name.";
  for (const [, token] of p.matchAll(LORA_NAME_TOKEN))
    if (!(LORA_NAME_TOKENS as readonly string[]).includes(token ?? ""))
      return `[${token}] doesn't work here. Use [name], [steps] or [epochs].`;
  if (/[[\]]/.test(p.replace(LORA_NAME_TOKEN, "")))
    return "Only [name], [steps] and [epochs] go in brackets.";
  return null;
}

/**
 * The file name a job's LoRA gets in the LoRAs folder: the pattern with the job's name and the
 * checkpoint's steps and whole epochs filled in, or its own name in output/ without a pattern.
 */
export function savedLoraFile(
  pattern: string | null,
  file: string,
  vars: Record<(typeof LORA_NAME_TOKENS)[number], string | number>,
): string {
  if (!pattern) return file;
  const stem = pattern
    .trim()
    .replace(/\.safetensors$/i, "")
    .replace(LORA_NAME_TOKEN, (_, token: keyof typeof vars) => String(vars[token] ?? ""));
  return `${stem}.safetensors`;
}

/**
 * One sample picture made at every Sample every, with its own settings (ai-toolkit's
 * `sample.samples[]` items). Null is the model's (the job's resolution for the size); samples
 * made in the app carry every value. `[trigger]` in the prompt becomes the trigger word.
 */
export const SampleSpec = z.object({
  /** Keeps the card while the list is reordered. */
  id: z.string().min(1).max(40),
  /** Empty while being written: such a sample isn't sent (`sentSamples`). */
  prompt: z.string().max(1000),
  negative: unset(z.string().max(1000)),
  width: unset(z.number().int().min(256).max(4096)),
  height: unset(z.number().int().min(256).max(4096)),
  seed: unset(Seed),
  steps: unset(z.number().int().min(1).max(150)),
  guidance: unset(z.number().min(0).max(30)),
  /** The LoRA's strength in it. */
  strength: unset(z.number().min(-4).max(4)),
});
export type SampleSpec = z.infer<typeof SampleSpec>;

/** The samples ai-toolkit makes, in order: the ones with a prompt. Sample files count these. */
export const sentSamples = (s: Pick<JobSettings, "samples">): SampleSpec[] =>
  s.samples.filter((x) => x.prompt.trim());

/**
 * What a job trains with; a new job starts from its preset's `defaults`. The settings after
 * `samples` are null until changed, and only a set one reaches ai-toolkit's config
 * (`settingsConfig` in services/training/config.ts), so jobs made before them train as they did.
 */
export const JobSettings = z.object({
  steps: z.number().int().min(1).max(200_000),
  rank: z.number().int().min(1).max(256),
  alpha: z.number().int().min(1).max(256),
  lr: z.number().positive().max(1),
  batchSize: z.number().int().min(1).max(64),
  resolution: z.number().int().min(256).max(2048),
  saveEvery: z.number().int().min(1),
  sampleEvery: z.number().int().min(1),
  /** What `saveEvery` and `sampleEvery` count; epochs become steps in the config (`everySteps`). */
  saveEveryUnit: z.enum(EVERY_UNITS).default("steps"),
  sampleEveryUnit: z.enum(EVERY_UNITS).default("steps"),
  /**
   * Train this many epochs instead of `steps` (null: train `steps`). They become steps from the
   * job's datasets on each start (`trainSteps`), so adding a dataset makes the run longer.
   */
  epochs: unset(z.number().int().min(1).max(10_000)),
  /** None by default: then the run never stops to sample. */
  samples: z.array(SampleSpec).max(20).default([]),
  optimizer: unset(z.enum(OPTIMIZERS)),
  weightDecay: unset(z.number().min(0).max(1)),
  lrScheduler: unset(z.enum(LR_SCHEDULERS)),
  /** constant_with_warmup's warmup (always sent: ai-toolkit's own default is 1000). */
  warmupSteps: z.number().int().min(0).max(100_000).default(100),
  /** Cosine's and linear's last rate, as a share of the first. */
  lrMinFactor: z.number().min(0).max(1).default(0),
  gradientAccumulation: unset(z.number().int().min(1).max(64)),
  maxGradNorm: unset(z.number().min(0.01).max(100)),
  networkType: unset(z.enum(NETWORK_TYPES)),
  lokrFactor: unset(z.number().int().min(-1).max(64)),
  networkDropout: unset(z.number().min(0).max(0.5)),
  timestepType: unset(z.enum(TIMESTEP_TYPES)),
  /** Over the concept's. */
  timestepBias: unset(z.enum(TIMESTEP_BIASES)),
  lossType: unset(z.enum(LOSS_TYPES)),
  minSnrGamma: unset(z.number().min(0).max(20)),
  noiseOffset: unset(z.number().min(0).max(1)),
  ema: unset(z.boolean()),
  emaDecay: unset(z.number().min(0.9).max(0.99999)),
  gradientCheckpointing: unset(z.boolean()),
  saveDtype: unset(z.enum(SAVE_DTYPES)),
  maxSaves: unset(z.number().int().min(1).max(1000)),
  skipFirstSample: unset(z.boolean()),
  /** Differential output preservation: keeps what the model made for the class without the trigger. */
  dop: unset(z.boolean()),
  dopMultiplier: unset(z.number().min(0).max(10)),
  dopClass: unset(z.string().trim().max(80)),
  /** Blank prompt preservation (BPP); ai-toolkit refuses it with DOP. */
  bpp: unset(z.boolean()),
  bppMultiplier: unset(z.number().min(0).max(10)),
  /** How much a regularization part's images count (`train.reg_weight`). */
  regWeight: unset(z.number().min(0).max(10)),
  /** The run's seed (noise, order): the same seed, the same run. */
  trainingSeed: unset(Seed),
  /** What the model trains in (`train.dtype`). */
  trainDtype: unset(z.enum(SAVE_DTYPES)),
  betas: unset(z.tuple([z.number().min(0).max(0.99999), z.number().min(0).max(0.99999)])),
  /** Drops each text encoder's prompt before encoding (`prompt_dropout_prob`). */
  promptDropout: unset(z.number().min(0).max(1)),
  /** Clips a step's loss (`max_loss`). */
  maxLoss: unset(z.number().positive().max(1000)),
  /** One set of buckets for every part, so a batch mixes them. */
  poolDatasets: unset(z.boolean()),
  textEncoderMode: unset(z.enum(TEXT_ENCODER_MODES)),
  /** SD 1.5 and SDXL: the text encoder gets LoRA layers too (at the same rate). */
  trainTextEncoder: unset(z.boolean()),
  /** SD 1.5 and SDXL v-prediction checkpoints (NoobAI's). */
  vPred: unset(z.boolean()),
  wanStages: unset(z.enum(WAN_STAGES)),
  /** How often Wan's run switches between its two models. */
  switchEvery: unset(z.number().int().min(1).max(1000)),
  quantize: unset(z.boolean()),
  qtype: unset(z.enum(QTYPES)),
  quantizeTe: unset(z.boolean()),
  qtypeTe: unset(z.enum(QTYPES)),
  lowVram: unset(z.boolean()),
  /** SD 1.5 and SDXL: LoRA layers on the convolutions too (0: none). */
  conv: unset(z.number().int().min(0).max(256)),
  convAlpha: unset(z.number().int().min(1).max(256)),
  lokrFullRank: unset(z.boolean()),
  /** Train only layers whose names contain one of these, or skip those that do. */
  onlyLayers: unset(LayerFilter),
  ignoreLayers: unset(LayerFilter),
  /** Start from this LoRA (same shape) while the job has no checkpoint of its own. */
  startLora: unset(LocalFilePick),
  guidanceRescale: unset(z.number().min(0).max(1)),
  /** No samples before this, counted like Sample every (`sampleEveryUnit`): steps or epochs. */
  sampleStartStep: unset(z.number().int().min(0).max(200_000)),
  /** The samples before training on Continue too (`force_first_sample`). */
  sampleOnStart: unset(z.boolean()),
  sampleFormat: unset(z.enum(SAMPLE_FORMATS)),
  /**
   * The file name a LoRA gets when it's saved to the LoRAs (`savedLoraFile`): text with [name],
   * [steps] and [epochs]. Null: its name in output/. Never ai-toolkit's: it finds its own files
   * by the job's name (Keep, Continue), so output/ stays as it names them.
   */
  loraName: unset(
    z
      .string()
      .trim()
      .refine((p) => checkLoraName(p) === null, { message: "Not a usable file name" }),
  ),
});
export type JobSettings = z.infer<typeof JobSettings>;

/** ai-toolkit's base sample seed and walk_seed (shared/aitk.ts): what the old shape's unset ones were. */
const OLD_SEED = 42;

/**
 * Settings saved before samples had their own settings: `samplePrompts` and one size, seed,
 * steps, guidance, negative and strength for all, become `samples` that come out the same (an
 * unset seed walked from 42 by prompt). Applied where saved settings are read: job.json and the
 * training presets, saved and exported.
 */
export function migrateSampleSettings(raw: unknown): unknown {
  if (!raw || typeof raw !== "object" || "samples" in raw || !("samplePrompts" in raw)) return raw;
  const {
    samplePrompts,
    sampleSteps = null,
    guidanceScale = null,
    sampleSeed = null,
    walkSeed = null,
    negativePrompt = null,
    sampleWidth = null,
    sampleHeight = null,
    sampleStrength = null,
    ...rest
  } = raw as Record<string, unknown>;
  const prompts = Array.isArray(samplePrompts)
    ? samplePrompts.filter((p): p is string => typeof p === "string" && !!p.trim())
    : [];
  const seed = typeof sampleSeed === "number" ? sampleSeed : OLD_SEED;
  return {
    ...rest,
    samples: prompts.slice(0, 20).map((prompt, i) => ({
      id: `s${i + 1}`,
      prompt,
      negative: negativePrompt,
      width: sampleWidth,
      height: sampleHeight,
      seed: walkSeed === false ? seed : seed + i,
      steps: sampleSteps,
      guidance: guidanceScale,
      strength: sampleStrength,
    })),
  };
}

/** JobSettings as saved: the old sample shape is read too (`migrateSampleSettings`). */
export const SavedJobSettings = z.preprocess(migrateSampleSettings, JobSettings);

/** Images one training step goes through: its batch, times the accumulated batches. */
export const imagesPerStep = (s: Pick<JobSettings, "batchSize" | "gradientAccumulation">): number =>
  s.batchSize * (s.gradientAccumulation ?? 1);

/**
 * Save every / Sample every in steps: epochs times the steps an epoch takes (`epochImages`
 * images, `imagesPerStep` a step), at least 1. Without images an epoch has no size: `n` as is.
 */
export function everySteps(
  n: number,
  unit: EveryUnit,
  epochImages: number,
  s: Pick<JobSettings, "batchSize" | "gradientAccumulation">,
): number {
  if (unit === "steps" || epochImages <= 0) return n;
  return Math.max(1, Math.round((n * epochImages) / imagesPerStep(s)));
}

/** The steps a job trains: its `epochs` in steps when set and it has images, else `steps`. */
export function trainSteps(
  s: Pick<JobSettings, "steps" | "epochs" | "batchSize" | "gradientAccumulation">,
  epochImages: number,
): number {
  return s.epochs !== null && epochImages > 0
    ? everySteps(s.epochs, "epochs", epochImages, s)
    : s.steps;
}

/**
 * A step in whole epochs, for a LoRA's file name: rounded, as Save every's epochs become steps
 * (`everySteps`), so a file saved at an epoch's end carries that epoch. 0 without images.
 */
export const stepEpochs = (
  step: number,
  s: Pick<JobSettings, "batchSize" | "gradientAccumulation">,
  epochImages: number,
): number => (epochImages > 0 ? Math.round((step * imagesPerStep(s)) / epochImages) : 0);

/** What fixes the LoRA's shape: a job that has trained can't change them (its checkpoints). */
export const SHAPE_SETTINGS = [
  "networkType",
  "rank",
  "alpha",
  "lokrFactor",
  "conv",
  "convAlpha",
  "lokrFullRank",
  "onlyLayers",
  "ignoreLayers",
  "startLora",
] as const;

/** Whether two values of a setting are the same (layer lists and file picks by content). */
export const sameSetting = (a: unknown, b: unknown): boolean =>
  JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

export const JOB_STATUSES = ["draft", "queued", "running", "stopped", "done", "error"] as const;
export type JobStatus = (typeof JOB_STATUSES)[number];

/** The concept a job without one trains as: ai-toolkit's defaults unchanged (jobs before M3). */
export const DEFAULT_CONCEPT = "character";

/** <job>/job.json. Read with `salvage`: it sits in a folder the user edits. */
export const TrainingJobFile = z.object({
  version: z.literal(1).default(1),
  preset: z.string().min(1),
  /** A concept id from presets/training/concepts.json ("object" became "concept"). */
  concept: z
    .string()
    .min(1)
    .default(DEFAULT_CONCEPT)
    .transform((c) => (c === "object" ? "concept" : c)),
  baseModel: BaseModel,
  triggerWord: z.string().trim().max(80).default(""),
  /** The preset's VRAM tier id, or null (a preset without tiers). */
  tier: z.string().nullable().default(null),
  settings: SavedJobSettings,
  /** Library datasets still to copy in; emptied on the first start (ADR-0023 §3). */
  datasets: z.array(JobDatasetRow).default([]),
  /**
   * Each library part's dataset settings as they were when it was copied in, by part name (not
   * folder, so renaming `steve_20` to `steve_5` for other repeats keeps them).
   */
  partSettings: z.record(z.string(), DatasetSettings).default({}),
  /**
   * Each copied-in part's settings as its dataset had them then, by part name: what the job's
   * resets go back to (`JobPart.base`).
   */
  partBases: z.record(z.string(), DatasetSettings).default({}),
  status: z.enum(JOB_STATUSES).default("draft"),
  /** What went wrong on the last run, or null. */
  error: z.string().nullable().default(null),
  createdAt: z.string(),
  startedAt: z.string().nullable().default(null),
  finishedAt: z.string().nullable().default(null),
  /** The ai-toolkit the last run used. */
  trainer: z.object({ version: z.string(), commit: z.string() }).nullable().default(null),
  /**
   * The LoRAs saved under a name of the job's own (`settings.loraName`), by their file in
   * output/: the name each got in loras/trained/<job>/. One saved under its own name isn't here.
   */
  savedLoras: z
    .record(
      z.string(),
      // A file name, never a path: job.json sits in a folder the user edits.
      z.string().refine((name) => checkLoraName(name) === null),
    )
    .default({}),
});
export type TrainingJobFile = z.infer<typeof TrainingJobFile>;

/** How many thumbnails a job part carries for its card. */
export const PART_PREVIEWS = 4;

/** One folder in a job's dataset/, or a library dataset that becomes one on the first start. */
export const JobPart = z.object({
  folder: z.string(),
  name: z.string(),
  repeats: z.number().int(),
  images: z.number().int(),
  captioned: z.number().int(),
  /** The library dataset it's copied from on the first start; null once it's a folder. */
  dataset: z.string().nullable().default(null),
  /** How it trains: the job's own copy, else (still to copy in) its dataset's, else the defaults. */
  settings: DatasetSettings,
  /** The job has its own copy of the settings (`partSettings`). */
  own: z.boolean(),
  /**
   * What its dataset says, which the job's resets compare to and go back to: the library
   * dataset's settings while it's still to copy in, else theirs when it was copied in.
   */
  base: DatasetSettings,
  /** Thumbnails of its first few images (PART_PREVIEWS): its own folder's, else its dataset's. */
  previews: z.array(z.string()).default([]),
});
export type JobPart = z.infer<typeof JobPart>;

/**
 * Images one epoch of a job goes through (`epochImageCount`). `flipX`: the concept's mirroring,
 * for a part without settings of its own (a folder made by hand).
 */
export const jobEpochImages = (
  parts: Array<Pick<JobPart, "images" | "repeats" | "settings" | "own" | "dataset">>,
  flipX: boolean | undefined,
): number =>
  epochImageCount(
    parts.map((p) => ({ ...p, settings: p.own || p.dataset ? p.settings : null })),
    flipX,
  );

/** A running job's progress, from ai-toolkit's control row. */
export const JobProgress = z.object({
  step: z.number().int(),
  totalSteps: z.number().int(),
  /** "1.82 iter/sec", as ai-toolkit says it. */
  speed: z.string(),
  /** What it's doing ("Loading model", "Caching latents", "Training"…). */
  info: z.string(),
  /** Asked to stop: "save" while it saves first, "now" once it's stopping. */
  stopping: z.enum(["save", "now"]).nullable().default(null),
});
export type JobProgress = z.infer<typeof JobProgress>;

export const TrainingJob = z.object({
  name: z.string(),
  /** The training folder (profile folder id) it's in. */
  folderId: z.string(),
  job: TrainingJobFile,
  parts: z.array(JobPart),
  /** Null unless it's running (or just stopped). */
  progress: JobProgress.nullable(),
});
export type TrainingJob = z.infer<typeof TrainingJob>;

/** A base model as the New job form picks it: local files by folder and path, or a repo. */
export const BaseModelPick = z.discriminatedUnion("kind", [
  LocalFilePick.extend({
    kind: z.literal("local"),
    textEncoder: LocalFilePick.optional(),
    vae: LocalFilePick.optional(),
  }),
  z.object({ kind: z.literal("hf"), repo: HfRepo }),
]);
export type BaseModelPick = z.infer<typeof BaseModelPick>;

/**
 * PUT /api/training/jobs/:name/model: what a job that hasn't trained trains. Another model, tier or
 * type brings its settings (`settings`, a saved preset's, else the model's for that type and tier).
 */
export const JobModelBody = z.object({
  preset: z.string().min(1),
  tier: z.string().nullable().default(null),
  concept: z.string().min(1),
  /**
   * Left out: the job's for the same model, else the model's Hugging Face repo. A local pick
   * without a text encoder or VAE keeps the job's.
   */
  baseModel: BaseModelPick.optional(),
  /**
   * The job's text encoder and VAE on their own, with any base model: null is ai-toolkit's own,
   * left out keeps the job's (another model starts without).
   */
  textEncoder: LocalFilePick.nullable().optional(),
  vae: LocalFilePick.nullable().optional(),
  settings: JobSettings.optional(),
});
export type JobModelBody = z.input<typeof JobModelBody>;

/** PUT /api/training/jobs/:name/trigger: the job's one trigger word, for every dataset. */
export const JobTriggerBody = z.object({ triggerWord: z.string().trim().max(80) });

export const CreateJobBody = z.object({
  name: JobName,
  preset: z.string().min(1),
  /** These three: a clone keeps its source's unless others are given. */
  concept: z.string().min(1).optional(),
  /** Left out: a clone's source's for the same model, else the model's Hugging Face repo. */
  baseModel: BaseModelPick.optional(),
  triggerWord: z.string().trim().max(80).optional(),
  /** The preset's VRAM tier; a clone keeps its source's when the model stays the same. */
  tier: z.string().optional(),
  /**
   * Dataset parts: a library dataset's, copied in on the first start, or an empty folder to drop
   * images into. More can be added in Explorer later.
   */
  parts: z
    .array(
      z.object({
        name: PartName,
        repeats: z.number().int().min(1).max(10_000),
        dataset: DatasetName.optional(),
      }),
    )
    .max(20)
    .default([]),
  /** Anything not given comes from the preset's defaults. */
  settings: JobSettings.partial().default({}),
  /** Clone: copy this job's dataset/ folders (then `parts` is ignored). */
  cloneOf: JobName.optional(),
});
export type CreateJobBody = z.input<typeof CreateJobBody>;

/** A job's folders, for Open folder. */
export const JOB_FOLDERS = ["job", "dataset", "output", "logs"] as const;
export const RevealJobBody = z.object({ folder: z.enum(JOB_FOLDERS).default("job") });
export type RevealJobBody = z.input<typeof RevealJobBody>;

/* ── settings presets (the profile's training-presets.json) ───────────────── */

/**
 * A job's training settings saved under a name, to apply to a job or a new one, and to export
 * and import as a file. Not to be confused with the model presets below (sd15, sdxl…).
 */
export const SettingsPreset = z.object({
  id: z.string().min(1).max(60),
  name: z.string().trim().min(1).max(80),
  /** The model preset, tier and LoRA type it was saved from: picking it in New job sets them. */
  model: z.string().nullable().default(null),
  tier: z.string().nullable().default(null),
  concept: z.string().nullable().default(null),
  settings: SavedJobSettings,
  savedAt: z.string(),
});
export type SettingsPreset = z.infer<typeof SettingsPreset>;

/** Read with `salvage`, so one broken preset doesn't lose the others. */
export const SettingsPresetsFile = z.object({
  format: z.literal("blombo.training-presets/1").default("blombo.training-presets/1"),
  presets: z.array(SettingsPreset).max(200).default([]),
});
export type SettingsPresetsFile = z.infer<typeof SettingsPresetsFile>;

/** A preset as an exported .json file. */
export const SettingsPresetExport = z.object({
  format: z.literal("blombo.training-preset/1"),
  name: SettingsPreset.shape.name,
  model: SettingsPreset.shape.model,
  tier: SettingsPreset.shape.tier,
  concept: SettingsPreset.shape.concept,
  settings: SavedJobSettings,
});
export type SettingsPresetExport = z.infer<typeof SettingsPresetExport>;

/** Save settings as a new preset, or over the preset `id`. */
export const SaveSettingsPresetBody = z.object({
  id: SettingsPreset.shape.id.optional(),
  name: SettingsPreset.shape.name,
  model: SettingsPreset.shape.model,
  tier: SettingsPreset.shape.tier,
  concept: SettingsPreset.shape.concept,
  settings: JobSettings,
});
export type SaveSettingsPresetBody = z.infer<typeof SaveSettingsPresetBody>;

/** An exported file's parsed JSON, checked on the server (`SettingsPresetExport`). */
export const ImportSettingsPresetBody = z.object({ file: z.unknown() });

/**
 * A preset's settings for a job: all of them but the samples, which stay the job's; a job that
 * has trained also keeps its LoRA's shape (`SHAPE_SETTINGS`: its checkpoints resume only into the
 * same network).
 */
export function presetForJob(
  preset: JobSettings,
  job: Pick<TrainingJobFile, "settings" | "startedAt">,
): JobSettings {
  const samples = job.settings.samples;
  if (!job.startedAt) return { ...preset, samples };
  const kept = Object.fromEntries(SHAPE_SETTINGS.map((k) => [k, job.settings[k]]));
  return { ...preset, ...kept, samples };
}

/* ── model presets (presets/training/models/<id>.json) ────────────────────── */

/**
 * How a preset trains on a GPU of a given size (ADR-0023 §4): settings it changes and config
 * merged over the preset's. The job form picks the biggest tier the GPU's memory reaches.
 */
export const TrainingTier = z.object({
  id: z.string(),
  /** "16 GB and up". */
  label: z.string(),
  /** GPU memory in GiB, as the stats report it (a 16 GB card reads about 15.9). */
  minVram: z.number().min(0),
  /** The card size New job's preset list names a smaller tier by ("Krea 2 [16 GB]"). */
  short: z.string().optional(),
  settings: JobSettings.pick({ resolution: true }).partial().default({}),
  config: z.record(z.string(), z.unknown()).default({}),
});
export type TrainingTier = z.infer<typeof TrainingTier>;

/** The biggest tier a GPU with `vram` GiB reaches, else the smallest; null without tiers. */
export function pickTier(tiers: TrainingTier[], vram: number | null): TrainingTier | null {
  const bySize = [...tiers].sort((a, b) => b.minVram - a.minVram);
  return bySize.find((t) => vram !== null && vram >= t.minVram) ?? bySize.at(-1) ?? null;
}

/**
 * One thing a model preset needs, as Get base model lists it (ADR-0023 §5):
 *  - `models`: a model file a job can train from (Use it): downloaded into the trainer's own
 *    models folder; one of that name already in a profile models folder counts as here, and is
 *    the card pickers' recommended pick;
 *  - `hub`: files ai-toolkit only reads from a Hugging Face repo, into the trainer's cache;
 *  - `aitk`: a ComfyUI file ai-toolkit finds by name in its own models folder (`MODELS_PATH`).
 */
export const TrainingPart = z.discriminatedUnion("to", [
  z.object({
    to: z.literal("models"),
    /** The card picker it's recommended in. */
    role: z.enum(MODEL_ROLES),
    label: z.string(),
    repo: HfRepo,
    /** Its path in the repo. */
    file: z.string(),
    kind: z.enum(MODEL_KINDS),
    /** Its file name here, when not the repo's. */
    name: z.string().optional(),
  }),
  z.object({
    to: z.literal("hub"),
    label: z.string(),
    repo: HfRepo,
    /** Repo folders ("text_encoder/", every file below) and files. */
    include: z.array(z.string()).min(1),
  }),
  z.object({ to: z.literal("aitk"), label: z.string(), repo: HfRepo, file: z.string() }),
]);
export type TrainingPart = z.infer<typeof TrainingPart>;

/** A preset's part as the Get base model window shows it. */
export const TrainingPartStatus = z.object({
  label: z.string(),
  to: z.enum(["models", "hub", "aitk"]),
  role: z.enum(MODEL_ROLES).nullable(),
  repo: z.string(),
  /**
   * Where its files go, inside the trainer's cache
   * ("models/diffusion_models/z_image_bf16.safetensors"); for a `models` part found in a profile
   * models folder, its path in that folder.
   */
  dest: z.string(),
  /** Bytes in all, and bytes already there; null when Hugging Face couldn't list it. */
  size: z.number().nullable(),
  have: z.number(),
  files: z.number(),
  missing: z.number(),
  /** A `models` part that's here: in a profile models folder, or downloaded (`TRAINER_ROOT`). */
  found: LocalFilePick.nullable(),
  /** Why it couldn't be listed (offline, gated without a key). */
  error: z.string().nullable(),
});
export type TrainingPartStatus = z.infer<typeof TrainingPartStatus>;

/** What a part's Download queued (0 when everything was there or queued already). */
export const PartsQueued = z.object({ queued: z.number().int() });
export type PartsQueued = z.infer<typeof PartsQueued>;

/** A model preset's tuning for one LoRA type (`TrainingPreset.concepts`). */
export const PresetTuning = z.object({
  settings: JobSettings.partial().default({}),
  config: z.record(z.string(), z.unknown()).default({}),
});
export type PresetTuning = z.infer<typeof PresetTuning>;

export const TrainingPreset = z.object({
  id: z.string(),
  label: z.string(),
  /** Its place in the job form's list (the first is picked for a new job). */
  order: z.number().default(100),
  /** ai-toolkit's arch id ("sd15"). */
  arch: z.string(),
  /**
   * The Civitai base models (shared/basemodels' names) a local checkpoint may be; the card
   * picker marks those. Empty where Civitai has no names for the family.
   */
  baseModels: z.array(z.string()).default([]),
  /** Where its base model can come from: files from the models folders, or the repo. */
  sources: z.array(z.enum(["local", "hf"])).min(1),
  /**
   * The card pickers: the models folder kind of a `local` base model's file, and ai-toolkit's
   * model config keys for a text encoder and VAE file where its loader takes one (with either
   * base model).
   */
  pick: z
    .object({
      kind: z.enum(["checkpoints", "diffusion_models"]).default("checkpoints"),
      textEncoder: z.string().nullable().default(null),
      vae: z.string().nullable().default(null),
      /** Merged into the config for a local base model (where its other parts come from). */
      config: z.record(z.string(), z.unknown()).default({}),
    })
    .prefault({}),
  /**
   * What the Model card shows for a text encoder or VAE the loader takes no file for (no `pick`
   * key): the repo ai-toolkit loads it from, or that it's part of the base model.
   */
  fixed: z.object({ textEncoder: z.string().optional(), vae: z.string().optional() }).default({}),
  /** What Get base model lists. */
  parts: z.array(TrainingPart).default([]),
  /** The repo `hf` sources default to. */
  hfRepo: z.string().nullable().default(null),
  defaults: JobSettings,
  /** Merged over ai-toolkit's base process config (from its UI's defaults for this arch). */
  config: z.record(z.string(), z.unknown()).default({}),
  /** VRAM tiers, biggest first; none where ai-toolkit has nothing to change (SD 1.5, SDXL). */
  tiers: z.array(TrainingTier).default([]),
  /**
   * Tuning per LoRA type, by concept id (character, style, concept): settings over `defaults`
   * and config over `config`; a tier's still win, since they're what fits the GPU.
   */
  concepts: z.record(z.string(), PresetTuning).default({}),
});
export type TrainingPreset = z.infer<typeof TrainingPreset>;

/** One entry of New job's preset list: a model preset on one of its tiers ("Krea 2 [16 GB]"). */
export interface PresetChoice {
  /** "krea2:low", or the model's id without tiers. */
  id: string;
  preset: TrainingPreset;
  tier: TrainingTier | null;
  label: string;
}

export function presetChoices(presets: TrainingPreset[]): PresetChoice[] {
  return presets.flatMap((p): PresetChoice[] =>
    p.tiers.length
      ? p.tiers.map((t, i) => ({
          id: `${p.id}:${t.id}`,
          preset: p,
          tier: t,
          // The biggest tier is the model's plain name.
          label: i === 0 ? p.label : `${p.label} [${t.short ?? t.label}]`,
        }))
      : [{ id: p.id, preset: p, tier: null, label: p.label }],
  );
}

/**
 * What a job trains (presets/training/concepts.json, ADR-0023 §4): only settings the pinned
 * ai-toolkit has. `contentOrStyle` is its Timestep bias: `content` leans on high-noise steps
 * (shape, composition), `style` on low-noise ones (detail, texture).
 */
export const TrainingConcept = z.object({
  id: z.string(),
  label: z.string(),
  description: z.string(),
  contentOrStyle: z.enum(["balanced", "content", "style"]),
  captionDropout: z.number().min(0).max(1),
  /** Adds a mirrored copy of each image, so an epoch is twice as long. */
  flipX: z.boolean(),
  /** Checked when a job is made. */
  triggerRequired: z.boolean(),
  /**
   * The first sample a job adds takes the first; `[trigger]` becomes the trigger word, or
   * nothing without one.
   */
  samplePrompts: z.array(z.string().trim().min(1).max(1000)).max(20),
});
export type TrainingConcept = z.infer<typeof TrainingConcept>;

/** A sample prompt as ai-toolkit fills it in (`[trigger]` and `[name]` become the trigger word), trimmed to show. */
export function fillTrigger(prompt: string, trigger: string): string {
  return prompt.replaceAll("[trigger]", trigger).replaceAll("[name]", trigger).trim();
}

export const TrainingOverview = z.object({
  /** The open profile's training folders (the first is main), or none yet. */
  folders: z.array(z.object({ id: z.string(), name: z.string(), path: z.string() })),
  /** Where a training folder would go when the profile has none. */
  suggestedFolder: z.string(),
  trainerInstalled: z.boolean(),
  presets: z.array(TrainingPreset),
  concepts: z.array(TrainingConcept),
  jobs: z.array(TrainingJob),
  /** The waiting jobs' names, next first. */
  queue: z.array(z.string()),
  /** Each job's newest sample (a thumbnail URL), by job name; jobs without one are left out. */
  covers: z.record(z.string(), z.string()),
  /**
   * Each job's base model, text encoder and VAE files that aren't on disk any more, by job name; jobs with none
   * are left out. Beside the jobs, not in them: a job also arrives over the bus and as a save's
   * answer, and this is only looked up when the list is read.
   */
  missing: z.record(z.string(), z.array(z.enum(MODEL_ROLES))),
});
export type TrainingOverview = z.infer<typeof TrainingOverview>;

/* ── results (a job's output/) ────────────────────────────────────────────── */

/** Sample thumbnails' width; the full picture is the URL without `?size=`. */
export const SAMPLE_THUMB = 320;

/**
 * One sample image ai-toolkit made: `output/samples/<unix ms>__<step, 9 digits>_<prompt>.jpg`.
 * A job that was continued may have made a step twice; only the newest is listed.
 */
export const TrainingSample = z.object({
  file: z.string(),
  step: z.number().int(),
  /** Which sample (0-based), among the ones sent (`sentSamples`). */
  index: z.number().int(),
  url: z.string(),
  thumb: z.string(),
});
export type TrainingSample = z.infer<typeof TrainingSample>;

/**
 * A LoRA a job's runs saved: `<job>_<step, 9 digits>.safetensors`, or the final `<job>.safetensors`.
 * ai-toolkit keeps only the newest few in output/ (Keep saves); the others are listed from the
 * log, without a file.
 */
export const TrainingCheckpoint = z.object({
  file: z.string(),
  /** Null for the final one. */
  step: z.number().int().nullable(),
  /** Still in output/; size and time only then. */
  exists: z.boolean(),
  size: z.number().nullable(),
  modifiedAt: z.string().nullable(),
  /** Saved to the LoRAs: its file is in loras/trained/<job>/. */
  saved: z.boolean(),
  /** Its file name there: the one it was saved as, else the one Save to LoRAs gives it. */
  savedAs: z.string(),
});
export type TrainingCheckpoint = z.infer<typeof TrainingCheckpoint>;

export const TrainingResults = z.object({
  /** By step, then prompt. */
  samples: z.array(TrainingSample),
  /** Final first, then newest step first. */
  checkpoints: z.array(TrainingCheckpoint),
  /** Where Save to LoRAs puts them (loras/trained/<job>/), or null without a models folder. */
  lorasFolder: z.string().nullable(),
});
export type TrainingResults = z.infer<typeof TrainingResults>;

/** Where training's LoRAs go in the main models folder. */
export const TRAINED_LORAS = "loras/trained";

/** A saved LoRA's name as LoRA tags and instant LoRAs write it: `trained/<job>/<file, no extension>`. */
export function trainedLoraName(job: string, file: string): string {
  return `trained/${job}/${file.replace(/\.safetensors$/i, "")}`;
}

/** One metric ai-toolkit logs ("loss/loss", "learning_rate"): [step, value] in step order. */
export const CurveSeries = z.object({
  key: z.string(),
  points: z.array(z.tuple([z.number(), z.number()])),
});
export type CurveSeries = z.infer<typeof CurveSeries>;

export const TrainingCurves = z.object({ series: z.array(CurveSeries) });
export type TrainingCurves = z.infer<typeof TrainingCurves>;

/** The end of a job's logs/log.txt (terminal colors taken out). */
export const TrainingLog = z.object({
  text: z.string(),
  /** The byte the text ends at: `training.log` messages from there continue it. */
  size: z.number(),
});
export type TrainingLog = z.infer<typeof TrainingLog>;

export const CopyLoraBody = z.object({ file: z.string().min(1).max(200) });
export type CopyLoraBody = z.infer<typeof CopyLoraBody>;

/** A LoRA saved to the LoRAs: the file name it got in loras/trained/<job>/. */
export const CopiedLora = z.object({ file: z.string() });
export type CopiedLora = z.infer<typeof CopiedLora>;

/* ── the dataset library (<main training folder>/_datasets/<name>/) ───────── */

/** Images a dataset takes (with a same-named .txt caption each). */
export const DATASET_IMAGE = /\.(png|jpe?g|webp)$/i;
/** Dataset thumbnails' width; the full picture is the URL without `?size=`. */
export const DATASET_THUMB = 320;
/** The largest image one upload takes. */
export const DATASET_MAX_IMAGE = 200 * 1024 * 1024;

/** One library dataset, for the list. */
export const TrainingDataset = z.object({
  name: z.string(),
  images: z.number().int(),
  captioned: z.number().int(),
  /** The first image's thumbnail, or null when it's empty. */
  cover: z.string().nullable(),
  /** Its settings' repeats: what a job part takes by default. */
  repeats: z.number().int(),
});
export type TrainingDataset = z.infer<typeof TrainingDataset>;

/**
 * A crop of a dataset image, in pixels of the picture as training sees it (EXIF rotation applied).
 * The image itself never changes; a job crops its copy when it copies the dataset in.
 */
export const ImageCrop = z.object({
  x: z.number().int().min(0),
  y: z.number().int().min(0),
  w: z.number().int().min(16),
  h: z.number().int().min(16),
});
export type ImageCrop = z.infer<typeof ImageCrop>;

/**
 * A dataset's crops, by image name (`DATASET_CROPS_FILE` in its folder). Each remembers the file it
 * was made on (size and bytes), so a different file under that name is never cropped by it.
 */
export const SavedCrop = ImageCrop.extend({
  width: z.number().int(),
  height: z.number().int(),
  bytes: z.number().int(),
});
export type SavedCrop = z.infer<typeof SavedCrop>;
export const DatasetCrops = z.object({
  version: z.literal(1).default(1),
  crops: z.record(z.string(), SavedCrop).default({}),
});
export type DatasetCrops = z.infer<typeof DatasetCrops>;
export const DATASET_CROPS_FILE = "blombo-crops.json";

/** Add a library dataset to a job: a part named after it, copied in on the job's next start. */
export const AddJobPartBody = z.object({
  dataset: DatasetName,
  /** Without it, the dataset's own repeats. */
  repeats: z.number().int().min(1).max(10_000).optional(),
});
export type AddJobPartBody = z.infer<typeof AddJobPartBody>;

/** Stop a job; `save` first saves a checkpoint (and its optimizer state), so Continue picks up there. */
export const StopJobBody = z.object({ save: z.boolean().default(false) });
export type StopJobBody = z.infer<typeof StopJobBody>;

/** Set an image's crop, or drop it (null). */
export const SetCropBody = z.object({
  file: z.string().min(1).max(255),
  crop: ImageCrop.nullable(),
});
export type SetCropBody = z.infer<typeof SetCropBody>;

/** One image in a dataset, with its caption (null without a .txt). */
export const DatasetImage = z.object({
  file: z.string(),
  caption: z.string().nullable(),
  url: z.string(),
  thumb: z.string(),
  /** Its size as training sees it (EXIF rotation applied); null when it can't be read. */
  width: z.number().int().nullable(),
  height: z.number().int().nullable(),
  /** The file's size in bytes. */
  bytes: z.number().int(),
  /** Its crop, when it has one made on this file. */
  crop: ImageCrop.nullable().default(null),
});
export type DatasetImage = z.infer<typeof DatasetImage>;

/** The size an image trains at before ai-toolkit fits it to the job's resolution: its crop's, else its own. */
export function trainedSize(image: {
  width: number | null;
  height: number | null;
  crop?: ImageCrop | null;
}): { width: number | null; height: number | null } {
  return image.crop
    ? { width: image.crop.w, height: image.crop.h }
    : { width: image.width, height: image.height };
}

/** Under the minimum size (`DatasetSettings.trainingSize`): its shorter edge as it trains is smaller. */
export function smallForTraining(
  image: { width: number | null; height: number | null; crop?: ImageCrop | null },
  size: number | null,
): boolean {
  const { width: w, height: h } = trainedSize(image);
  return !!size && !!w && !!h && Math.min(w, h) < size;
}

export const DatasetDetail = z.object({
  name: z.string(),
  /** Its folder, to show where it is. */
  path: z.string(),
  images: z.array(DatasetImage),
  settings: DatasetSettings,
  /** How many of its images are in its Removed view. */
  removed: z.number().int(),
});
export type DatasetDetail = z.infer<typeof DatasetDetail>;

/** A removal's id: when it happened (ms) and a few random letters, `1795770000000-k3f9`. */
export const RemovedImageId = z.string().regex(/^\d{13}-[0-9a-z]{4}$/);

/**
 * An image moved out of a dataset into its Removed view (the profile's trash) with its caption,
 * until it's put back or cleared.
 */
export const RemovedDatasetImage = z.object({
  id: RemovedImageId,
  file: z.string(),
  caption: z.string().nullable(),
  /** When it was removed (ms). */
  removedAt: z.number(),
  url: z.string(),
  thumb: z.string(),
});
export type RemovedDatasetImage = z.infer<typeof RemovedDatasetImage>;

/* ── duplicates (services/training/duplicates.ts) ─────────────────────────── */

/**
 * same-file: the same bytes · same-picture: resized, re-saved or a little edited · mirrored: the
 * same picture flipped · crop: `a` is a part of `b` (any size, mirrored or not).
 */
export const DUPLICATE_KINDS = ["same-file", "same-picture", "mirrored", "crop"] as const;
export type DuplicateKind = (typeof DUPLICATE_KINDS)[number];

export const DatasetDuplicate = z.object({
  kind: z.enum(DUPLICATE_KINDS),
  a: z.string(),
  b: z.string(),
  /** How alike their colors are once lined up, 0–1 (1 for the same file). */
  score: z.number(),
});
export type DatasetDuplicate = z.infer<typeof DatasetDuplicate>;

export const DatasetDuplicates = z.object({
  /** The images that were compared: ones added since aren't in the answer. */
  files: z.array(z.string()),
  duplicates: z.array(DatasetDuplicate),
  /** How long the check took. */
  seconds: z.number(),
});
export type DatasetDuplicates = z.infer<typeof DatasetDuplicates>;

/** The duplicate check's stages, in order: reading the images, finding candidate pairs, judging them. */
export const DUPLICATE_PHASES = ["reading", "finding", "comparing"] as const;
export type DuplicatePhase = (typeof DUPLICATE_PHASES)[number];

/**
 * A dataset's duplicate check, started from its panel: the stage it's in and how far (`done` of
 * `total`: images read, images looked up, candidate pairs judged) while it runs, and the last
 * answer, kept until the server restarts.
 */
export const DuplicateCheckState = z.object({
  running: z.boolean(),
  phase: z.enum(DUPLICATE_PHASES),
  done: z.number().int(),
  total: z.number().int(),
  result: DatasetDuplicates.nullable(),
  error: z.string().nullable(),
});
export type DuplicateCheckState = z.infer<typeof DuplicateCheckState>;

export const CreateDatasetBody = z.object({ name: DatasetName });
export type CreateDatasetBody = z.infer<typeof CreateDatasetBody>;

/** A dataset's new name. */
export const RenameDatasetBody = z.object({ name: DatasetName });
export type RenameDatasetBody = z.infer<typeof RenameDatasetBody>;

/** A caption written as `<image's name>.txt` next to it. */
export const CaptionBody = z.object({
  file: z.string().min(1).max(255),
  text: z.string().max(10_000),
});
export type CaptionBody = z.infer<typeof CaptionBody>;

/** An uploaded image's name in the dataset: its own, or "name (2).png" when the name was taken. */
export const AddedDatasetImage = z.object({ file: z.string() });
export type AddedDatasetImage = z.infer<typeof AddedDatasetImage>;

/** What Auto rename did: images now named 1.png, 2.png…, and how many of those became PNG. */
export const RenumberedDataset = z.object({
  renamed: z.number().int(),
  converted: z.number().int(),
});
export type RenumberedDataset = z.infer<typeof RenumberedDataset>;
