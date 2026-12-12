import { z } from "zod";
import { TORCH_BUILDS, type TorchBuild } from "../install.ts";

/**
 * A custom node pack a stage graph or a built-in batch workflow needs, with the classes it
 * provides. `ref` pins the commit Blombo installs into a managed slot
 * (services/comfy/nodepacks.ts); `folder` is its name in custom_nodes/ (the repository's name
 * when left out, as ComfyUI-Manager names it). Packs Blombo's own packages pin install by URL;
 * any other only as a pack the user confirmed for a workflow (ADR-0018). A pack with `pip` lines
 * is only Python packages (SageAttention): nothing is downloaded into custom_nodes/.
 */
export const NodePack = z.object({
  name: z.string(),
  url: z
    .string()
    .url()
    .regex(/^https:\/\/github\.com\/[\w.-]+\/[\w.-]+$/, "A GitHub repository URL"),
  nodes: z.array(z.string()),
  ref: z
    .string()
    .regex(/^[0-9a-f]{40}$/, "A full commit hash")
    .optional(),
  folder: z
    .string()
    .regex(/^[A-Za-z0-9][\w.-]{0,99}$/)
    .optional(),
  /** Pinned requirement lines (with `--hash`) installed instead of a repository. */
  pip: z.array(z.string()).optional(),
  /**
   * `pip` for a slot whose PyTorch is that CUDA build (wheels built against CUDA). A pack with
   * these is reinstalled when the slot switches builds.
   */
  pipFor: z.partialRecord(z.enum(TORCH_BUILDS), z.array(z.string())).optional(),
});
export type NodePack = z.infer<typeof NodePack>;

/** The pip lines a pip-only pack installs into a slot with this CUDA build. */
export function pipLines(pack: NodePack, build: TorchBuild | null): string[] {
  return (build && pack.pipFor?.[build]) || pack.pip || [];
}

/**
 * Entries Blombo merges into a JSON file in an installed pack's folder before one of its slots
 * starts (`presets/packs/*.json`, `services/comfy/packconfig.ts`): `merge` is sections → entries;
 * each entry replaces the one with its key, and everything else in the file is kept. ComfyUI-QwenVL
 * gets the abliterated vision models this way, which it then lists and downloads when picked.
 */
export const PackConfig = z.object({
  folder: NodePack.shape.folder.unwrap(),
  file: z.string().regex(/^[\w.-]+\.json$/),
  merge: z.record(z.string(), z.record(z.string(), z.record(z.string(), z.unknown()))),
});
export type PackConfig = z.infer<typeof PackConfig>;

/**
 * ComfyUI-GGUF, which every one of Blombo's own slots gets before it starts, so a .gguf model
 * works on any workflow (the server swaps core loaders for these at run time).
 */
export const GGUF_PACK: NodePack = {
  name: "ComfyUI-GGUF",
  url: "https://github.com/city96/ComfyUI-GGUF",
  ref: "6ea2651e7df66d7585f6ffee804b20e92fb38b8a",
  nodes: [
    "UnetLoaderGGUF",
    "CLIPLoaderGGUF",
    "DualCLIPLoaderGGUF",
    "TripleCLIPLoaderGGUF",
    "QuadrupleCLIPLoaderGGUF",
  ],
};

/**
 * The Krea 2 SVDQuant loaders (ADR-0027): a Krea 2 file with SVDQuant's low-rank branch
 * (`*.svdq_l1` / `*.svdq_l2` tensors) only works through them; the core loader drops the branch
 * and the run makes noise. The server swaps them in at run time, and the workflow check offers
 * this pack when such a file is picked.
 */
export const SVDQUANT_PACK: NodePack = {
  name: "Krea 2 SVDQuant",
  url: "https://github.com/alperktt/Krea-2-SVDQuant-ComfyUI",
  ref: "56adad3ae84085039d0397da2d289f51e39b1c76",
  nodes: ["Krea2SVDQuantW4A4Loader", "Krea2SVDQuantLoraLoader"],
};
