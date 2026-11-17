import { z } from "zod";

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
});
export type NodePack = z.infer<typeof NodePack>;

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
