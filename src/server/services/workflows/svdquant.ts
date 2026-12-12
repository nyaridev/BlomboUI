/**
 * Krea 2 SVDQuant files (ADR-0027). Their 4-bit layers carry a low-rank branch as extra tensors
 * (`<layer>.svdq_l1` / `.svdq_l2`) that ComfyUI's UNETLoader drops, which makes noise; the
 * Krea 2 SVDQuant pack's loader attaches it. Its LoRA loader is the only one that patches those
 * 4-bit layers (a core one skips them). So when a run's diffusion model is such a file:
 *
 *   UNETLoader                       → Krea2SVDQuantW4A4Loader (model_name)
 *   LoraLoader(ModelOnly) after it   → Krea2SVDQuantLoraLoader (strength = strength_model);
 *                                      a LoraLoader's CLIP output goes back to its CLIP input,
 *                                      since Krea 2 LoRAs patch only the diffusion model
 *
 * Which files are SVDQuant comes from their headers (`isSvdquantHeader`, read by ModelService);
 * the rest is pure: the graph in, changed in place.
 */
import { type ApiPrompt, isApiLink } from "../../../shared/workflow/graph.ts";
import {
  LORA_LOADER,
  LORA_LOADER_MODEL_ONLY,
  LORA_STACK_CLASSES,
  SVDQ_LORA_LOADER,
  SVDQ_MODEL_LOADER,
  UNET_LOADER,
} from "./nodes.ts";

/** A safetensors header (its JSON) with SVDQuant's low-rank tensors. */
export const isSvdquantHeader = (json: string) => /\.svdq_l1"\s*:/.test(json);

const norm = (name: string) => name.replace(/\\/g, "/").toLowerCase();

/** The diffusion model files a graph's core loaders load. */
export function unetFiles(prompt: ApiPrompt): string[] {
  return Object.values(prompt)
    .filter((n) => n.class_type === UNET_LOADER)
    .map((n) => n.inputs.unet_name)
    .filter((v): v is string => typeof v === "string" && v !== "");
}

export const SVDQ_MISSING =
  "This diffusion model is a Krea 2 SVDQuant file, which needs the Krea 2 SVDQuant custom nodes. Install them from the workflow check above the prompt; in a ComfyUI you run yourself, install github.com/alperktt/Krea-2-SVDQuant-ComfyUI.";
export const SVDQ_STACK =
  "A Krea 2 SVDQuant model can't take LoRAs from a LoRA stack node: they would do nothing. Use a workflow without a LoRA stack, like the Krea 2 Turbo preset, for LoRAs on this model.";

/** A stack node's LoRAs that are on (its lora_<n> entries). */
function stackHasLoras(inputs: Record<string, unknown>): boolean {
  return Object.entries(inputs).some(([k, v]) => {
    if (!/^lora_\d+$/i.test(k) || !v || typeof v !== "object" || isApiLink(v)) return false;
    const e = v as { on?: unknown; lora?: unknown };
    return e.on !== false && typeof e.lora === "string" && e.lora !== "None";
  });
}

/**
 * Swaps the loaders for `files` (SVDQuant diffusion models, by ComfyUI name). Returns what stops
 * the run, or null. With `info` (object_info), a ComfyUI without the pack leaves the graph alone
 * and gets SVDQ_MISSING; without it, the graph is swapped regardless (the workflow check then
 * finds the pack missing).
 */
export function swapSvdquant(
  prompt: ApiPrompt,
  files: ReadonlySet<string>,
  info: Record<string, unknown> | null,
): string | null {
  const wanted = new Set([...files].map(norm));
  const loaders = Object.entries(prompt).filter(
    ([, n]) =>
      n.class_type === UNET_LOADER &&
      typeof n.inputs.unet_name === "string" &&
      wanted.has(norm(n.inputs.unet_name)),
  );
  if (!loaders.length) return null;
  if (info && (!info[SVDQ_MODEL_LOADER] || !info[SVDQ_LORA_LOADER])) return SVDQ_MISSING;
  const swapped = new Set(loaders.map(([id]) => id));

  // Does a node's model come (through any model-passing nodes) from a swapped loader?
  const fromSvdquant = (id: string, seen = new Set<string>()): boolean => {
    if (swapped.has(id)) return true;
    if (seen.has(id)) return false;
    seen.add(id);
    const model = prompt[id]?.inputs.model;
    return isApiLink(model) && fromSvdquant(String(model[0]), seen);
  };
  const loras = Object.entries(prompt).filter(
    ([, n]) =>
      (n.class_type === LORA_LOADER ||
        n.class_type === LORA_LOADER_MODEL_ONLY ||
        LORA_STACK_CLASSES.has(n.class_type)) &&
      isApiLink(n.inputs.model) &&
      fromSvdquant(String(n.inputs.model[0])),
  );
  if (loras.some(([, n]) => LORA_STACK_CLASSES.has(n.class_type) && stackHasLoras(n.inputs)))
    return SVDQ_STACK;

  for (const [, node] of loaders) {
    node.class_type = SVDQ_MODEL_LOADER;
    node.inputs = { model_name: node.inputs.unet_name };
  }
  for (const [id, node] of loras) {
    if (LORA_STACK_CLASSES.has(node.class_type)) continue;
    const { model, clip, lora_name, strength_model } = node.inputs;
    if (isApiLink(clip))
      for (const other of Object.values(prompt))
        for (const [name, v] of Object.entries(other.inputs))
          if (isApiLink(v) && String(v[0]) === id && v[1] === 1) other.inputs[name] = clip;
    node.class_type = SVDQ_LORA_LOADER;
    node.inputs = { model, lora_name, strength: strength_model };
  }
  return null;
}
