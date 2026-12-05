/**
 * Local models: files under the profile's models root, grouped by kind. Files next to a model
 * give it Civitai-style info, and the folder named after it holds its pictures:
 *
 *   foo.safetensors
 *   foo.civitai.info                  Civitai model/version JSON
 *   foo.json                          A1111 extra-network notes
 *   foo_data/thumbs/global.jpg        what cards show
 *   foo_data/thumbs/global_raw.png    the full-size original (server/services/modelthumbs.ts)
 *   foo_data/thumbs/<scope ids>.jpg   pictures for scopes (shared/scopes.ts)
 */
import { z } from "zod";
import { MODEL_KINDS, type ModelKind } from "./constants.ts";
import { TRIGGER_AT } from "./prompt/instant.ts";
import { SafetensorsInfo } from "./safetensors.ts";

export const MODEL_EXTENSIONS = [
  ".safetensors",
  ".ckpt",
  ".pt",
  ".pth",
  ".bin",
  ".gguf",
  ".sft",
  ".onnx",
] as const;

/** Folders under the models root for each kind, in the order ComfyUI reads them. */
export const MODEL_FOLDERS: Record<ModelKind, string[]> = {
  checkpoints: ["checkpoints"],
  diffusion_models: ["diffusion_models", "unet"],
  loras: ["loras"],
  vae: ["vae"],
  text_encoders: ["text_encoders", "clip"],
  upscale_models: ["upscale_models"],
  controlnet: ["controlnet", "t2i_adapter"],
  embeddings: ["embeddings"],
  sams: ["sams"],
  ultralytics: ["ultralytics"],
  audio_encoders: ["audio_encoders"],
};

/** The name ComfyUI lists a local model under (its path inside the kind folder). */
export function comfyNameOf(model: { folder: string; file: string }): string {
  return model.folder ? `${model.folder}/${model.file}` : model.file;
}

/** The key a model's marks (favorites) are saved under: its kind and ComfyUI name. */
export function modelKey(kind: ModelKind, comfyName: string): string {
  return `${kind}/${comfyName.replace(/\\/g, "/")}`;
}

/** A LoRA's strength slider runs 0–2 unless its model info sets another range. */
export const DEFAULT_STRENGTH_RANGE: [number, number] = [0, 2];

/** A slider range: lowest and highest strength, lowest first. */
export const StrengthRange = z
  .tuple([z.number().min(-10).max(10), z.number().min(-10).max(10)])
  .refine(([min, max]) => min < max, "Make the lowest strength smaller than the highest.");

/** The kinds that are a workflow's main model, so they can carry generation settings. */
export const MAIN_MODEL_KINDS: readonly ModelKind[] = ["checkpoints", "diffusion_models"];

/**
 * A main model's generation settings (Blombo's "generation settings" in the A1111 .json), set in
 * the model info dialog. They're applied only when you ask (the model's right-click menu → Use
 * generation settings); every field is optional, and only the set ones are applied.
 */
export const ModelGeneration = z.object({
  positive: z.string().max(20_000).optional(),
  negative: z.string().max(20_000).optional(),
  sampler: z.string().min(1).max(120).optional(),
  scheduler: z.string().min(1).max(120).optional(),
  steps: z.number().int().min(1).max(1000).optional(),
  cfg: z.number().min(0).max(100).optional(),
  width: z.number().int().min(16).max(16384).optional(),
  height: z.number().int().min(16).max(16384).optional(),
});
export type ModelGeneration = z.infer<typeof ModelGeneration>;

/**
 * A main model's settings keyed by role, for "Use generation settings": the model itself plus
 * every setting it has. Prompts left empty aren't applied.
 */
export function generationRoles(model: {
  kind: ModelKind;
  folder: string;
  file: string;
  generation: ModelGeneration | null;
}): Record<string, unknown> {
  const g = model.generation ?? {};
  const roles: Record<string, unknown> = {
    [model.kind === "checkpoints" ? "model.checkpoint" : "model.unet"]: comfyNameOf(model),
  };
  const put = (role: string, v: unknown) => {
    if (v !== undefined && v !== "") roles[role] = v;
  };
  put("prompt.positive", g.positive?.trim());
  put("prompt.negative", g.negative?.trim());
  put("sampler.name", g.sampler);
  put("sampler.scheduler", g.scheduler);
  put("sampler.steps", g.steps);
  put("sampler.cfg", g.cfg);
  put("latent.width", g.width);
  put("latent.height", g.height);
  return roles;
}

/** One of a model's pictures for scopes (`<model>_data/thumbs/<key>.*`). */
export const ModelPicture = z.object({
  /** Sorted scope ids joined by "+" (shared/scopes.ts → pictureKey). */
  key: z.string(),
  thumb: z.string(),
  /** Its full size, when that's an image. */
  raw: z.string().nullable(),
  mtime: z.number(),
});
export type ModelPicture = z.infer<typeof ModelPicture>;

export const LocalModel = z.object({
  /**
   * Path inside its model folder with forward slashes ("loras/style/foo.safetensors"), as
   * ComfyUI names it. Unique: a higher folder's file hides the same path in a lower one.
   */
  id: z.string(),
  /** The id of the profile's model folder it's in; `_global` when another profile shares it. */
  root: z.string(),
  /** Shared with every profile (ADR-0026): from this profile, or from another one. */
  shared: z.boolean().optional(),
  kind: z.enum(MODEL_KINDS),
  /** Display name: Civitai's name when known, else the file name without extension. */
  name: z.string(),
  file: z.string(),
  /** Subfolder inside the kind folder ("" or "style/anime"). */
  folder: z.string(),
  size: z.number(),
  mtime: z.number(),
  /** When the file was created (birth time; Linux file systems without one give 0). */
  ctime: z.number().default(0),
  /** The global picture (`<model>_data/thumbs/global.*`) or, without one, Civitai's. */
  thumb: z.string().nullable(),
  /** The global picture's full size (`thumbs/global_raw.*`, images only) for big views. */
  rawThumb: z.string().nullable().default(null),
  /** Its pictures for scopes; which one a card shows is `pickPicture`'s call. */
  pictures: z.array(ModelPicture).default([]),
  baseModel: z.string().nullable(),
  /** Your trigger words (the A1111 .json's activation text) or, without them, Civitai's. */
  triggerWords: z.array(z.string()),
  /** Strength a LoRA tag gets when it's added ("preferred weight" in the A1111 .json). */
  weight: z.number().nullable().default(null),
  /** The strength slider's range (Blombo's "strength range" in the A1111 .json). */
  strengthRange: z.tuple([z.number(), z.number()]).default(DEFAULT_STRENGTH_RANGE),
  /** A LoRA picked from a picker goes in without a prompt tag (shared/prompt/instant.ts). */
  instant: z.boolean().default(true),
  /** Where an instant LoRA's trigger words go in the prompt. */
  triggerAt: z.enum(TRIGGER_AT).default("start"),
  /** A checkpoint's or diffusion model's generation settings; null when none are set. */
  generation: ModelGeneration.nullable().default(null),
  hasInfo: z.boolean(),
  /**
   * The Civitai model and version this file is, from its .civitai.info file or, without one,
   * from a lookup by hash (`lookup`; nothing is written next to the model then).
   */
  civitai: z
    .object({ modelId: z.number(), versionId: z.number(), lookup: z.boolean() })
    .nullable()
    .default(null),
  /** SHA256 (uppercase hex), from its .civitai.info file or the background lookup's hashing. */
  sha256: z.string().nullable().default(null),
});
export type LocalModel = z.infer<typeof LocalModel>;

/** Background hashing and Civitai lookup of local models (Models → Local shows it). */
export const LookupState = z.object({
  running: z.boolean(),
  /** Models checked so far in this run, out of `total`. */
  done: z.number().int(),
  total: z.number().int(),
  /** Matched on Civitai in this run. */
  found: z.number().int(),
  /** The file being hashed right now. */
  current: z.string().nullable(),
  /** Why the last run stopped early (Civitai unreachable…). */
  error: z.string().nullable(),
});
export type LookupState = z.infer<typeof LookupState>;

/** What a lookup by hash learned about a local model. */
export const LookupInfo = z.object({
  modelId: z.number(),
  versionId: z.number(),
  name: z.string(),
  version: z.string().nullable(),
  type: z.string().nullable(),
  baseModel: z.string().nullable(),
  trainedWords: z.array(z.string()),
  creator: z.string().nullable(),
  /** Proxied first image. */
  image: z.string().nullable(),
  description: z.string().nullable(),
});
export type LookupInfo = z.infer<typeof LookupInfo>;

export const ModelList = z.object({
  /** The main model folder ("" when the profile has none). */
  root: z.string(),
  /** Whether any of the profile's model folders is there. */
  exists: z.boolean(),
  /** Every model folder, main first. */
  folders: z.array(
    z.object({ id: z.string(), name: z.string(), path: z.string(), exists: z.boolean() }),
  ),
  models: z.array(LocalModel),
  totalSize: z.number(),
  /** Shared models whose file isn't there (an unplugged drive): left out of `models`. */
  sharedMissing: z.number().default(0),
  scannedAt: z.number(),
});
export type ModelList = z.infer<typeof ModelList>;

export const ModelDetails = LocalModel.extend({
  path: z.string(),
  sidecars: z.array(z.string()),
  description: z.string().nullable(),
  notes: z.string().nullable(),
  civitai: z
    .object({
      modelId: z.number().nullable(),
      versionId: z.number().nullable(),
      name: z.string().nullable(),
      version: z.string().nullable(),
      creator: z.string().nullable(),
      url: z.string().nullable(),
    })
    .nullable(),
  /** It has a global picture of its own (`<model>_data/thumbs/global.*`), not only Civitai's. */
  picture: z.boolean(),
  header: SafetensorsInfo.nullable(),
  headerError: z.string().nullable(),
  /** Folders inside this kind, for "Move to". */
  folders: z.array(z.string()),
});
export type ModelDetails = z.infer<typeof ModelDetails>;

/** A file name may not contain path separators or characters Windows refuses. */
export const ModelFileStem = z
  .string()
  .trim()
  .min(1)
  .max(180)
  .refine(
    (s) => !/[\\/:*?"<>|]/.test(s) && !/^\.+$/.test(s),
    'Use a name without \\ / : * ? " < > |',
  );

export const RenameModelBody = z.object({ id: z.string().min(1), name: ModelFileStem });
export const MoveModelBody = z.object({
  id: z.string().min(1),
  /** Destination subfolder inside the same kind folder ("" = the kind folder itself). */
  folder: z.string().max(400),
});
export const ModelIdBody = z.object({ id: z.string().min(1) });
/**
 * A folder the pickers list, below a kind folder ("style/anime"), for Show in Explorer. With
 * `root` (a profile models folder's id) only that folder is looked in, and "" is its kind folder.
 */
export const ModelFolderBody = z
  .object({
    kind: z.enum(MODEL_KINDS),
    root: z.string().max(80).optional(),
    folder: z.string().max(400),
  })
  .refine((b) => b.folder || b.root, "Name a folder.");
/** Rename a folder below a kind folder: `name` is its new last part. */
export const RenameModelFolderBody = z.object({
  kind: z.enum(MODEL_KINDS),
  root: z.string().max(80).optional(),
  folder: z.string().min(1).max(400),
  name: ModelFileStem,
});
/** A folder below a kind folder to move to the profile's trash. */
export const RemoveModelFolderBody = RenameModelFolderBody.omit({ name: true });

/**
 * What the model info dialog saves into the model's A1111 .json (activation text, preferred
 * weight, notes, and Blombo's own "instant lora", "trigger position", "strength range" and
 * "generation settings"). Fields left out stay as they are; the file's other keys are kept.
 */
export const SaveModelInfoBody = z.object({
  id: z.string().min(1),
  triggerWords: z.array(z.string().trim().min(1).max(300)).max(200).optional(),
  /** Null clears it (tags then get 1). */
  weight: z.number().min(-10).max(10).nullable().optional(),
  notes: z.string().max(20_000).optional(),
  instant: z.boolean().optional(),
  triggerAt: z.enum(TRIGGER_AT).optional(),
  /** Null goes back to the default range. */
  strengthRange: StrengthRange.nullable().optional(),
  /** Replaces the generation settings; null (or none set) removes them. */
  generation: ModelGeneration.nullable().optional(),
});
export type SaveModelInfoBody = z.infer<typeof SaveModelInfoBody>;

/** A model file's hashes, as Civitai lists them (AutoV2 is the SHA256's first 10 characters). */
export const ModelHashes = z.object({ sha256: z.string(), autov2: z.string() });
export type ModelHashes = z.infer<typeof ModelHashes>;

/** Base-model labels shown on cards ("SDXL 1.0" → "SDXL"). */
export function shortBaseModel(base: string | null): string | null {
  if (!base) return null;
  const b = base.trim();
  const known: Array<[RegExp, string]> = [
    [/illustrious/i, "IL"],
    [/noob/i, "NoobAI"],
    [/pony/i, "Pony"],
    [/sdxl|sd_xl|xl/i, "SDXL"],
    [/sd\s*1\.?5|sd15|v1-5/i, "SD1.5"],
    [/flux/i, "Flux"],
    [/sd\s*3/i, "SD3"],
  ];
  for (const [re, label] of known) if (re.test(b)) return label;
  return b.length > 10 ? b.slice(0, 10) : b;
}
