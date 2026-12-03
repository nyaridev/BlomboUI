/**
 * The compiler: a workflow package + values + a seed → the API graph sent to ComfyUI.
 *
 *   prompt.json → values onto bindings → wildcards and {a|b} choices (seeded) →
 *   <lora:…> tags out of the text and into the LoRA stack, instant LoRAs after them (their
 *   trigger words at the start or end of the positive prompt) → enabled stages spliced at role
 *   ports (controlnet → base → hires → adetailer units) → seed → filename prefix
 *
 * It's pure: wildcard files, the LoRA file list, stage packages and ComfyUI's node list are
 * passed in, so it's fully testable. Errors are CompileError with a message the user can act on.
 */
import type { InstantLora, TriggerAt } from "../../../shared/prompt/instant.ts";
import { withTriggers } from "../../../shared/prompt/instant.ts";
import { findLoraTags, stripLoraTags } from "../../../shared/prompt/loras.ts";
import {
  expandPrompt,
  unfilledMessage,
  type WildcardResolver,
  wildcardErrorsMessage,
} from "../../../shared/prompt/wildcards.ts";
import { rng } from "../../../shared/random.ts";
import { type ApiPrompt, isApiLink, type ObjectInfo } from "../../../shared/workflow/graph.ts";
import type { Binding, WorkflowManifest } from "../../../shared/workflow/manifest.ts";
import type { RunSegment, StageSettings, StageStatus } from "../../../shared/workflow/stages.ts";
import { pickLoaders } from "./gguf.ts";
import {
  applyLoras,
  CompileError,
  type ResolvedLora,
  resolveLoraFile,
  resolveLoras,
} from "./loras.ts";
import { CARRIED_FRAMES, CARRIED_VIDEO, CREATE_VIDEO, PREVIEW_IMAGE } from "./nodes.ts";
import { applyStages, baseSegments, type LoadedStage } from "./stages.ts";
import { foldSwitches } from "./switches.ts";

export { CompileError, type ResolvedLora, resolveLoraFile } from "./loras.ts";

export interface CompileInput {
  manifest: Pick<WorkflowManifest, "bindings">;
  prompt: ApiPrompt;
  values: Record<string, unknown>;
  seed: number;
  wildcards: WildcardResolver;
  /** LoRA files ComfyUI knows (LoraLoader's lora_name choices); null when unknown. */
  loraFiles: string[] | null;
  /** Used when the graph's own prefix is ComfyUI's default. */
  filenamePrefix: string;
  /** Preview the image instead of saving it (the save node becomes a preview). */
  preview?: boolean;
  /** Stage settings; enabled stages are spliced in. */
  stages?: StageSettings;
  stagePackages?: LoadedStage[];
  /** Stage image file → its name in ComfyUI's input folder (uploaded before compiling). */
  stageImages?: Record<string, string>;
  /** ComfyUI's node definitions, to check stage nodes and models; null when unknown. */
  objectInfo?: ObjectInfo | null;
  /** LoRAs picked without a prompt tag (shared/prompt/instant.ts). */
  instant?: InstantLora[];
  /** A LoRA file's trigger words and where they go, from its model info. */
  triggersFor?: (file: string) => { words: string[]; at: TriggerAt } | null;
  /**
   * Show what runs: what would stop a run (a stage's missing image or model, a LoRA or wildcard
   * that isn't there) is reported here and the graph is built anyway. Runs leave it out.
   */
  report?: (message: string) => void;
  /** A part another part continues from (Long video): its video is saved near lossless. */
  carried?: boolean;
}

export interface CompileResult {
  prompt: ApiPrompt;
  /** Final texts after wildcards, with LoRA tags removed (stage prompts as "hires.prompt"). */
  texts: Record<string, string>;
  /**
   * The prompts as they ran, to show and keep (by binding id): wildcards resolved, trigger words
   * where they went, and no <lora:…> tags (the graph's loaders say which LoRAs ran).
   */
  shown: Record<string, string>;
  loras: ResolvedLora[];
  /** The run's parts for the progress bar: base passes, then each stage. */
  segments: RunSegment[];
  stages: StageStatus[];
}

function coerce(b: Binding, value: unknown): unknown {
  switch (b.type) {
    case "int":
    case "seed": {
      const n = Math.round(Number(value));
      return Number.isFinite(n) ? n : undefined;
    }
    case "float": {
      const n = Number(value);
      return Number.isFinite(n) ? n : undefined;
    }
    case "bool":
      return value === true || value === "true";
    case "loras":
      return undefined;
    default:
      return value === null || value === undefined ? undefined : String(value);
  }
}

/**
 * A copy of the graph with the values on their bindings and its switches decided (`switches.ts`):
 * what compiles, and what the batch check looks at.
 */
export function withValues(
  graph: ApiPrompt,
  bindings: Binding[],
  values: Record<string, unknown>,
): ApiPrompt {
  const prompt = structuredClone(graph);
  for (const b of bindings) {
    if (!(b.id in values)) continue;
    const v = coerce(b, values[b.id]);
    if (v === undefined) continue;
    const node = prompt[b.node];
    if (!node)
      throw new CompileError(`The workflow lost node ${b.node} ("${b.label}"). Re-import it.`);
    node.inputs[b.input] = v;
  }
  return foldSwitches(prompt);
}

export function compile(input: CompileInput): CompileResult {
  // 1. Values onto bindings; a switch set by one keeps only the side it picks.
  const prompt = withValues(input.prompt, input.manifest.bindings, input.values);
  const set = (b: Binding, v: unknown) => {
    const node = prompt[b.node];
    // A node on a switch's other side is gone on purpose.
    if (!node && input.prompt[b.node]) return;
    if (!node)
      throw new CompileError(`The workflow lost node ${b.node} ("${b.label}"). Re-import it.`);
    node.inputs[b.input] = v;
  };

  // 2. Wildcards and choices, seeded by the image seed so a seed reproduces its prompt.
  const random = rng(input.seed);
  const texts: Record<string, string> = {};
  const shown: Record<string, string> = {};
  const tags: ReturnType<typeof findLoraTags> = [];
  for (const b of input.manifest.bindings) {
    if (b.type !== "prompt") continue;
    const raw = prompt[b.node]?.inputs[b.input];
    if (typeof raw !== "string") continue;
    const expanded = expandPrompt(raw, random, input.wildcards);
    if (expanded.missing.length) {
      const message = `No wildcard file for ${expanded.missing.map((m) => `__${m}__`).join(", ")}. Add ${expanded.missing[0]}.txt to the profile's wildcards folder, or fix the name.`;
      if (!input.report) throw new CompileError(message);
      input.report(message);
    }
    if (expanded.unfilled.length) {
      const message = unfilledMessage(expanded.unfilled);
      if (!input.report) throw new CompileError(message);
      input.report(message);
    }
    if (expanded.errors.length) {
      const message = wildcardErrorsMessage(expanded.errors);
      if (!input.report) throw new CompileError(message);
      input.report(message);
    }
    // 3. LoRA tags leave the text and go into the graph.
    tags.push(...findLoraTags(expanded.text));
    const clean = stripLoraTags(expanded.text);
    texts[b.id] = clean;
    shown[b.id] = clean;
    set(b, clean);
  }

  const loras = resolveLoras(tags, input.loraFiles, input.report);
  addInstant(input, loras, (start, end) => {
    const positive = input.manifest.bindings.find((b) => b.role === "prompt.positive");
    if (!positive || !(positive.id in texts)) return;
    const text = withTriggers(texts[positive.id] ?? "", start, end);
    texts[positive.id] = text;
    shown[positive.id] = text;
    set(positive, text);
  });
  if (loras.length) applyLoras(prompt, loras);

  // 4. Stages, at the ports the graph has now (after its LoRAs).
  const segments = baseSegments(prompt);
  let stages: StageStatus[] = [];
  if (input.stages && input.stagePackages) {
    const result = applyStages(prompt, input.stages, input.stagePackages, {
      bindings: input.manifest.bindings,
      values: input.values,
      seed: input.seed,
      wildcards: input.wildcards,
      random,
      loraFiles: input.loraFiles,
      images: input.stageImages ?? {},
      filenamePrefix: input.filenamePrefix,
      info: input.objectInfo ?? null,
    });
    const problems = result.statuses.flatMap((s) => s.problems);
    if (problems.length && !input.report)
      throw new CompileError(problems.map((p) => p.message).join(" "));
    for (const p of problems) input.report?.(p.message);
    segments.push(...result.segments);
    Object.assign(texts, result.texts);
    stages = result.statuses;
  }

  // 5. Seed (each run has its own; the value in the workflow is only the starting point).
  const seedBinding = input.manifest.bindings.find((b) => b.role === "sampler.seed");
  if (seedBinding) set(seedBinding, input.seed);

  // 6. Filename prefix, unless the user set one in the graph.
  const out = input.manifest.bindings.find((b) => b.role === "output.image");
  const saver = out ? prompt[out.node] : undefined;
  if (out && saver && input.preview && saver.inputs.images !== undefined) {
    prompt[out.node] = {
      ...saver,
      class_type: PREVIEW_IMAGE,
      inputs: { images: saver.inputs.images },
    };
  } else if (out) {
    const current = prompt[out.node]?.inputs[out.input];
    if (current === undefined || current === "" || current === "ComfyUI")
      set(out, input.filenamePrefix);
    const node = prompt[out.node];
    if (input.carried && node && node.inputs.format !== undefined) {
      Object.assign(node.inputs, CARRIED_VIDEO);
      const from = node.inputs.video;
      const made = isApiLink(from) ? prompt[String(from[0])] : undefined;
      if (made?.class_type === CREATE_VIDEO) Object.assign(made.inputs, CARRIED_FRAMES);
    }
  }

  // 7. .gguf model files load through ComfyUI-GGUF's loaders (gguf.ts).
  if (pickLoaders(prompt, input.objectInfo ?? null).length) {
    const message =
      "A .gguf model needs ComfyUI-GGUF, which this ComfyUI doesn't have. Blombo's own ComfyUI gets it when it starts again; in a ComfyUI you run yourself, install ComfyUI-GGUF (github.com/city96/ComfyUI-GGUF).";
    if (!input.report) throw new CompileError(message);
    input.report(message);
  }

  return { prompt, texts, shown, loras, segments, stages };
}

/**
 * Instant LoRAs join the stack after the tags' (a tag of the same file wins); `triggers` gets
 * their trigger words, for the start and the end of the positive prompt.
 */
function addInstant(
  input: CompileInput,
  loras: ResolvedLora[],
  triggers: (start: string[], end: string[]) => void,
): void {
  const start: string[] = [];
  const end: string[] = [];
  for (const l of input.instant ?? []) {
    let file = resolveLoraFile(l.name, input.loraFiles);
    if (!file) {
      const message = `LoRA "${l.name}" isn't in your loras folder. Remove it from the LoRAs above the prompt, or put the file back.`;
      if (!input.report) throw new CompileError(message);
      input.report(message);
      file = l.name;
    }
    if (loras.some((r) => r.file === file)) continue;
    loras.push({ file, strength: l.strength, clipStrength: l.strength });
    const info = input.triggersFor?.(file);
    const words = info?.words.length ? info.words.join(", ") : "";
    if (words) (info?.at === "end" ? end : start).push(words);
  }
  if (start.length || end.length) triggers(start, end);
}
