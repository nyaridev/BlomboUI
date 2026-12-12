/**
 * Everything Blombo knows about specific ComfyUI node classes and input names lives here, so
 * the rest of the app works from bindings and roles (AGENTS.md: never branch on class types).
 * Most detection is by input *names* (seed, steps, positive, ckpt_name…), which also covers the
 * many custom nodes that copy core naming. Class names appear only where nothing else works.
 */
import type { ModelKind } from "../../../shared/constants.ts";

/** Widget input name → the model folder its choices come from. */
export const MODEL_INPUTS: Record<string, ModelKind> = {
  ckpt_name: "checkpoints",
  unet_name: "diffusion_models",
  vae_name: "vae",
  lora_name: "loras",
  clip_name: "text_encoders",
  clip_name1: "text_encoders",
  clip_name2: "text_encoders",
  clip_name3: "text_encoders",
  text_encoder: "text_encoders",
  control_net_name: "controlnet",
  model_name: "upscale_models",
  embedding_name: "embeddings",
  audio_encoder_name: "audio_encoders",
};

/**
 * Inputs whose folder isn't the one MODEL_INPUTS guesses from the name: the Krea 2 SVDQuant
 * loader's `model_name` is a diffusion model, not an upscaler.
 */
const CLASS_MODEL_INPUTS: Record<string, Record<string, ModelKind>> = {
  Krea2SVDQuantW4A4Loader: { model_name: "diffusion_models" },
};

/** The models folder a node's input picks from, or undefined when it isn't a model input. */
export function modelKindOf(classType: string, input: string): ModelKind | undefined {
  return CLASS_MODEL_INPUTS[classType]?.[input] ?? MODEL_INPUTS[input];
}

/** Krea 2 SVDQuant files load through these instead of UNETLoader and LoRA loaders (svdquant.ts). */
export const UNET_LOADER = "UNETLoader";
export const SVDQ_MODEL_LOADER = "Krea2SVDQuantW4A4Loader";
export const SVDQ_LORA_LOADER = "Krea2SVDQuantLoraLoader";

/** ComfyUI's If/Else Switch: one set to a value is decided before the run (`switches.ts`). */
export const SWITCH_NODE = "ComfySwitchNode";

/**
 * Nodes with an input named like a models folder's (`model_name`) whose choices are their own list
 * of models they download themselves (ComfyUI-QwenVL): a plain choice, not a file picker.
 */
export const OWN_MODEL_LIST_CLASSES = new Set(["AILab_QwenVL_GGUF", "AILab_QwenVL"]);

/**
 * Where a choice's file is once the node has downloaded it, as each pack looks for it. Paths are
 * from the ComfyUI folder.
 * - `anywhere`: the choice is a file name (a clash adds " (repo)"), found anywhere below `dir`.
 * - `catalog`: the choice is a key of `key` in the pack's JSON files; the last part of its `name`
 *   is the file in `dir`.
 * - `named`: the choice plus each of `ext` are files in `dir`.
 */
export type ChoiceFiles =
  | { kind: "anywhere"; dir: string }
  | { kind: "catalog"; dir: string; lists: string[]; key: string }
  | { kind: "named"; dir: string; ext: string[] };

const JOYCAPTION: ChoiceFiles = {
  kind: "catalog",
  dir: "models/LLM/GGUF",
  lists: [
    "custom_nodes/ComfyUI-JoyCaption/jc_data.json",
    "custom_nodes/ComfyUI-JoyCaption/custom_models.json",
  ],
  key: "gguf_models",
};

/** Nodes that download the model a choice names on their first run: input → where it lands. */
export const SELF_DOWNLOADING: Record<string, { input: string; files: ChoiceFiles }> = {
  AILab_QwenVL_GGUF: { input: "model_name", files: { kind: "anywhere", dir: "models/LLM" } },
  JC_GGUF: { input: "model", files: JOYCAPTION },
  JC_GGUF_adv: { input: "model", files: JOYCAPTION },
  "WD14Tagger|pysssss": {
    input: "model",
    files: {
      kind: "named",
      dir: "custom_nodes/ComfyUI-WD14-Tagger/models",
      ext: [".onnx", ".csv"],
    },
  },
  SeedVR2LoadDiTModel: {
    input: "model",
    files: { kind: "named", dir: "models/SEEDVR2", ext: [""] },
  },
};

/**
 * Core loaders and the ComfyUI-GGUF loader that reads the same inputs from .gguf files
 * (`gguf.ts` picks one by the file a run uses).
 */
export const GGUF_LOADERS: Record<string, string> = {
  UNETLoader: "UnetLoaderGGUF",
  CLIPLoader: "CLIPLoaderGGUF",
  DualCLIPLoader: "DualCLIPLoaderGGUF",
  TripleCLIPLoader: "TripleCLIPLoaderGGUF",
  QuadrupleCLIPLoader: "QuadrupleCLIPLoaderGGUF",
};

/** Inputs that hold a seed. */
export const SEED_INPUTS = ["seed", "noise_seed"];

/**
 * Text inputs of prompt encoders, in preference order (CLIPTextEncodeSDXL has text_g/text_l).
 * Last, a joined text's parts (StringConcatenate), second part first: in the Qwen Edit angles
 * presets the first is the LoRA trigger and camera words other nodes make, the second is typed.
 */
export const TEXT_INPUTS = [
  "text",
  "text_g",
  "prompt",
  "positive",
  "string",
  "value",
  "style",
  "string_b",
  "string_a",
];

/** Inputs that pass conditioning through modifier nodes (ControlNet apply, combine, area…). */
export const CONDITIONING_PASS = ["conditioning", "conditioning_to", "conditioning_1", "cond"];

/**
 * Inputs any value passes straight through, followed when a chain has nothing else: a switch's
 * `on_false` branch (usually the plain path: no LoRA, no prompt rewriting; ComfyUI's templates
 * build it that way) and a preview's `source`.
 */
export const PASS_INPUTS = ["on_false", "source"];

/**
 * Inputs a latent passes through on its way back from the sampler to the node that sets its size.
 * `video_latent` is the video half of an audio + video latent (LTX).
 */
export const LATENT_PASS = ["samples", "latent", "latent_image", "video_latent"];

/** A latent split back into video and audio after sampling (LTX): its input is the sampler's. */
export const AV_SPLIT_INPUT = "av_latent";

/** Frame rate inputs of the node that makes a video. */
export const FPS_INPUTS = ["fps", "frame_rate"];

/** Nodes holding several LoRAs in one place; tags are added as lora_<n> entries. */
export const LORA_STACK_CLASSES = new Set(["Power Lora Loader (rgthree)"]);

/** What the compiler inserts when a graph has no LoRA stack of its own. */
export const LORA_LOADER = "LoraLoader";
/** Its sampler_name and scheduler choices are ComfyUI's lists (Settings → Generate hides some). */
export const KSAMPLER = "KSampler";
export const LORA_LOADER_MODEL_ONLY = "LoraLoaderModelOnly";

/** Output nodes recognized without object_info (with it, `output_node: true` decides). */
export const IMAGE_OUTPUT_CLASSES = new Set([
  "SaveImage",
  "PreviewImage",
  "Image Save",
  "SaveImageWebsocket",
]);

/**
 * Video outputs recognized without object_info. With it, an output node that takes a `video`
 * link is one too; VHS_VideoCombine takes images and saves a video.
 */
export const VIDEO_OUTPUT_CLASSES = new Set(["SaveVideo", "SaveWEBM", "VHS_VideoCombine"]);

/** Audio outputs recognized without object_info. With it, an output node that takes an `audio` link. */
export const AUDIO_OUTPUT_CLASSES = new Set([
  "SaveAudio",
  "SaveAudioMP3",
  "SaveAudioOpus",
  "SaveAudioAdvanced",
]);

/**
 * Keys of a node's UI output that hold text worth keeping: WD14 Tagger shows "tags", show-text
 * nodes and most captioners show "text". The batch runner writes them as sidecar .txt files.
 */
export const TEXT_OUTPUT_KEYS = ["text", "tags", "caption", "captions", "string"];

/**
 * How a captioner that hands its failure back as its text says so (ComfyUI-JoyCaption's
 * JC_GGUF_adv returns "Error: …" instead of raising), so the batch fails that file instead of
 * writing the error as its caption.
 */
export const CAPTION_ERROR = /^(Error|Generation error|Error loading model):/;

/**
 * Where a captioner ran past its answer into chat turns it made up. ComfyUI-JoyCaption runs
 * JoyCaption (Llama 3) in the LLaVA 1.5 chat format and stops only at "User:" / "Assistant:", so it
 * goes on with "ASSISTANT: Note: …" or "USER: …" and often writes the caption again. Everything
 * from there is cut.
 */
export const CAPTION_CHAT_TAIL = /\s*(?:\b(?:USER|ASSISTANT):|(?:^|\n)\s*Note:)[\s\S]*$/;

/** Image inputs recognized without object_info. */
export const IMAGE_INPUT_CLASSES = new Set(["LoadImage"]);
/** Video inputs (role video.input): ComfyUI's Load Video, without object_info. */
export const VIDEO_INPUT_CLASSES = new Set(["LoadVideo"]);
/** Audio inputs (role audio.input): ComfyUI's Load Audio, without object_info. */
export const AUDIO_INPUT_CLASSES = new Set(["LoadAudio"]);

/** The small graph that previews a ControlNet map: load the image, preview the result. */
export const LOAD_IMAGE = "LoadImage";
export const PREVIEW_IMAGE = "PreviewImage";

/**
 * Save Video's settings for a part the next part of a long video continues from, with
 * `CARRIED_FRAMES` on the Create Video that feeds it: H.264 at CRF 10, 10-bit, full color (4:4:4).
 * Each part's file holds the whole video so far, saved again every part. At 8 bits ComfyUI rounds
 * every frame down, so each save darkens it by about one level (5 after a 5-part chain, which the
 * new parts then start from) and loses 2 dB; at 10 bits the frames keep their brightness and
 * 44 dB after 5 saves, at the size of the 8-bit file and a fifteenth of ProRes 4444's (which
 * outgrew ComfyUI's 100 MB upload limit by part 5).
 */
export const CARRIED_VIDEO: Record<string, string | number> = {
  format: "mp4",
  "format.codec": "h264",
  "format.codec.encoding": "re-encode",
  "format.codec.encoding.crf": 10,
};
export const CREATE_VIDEO = "CreateVideo";
export const CARRIED_FRAMES = { chroma_subsampling: "444", bit_depth: 10 };

/** Frontend nodes the converter resolves: a reroute passes its link on, a primitive holds a value. */
export const REROUTE = "Reroute";
export const PRIMITIVE_NODE = "PrimitiveNode";

/** Nodes that exist only in the ComfyUI frontend and never reach the API graph. */
export const FRONTEND_ONLY_CLASSES = new Set([
  REROUTE,
  PRIMITIVE_NODE,
  "Note",
  "MarkdownNote",
  "Label (rgthree)",
  "Fast Groups Bypasser (rgthree)",
  "Fast Groups Muter (rgthree)",
  "Bookmark (rgthree)",
]);

/** Widgets that add an extra entry to widgets_values right after themselves in UI graphs. */
export const UPLOAD_WIDGET_FLAGS = [
  "image_upload",
  "video_upload",
  "audio_upload",
  "animated_image_upload",
];

/**
 * Comfortable UI ranges for role bindings. ComfyUI's own limits are far wider (steps up to
 * 10 000), which would make sliders useless; values outside stay valid and still run.
 */
export const ROLE_RANGES: Record<
  string,
  { min: number; max: number; step: number; presets?: number[] }
> = {
  "sampler.steps": { min: 1, max: 150, step: 1, presets: [20, 25, 30, 40] },
  "sampler.cfg": { min: 1, max: 20, step: 0.5, presets: [4, 5, 6, 7] },
  "sampler.denoise": { min: 0, max: 1, step: 0.01, presets: [0.3, 0.5, 0.75, 1] },
  "latent.width": { min: 64, max: 4096, step: 8 },
  "latent.height": { min: 64, max: 4096, step: 8 },
  "latent.batch": { min: 1, max: 16, step: 1, presets: [1, 2, 4] },
  // 8n + 1 frames suit both Wan (4n + 1) and LTX (8n + 1).
  "latent.length": { min: 1, max: 241, step: 8, presets: [33, 49, 81, 97, 121] },
  "video.fps": { min: 1, max: 60, step: 1, presets: [16, 24, 25, 30] },
  "video.offset": { min: 0, max: 1000, step: 1 },
  // 1024 × 1024 px per megapixel, as ComfyUI counts them: 0.4 is about 832 × 480.
  "video.megapixels": { min: 0.1, max: 1.5, step: 0.01, presets: [0.25, 0.4, 0.56, 0.9] },
  "video.start": { min: 0, max: 600, step: 0.1 },
  "video.seconds": { min: 0.5, max: 30, step: 0.5, presets: [3, 5, 10] },
  "clip.skip": { min: -12, max: -1, step: 1, presets: [-1, -2] },
};
