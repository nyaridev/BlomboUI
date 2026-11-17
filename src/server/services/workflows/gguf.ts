/**
 * GGUF model files on any workflow. ComfyUI's core loaders (UNETLoader, CLIPLoader…) don't read
 * .gguf files; ComfyUI-GGUF's loaders do, with the same file inputs (`GGUF_LOADERS`). So:
 *
 *   withGgufChoices   each loader's file list also offers its partner's files, so pickers, the
 *                     workflow check and stages accept a .gguf on a core loader (and a
 *                     .safetensors on a GGUF one);
 *   pickLoaders       when a run is compiled, each loader becomes the one its files need:
 *                     the GGUF loader when any of them is a .gguf, the core one otherwise.
 *
 * Pure: object_info and the graph in, new ones out.
 */
import type { ApiPrompt, NodeDef, ObjectInfo } from "../../../shared/workflow/graph.ts";
import { nodeInputs } from "../../../shared/workflow/graph.ts";
import { GGUF_LOADERS, MODEL_INPUTS } from "./nodes.ts";

const PAIRS = Object.entries(GGUF_LOADERS);
const PARTNER = new Map(
  PAIRS.flatMap(([core, gguf]) => [[core, gguf] as const, [gguf, core] as const]),
);
const GGUF_CLASSES = new Set(Object.values(GGUF_LOADERS));
const isGguf = (file: unknown) => typeof file === "string" && /\.gguf$/i.test(file);

/** A combo input's choices, in either of object_info's two shapes. */
function choicesOf(spec: unknown): string[] | null {
  if (!Array.isArray(spec)) return null;
  if (Array.isArray(spec[0])) return spec[0].filter((o): o is string => typeof o === "string");
  const opts = (spec[1] as { options?: unknown } | undefined)?.options;
  return spec[0] === "COMBO" && Array.isArray(opts)
    ? opts.filter((o): o is string => typeof o === "string")
    : null;
}

function withChoices(spec: unknown, choices: string[]): unknown {
  const s = spec as unknown[];
  if (Array.isArray(s[0])) return [choices, ...s.slice(1)];
  return [s[0], { ...(s[1] as object), options: choices }, ...s.slice(2)];
}

/** Adds each partner loader's files to a loader's file inputs (only when both are installed). */
export function withGgufChoices(info: ObjectInfo): ObjectInfo {
  const out: ObjectInfo = { ...info };
  for (const [core, gguf] of PAIRS) {
    const a = info[core];
    const b = info[gguf];
    if (!a || !b) continue;
    out[core] = merged(a, b);
    out[gguf] = merged(b, a);
  }
  return out;
}

function merged(def: NodeDef, partner: NodeDef): NodeDef {
  const input = { ...def.input };
  for (const group of ["required", "optional"] as const) {
    const specs = def.input[group];
    if (!specs) continue;
    const next = { ...specs };
    for (const [name, spec] of Object.entries(specs)) {
      if (!(name in MODEL_INPUTS)) continue;
      const own = choicesOf(spec);
      const theirs = choicesOf(partner.input.required?.[name] ?? partner.input.optional?.[name]);
      if (!own || !theirs) continue;
      next[name] = withChoices(spec, [...new Set([...own, ...theirs])]) as typeof spec;
    }
    input[group] = next;
  }
  return { ...def, input };
}

/**
 * Each core or GGUF loader becomes the one its files need. Inputs the other class doesn't
 * take are dropped (weight_dtype, device) and required ones it lacks get their default.
 * Returns the GGUF loaders a run needs that ComfyUI doesn't have (`info` given), so the caller
 * can say ComfyUI-GGUF is missing.
 */
export function pickLoaders(prompt: ApiPrompt, info: ObjectInfo | null): string[] {
  const missing = new Set<string>();
  for (const node of Object.values(prompt)) {
    const partner = PARTNER.get(node.class_type);
    if (!partner) continue;
    const files = Object.entries(node.inputs)
      .filter(([name]) => name in MODEL_INPUTS)
      .map(([, v]) => v);
    const wantGguf = files.some(isGguf);
    if (wantGguf === GGUF_CLASSES.has(node.class_type)) continue;
    if (info && !info[partner]) {
      if (wantGguf) missing.add(partner);
      continue;
    }
    node.class_type = partner;
    const specs = nodeInputs(info?.[partner]);
    if (!specs.length) {
      // No definitions to go by: drop what only the core loaders take.
      if (wantGguf) for (const name of ["weight_dtype", "device"]) delete node.inputs[name];
      else if (partner === "UNETLoader") node.inputs.weight_dtype ??= "default";
      continue;
    }
    const known = new Set(specs.map((s) => s.name));
    for (const name of Object.keys(node.inputs)) if (!known.has(name)) delete node.inputs[name];
    for (const s of specs)
      if (s.required && node.inputs[s.name] === undefined)
        node.inputs[s.name] = s.default ?? s.options?.[0];
  }
  return [...missing];
}
