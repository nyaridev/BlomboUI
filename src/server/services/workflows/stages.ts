/**
 * Splicing stages into a compiled graph (ADR-0004). Pure: the stage packages, settings and
 * ComfyUI's node list come in, the graph is patched in place, and what's missing comes back as
 * problems the UI shows before you generate (and the compiler refuses to run).
 *
 * A stage graph (presets/stages/<id>/prompt.json) is a ComfyUI API graph with three extras:
 *
 *  - `PORT:<PORT>` stub nodes stand for the workflow's link at that port. `inputs.from: "base"`
 *    takes the port as the workflow had it before any stage changed it (ADetailer redraws with
 *    the plain prompt, not the ControlNet one); `inputs.optional: true` drops inputs linked to
 *    it when the workflow has no such port.
 *  - `OUT:<PORT>` nodes republish a port: whatever read the old link now reads `inputs.value`.
 *  - `_meta.blombo` on a node: `when: <flag>` keeps it only when the flag is on; otherwise the
 *    node is left out and links to it follow `else` ("input:<name>" passes that input through,
 *    "node:<id>" uses another node, nothing drops the link). `inputsWhen: { input: flag }`
 *    keeps an input only when its flag is on.
 *
 * Stages run in a fixed order (source → controlnet → the workflow's own sampling → hires →
 * adetailer units), each reading the ports the previous one left. A package's `base` sets inputs
 * of the workflow's main sampler from its fields (the source stage's denoise).
 */

import { findLoraTags, stripLoraTags } from "../../../shared/prompt/loras.ts";
import {
  expandPrompt,
  unfilledMessage,
  type WildcardResolver,
  wildcardErrorsMessage,
} from "../../../shared/prompt/wildcards.ts";
import { partWindow } from "../../../shared/videoparts.ts";
import { frameSteps } from "../../../shared/workflow/frame.ts";
import {
  type ApiLink,
  type ApiNode,
  type ApiPrompt,
  isApiLink,
  nodeInputs,
  type ObjectInfo,
} from "../../../shared/workflow/graph.ts";
import { type Binding, bindingFor } from "../../../shared/workflow/manifest.ts";
import type { StageId, WorkflowMedia } from "../../../shared/workflow/roles.ts";
import {
  type AdetailerUnit,
  type ControlnetUnit,
  hiresSize,
  IMAGE_SOURCE_MODES,
  inheritedValue,
  type NodePack,
  PORTS,
  type Port,
  type RunSegment,
  SOURCE_MODE_LABELS,
  type SourceMode,
  STAGE_LABELS,
  type StageFamily,
  type StageImage,
  type StagePackage,
  type StageProblem,
  type StageSettings,
  type StageStatus,
  sourceOn,
  workflowFamily,
} from "../../../shared/workflow/stages.ts";
import { findPorts, GraphView, mainSamplerInput, type PortLinks } from "./analyze.ts";
import { CompileError, chainLoras, idGenerator, lorasIn } from "./loras.ts";
import { MODEL_INPUTS } from "./nodes.ts";
import { foldSwitches } from "./switches.ts";

export interface LoadedStage {
  pkg: StagePackage;
  graph: ApiPrompt;
}

export interface StageContext {
  bindings: Binding[];
  /** The base workflow's values (binding id → value), for inherited fields and the size. */
  values: Record<string, unknown>;
  seed: number;
  /** Wildcards for stage prompts; null skips expansion (status checks). */
  wildcards: WildcardResolver | null;
  random: () => number;
  /** LoRA files for <lora:…> tags in stage prompts; "skip" leaves tags out (status checks). */
  loraFiles: string[] | null | "skip";
  /** Stage image file → its name in ComfyUI's input folder; null when not uploaded (status). */
  images: Record<string, string> | null;
  filenamePrefix: string;
  /** ComfyUI's node definitions; null when it isn't running (nodes and models go unchecked). */
  info: ObjectInfo | null;
}

export interface StageResult {
  segments: RunSegment[];
  statuses: StageStatus[];
  /** Final stage prompt texts, for the image's metadata ("hires.prompt"). */
  texts: Record<string, string>;
}

interface Instance {
  key: string;
  label: string;
  values: Record<string, unknown>;
  flags: Record<string, boolean>;
  unit?: string;
  /** LoRAs from this instance's own prompt. */
  loras: string;
}

interface BlomboMeta {
  when?: string;
  else?: string;
  inputsWhen?: Record<string, string>;
}

const STUB = /^PORT:(\w+)$/;
const OUT = /^OUT:(\w+)$/;

function blombo(node: ApiNode): BlomboMeta {
  const raw = (node._meta as { blombo?: unknown } | undefined)?.blombo;
  return raw && typeof raw === "object" ? (raw as BlomboMeta) : {};
}

function isPort(s: string): s is Port {
  return (PORTS as readonly string[]).includes(s);
}

/**
 * The package for a stage that fits this workflow: its family first, then any that fits. A first
 * pass package must run the picked `mode`, one with `fits` only takes a VIDEO latent made by
 * one of those classes (`videoClass`), and one with a `swap` only a workflow that uses one of
 * the files it swaps (`files`).
 */
export function pickPackage(
  packages: LoadedStage[],
  stage: StageId,
  family: StageFamily,
  ports: PortLinks,
  match: { mode?: SourceMode; videoClass?: string | null; files?: Set<string> } = {},
): { found: LoadedStage | null; missing: Port[] } {
  const { mode, videoClass, files } = match;
  const swaps = (pkg: StagePackage) => Object.keys(pkg.swap);
  const candidates = packages
    .filter((p) => p.pkg.stage === stage)
    .filter((p) => !mode || p.pkg.modes.length === 0 || p.pkg.modes.includes(mode))
    .filter((p) => p.pkg.fits.length === 0 || p.pkg.fits.includes(videoClass ?? ""))
    .filter((p) => swaps(p.pkg).length === 0 || swaps(p.pkg).some((f) => files?.has(f)))
    .sort((a, b) => Number(b.pkg.family === family) - Number(a.pkg.family === family));
  for (const c of candidates)
    if (c.pkg.requires.every((p) => ports[p])) return { found: c, missing: [] };
  const first = candidates[0];
  return { found: null, missing: first ? first.pkg.requires.filter((p) => !ports[p]) : [] };
}

/* ── splicing one instance ─────────────────────────────────────────────── */

const DROP = Symbol("drop");
type Resolved = ApiLink | typeof DROP;

/**
 * Copy one stage graph into `prompt` with fresh ids, values and flags applied, then republish
 * its OUT ports (consumers of the old link move to the new one). Returns the added node ids and
 * any port the stage needed but the workflow lacks.
 */
export function spliceStage(
  prompt: ApiPrompt,
  stage: LoadedStage,
  inst: Instance,
  ports: PortLinks,
  basePorts: PortLinks,
  nextId: () => string,
): {
  added: string[];
  missing: Port[];
  changed: Port[];
  /** A link to one of the package's nodes, as it is in the graph now (null if it's gone). */
  linkTo: (link: [string, number]) => ApiLink | null;
} {
  const graph = stage.graph;
  const missing = new Set<Port>();
  const removed = new Set<string>();
  for (const [id, node] of Object.entries(graph)) {
    const when = blombo(node).when;
    if (when && !inst.flags[when]) removed.add(id);
  }
  const ids = new Map<string, string>();
  for (const [id, node] of Object.entries(graph)) {
    if (removed.has(id) || STUB.test(node.class_type) || OUT.test(node.class_type)) continue;
    ids.set(id, nextId());
  }

  const resolve = (link: ApiLink, depth = 0): Resolved => {
    if (depth > 16) return DROP;
    const [src, slot] = [String(link[0]), link[1]];
    const node = graph[src];
    if (!node) return DROP;
    const stub = STUB.exec(node.class_type);
    if (stub) {
      const port = stub[1] ?? "";
      if (!isPort(port)) return DROP;
      const fromBase = (node.inputs as { from?: unknown }).from === "base";
      const value = fromBase ? basePorts[port] : ports[port];
      if (value) return value;
      if ((node.inputs as { optional?: unknown }).optional !== true) missing.add(port);
      return DROP;
    }
    if (removed.has(src)) {
      const alt = blombo(node).else;
      if (alt?.startsWith("input:")) {
        const v = node.inputs[alt.slice(6)];
        return isApiLink(v) ? resolve([String(v[0]), v[1]], depth + 1) : DROP;
      }
      if (alt?.startsWith("node:")) return resolve([alt.slice(5), slot], depth + 1);
      return DROP;
    }
    const nid = ids.get(src);
    return nid ? [nid, slot] : DROP;
  };

  const fieldsByNode = new Map<string, StagePackage["fields"]>();
  for (const f of stage.pkg.fields)
    fieldsByNode.set(f.node, [...(fieldsByNode.get(f.node) ?? []), f]);

  const added: string[] = [];
  for (const [id, node] of Object.entries(graph)) {
    const nid = ids.get(id);
    if (!nid) continue;
    const meta = blombo(node);
    const inputs: Record<string, unknown> = {};
    for (const [name, v] of Object.entries(node.inputs)) {
      const gate = meta.inputsWhen?.[name];
      if (gate && !inst.flags[gate]) continue;
      if (isApiLink(v)) {
        const r = resolve([String(v[0]), v[1]]);
        if (r !== DROP) inputs[name] = r;
      } else inputs[name] = structuredClone(v);
    }
    for (const f of fieldsByNode.get(id) ?? []) {
      const value = inst.values[f.field];
      if (value !== undefined) inputs[f.input] = value;
    }
    const title = node._meta?.title ?? node.class_type;
    prompt[nid] = {
      class_type: node.class_type,
      inputs,
      _meta: { title: `${inst.label} · ${title}` },
    };
    added.push(nid);
  }

  // Links into the workflow's own node at a port.
  for (const [port, links] of Object.entries(stage.pkg.into)) {
    const at = ports[port as Port];
    const target = at ? prompt[at[0]] : undefined;
    if (!target) {
      missing.add(port as Port);
      continue;
    }
    for (const [input, link] of Object.entries(links ?? {})) {
      const r = resolve(link);
      if (r !== DROP) target.inputs[input] = r;
    }
  }

  // Republish ports: everything outside this instance that read the old link reads the new one.
  const addedSet = new Set(added);
  const changed = new Set<Port>();
  for (const node of Object.values(graph)) {
    const out = OUT.exec(node.class_type);
    const port = out?.[1] ?? "";
    if (!out || !isPort(port)) continue;
    const v = node.inputs.value;
    if (!isApiLink(v)) continue;
    const next = resolve([String(v[0]), v[1]]);
    const old = ports[port];
    if (next === DROP) continue;
    if (old)
      for (const [id, n] of Object.entries(prompt)) {
        if (addedSet.has(id)) continue;
        for (const [name, iv] of Object.entries(n.inputs))
          if (isApiLink(iv) && String(iv[0]) === old[0] && iv[1] === old[1]) n.inputs[name] = next;
      }
    // Another port on the same link moves with it (a Wan graph's START is its VIDEO).
    for (const p of PORTS) {
      const at = ports[p];
      if (p === port || !old || !at || at[0] !== old[0] || at[1] !== old[1]) continue;
      ports[p] = next;
      changed.add(p);
    }
    ports[port] = next;
    changed.add(port);
  }
  const linkTo = (link: [string, number]) => {
    const r = resolve(link);
    return r === DROP ? null : r;
  };
  return { added, missing: [...missing], changed: [...changed], linkTo };
}

/* ── settings → instances ──────────────────────────────────────────────── */

function stageText(raw: string, ctx: StageContext, where: string): { text: string; loras: string } {
  let text = raw;
  if (ctx.wildcards) {
    const expanded = expandPrompt(text, ctx.random, ctx.wildcards);
    if (expanded.missing.length)
      throw new CompileError(
        `No wildcard file for ${expanded.missing.map((m) => `__${m}__`).join(", ")} in the ${where} prompt. Add ${expanded.missing[0]}.txt to the profile's wildcards folder, or fix the name.`,
      );
    if (expanded.unfilled.length)
      throw new CompileError(unfilledMessage(expanded.unfilled, ` in the ${where} prompt`));
    if (expanded.errors.length)
      throw new CompileError(wildcardErrorsMessage(expanded.errors, ` in the ${where} prompt`));
    text = expanded.text;
  }
  const tags = findLoraTags(text);
  return { text: stripLoraTags(text), loras: tags.length ? text : "" };
}

type Inheriting = Parameters<typeof inheritedValue>[1];

function sampling(
  s: Inheriting,
  ctx: StageContext,
  defaults: Record<string, unknown>,
  where: string,
): { values: Record<string, unknown>; flags: Record<string, boolean>; loras: string } {
  const v = (f: Parameters<typeof inheritedValue>[0]) =>
    inheritedValue(f, s, ctx.bindings, ctx.values, defaults);
  const values: Record<string, unknown> = {
    seed: ctx.seed,
    steps: v("steps"),
    cfg: v("cfg"),
    sampler: v("sampler"),
    scheduler: v("scheduler"),
  };
  const flags = {
    prompt: s.unlinked.includes("prompt"),
    negative: s.unlinked.includes("negative"),
  };
  let loras = "";
  if (flags.prompt) {
    const t = stageText(s.prompt, ctx, where);
    values.prompt = t.text;
    loras = t.loras;
  }
  if (flags.negative) values.negative = stageText(s.negative, ctx, where).text;
  return { values, flags, loras };
}

function baseSize(ctx: StageContext): { width: number; height: number } | null {
  const w = bindingFor(ctx.bindings, "latent.width");
  const h = bindingFor(ctx.bindings, "latent.height");
  const width = Number(w ? ctx.values[w.id] : Number.NaN);
  const height = Number(h ? ctx.values[h.id] : Number.NaN);
  return Number.isFinite(width) && Number.isFinite(height) ? { width, height } : null;
}

function instancesFor(
  stage: StageId,
  settings: StageSettings,
  ctx: StageContext,
  pkg: StagePackage,
  problems: StageProblem[],
): Instance[] {
  const label = STAGE_LABELS[stage];
  // Status checks run before anything is uploaded; a run needs the uploaded name.
  const uploaded = (img: StageImage | null) =>
    img ? (ctx.images ? ctx.images[img.file] : img.file) : undefined;
  const video = (["first", "firstLast", "extend"] as const).some((m) => settings.source.mode === m);
  if (stage === "source" && video) {
    const s = settings.source;
    const both = s.mode === "firstLast";
    const extend = s.mode === "extend";
    const name = SOURCE_MODE_LABELS[s.mode];
    if (extend && !s.video)
      problems.push({
        code: "no_image",
        message: `${name} has no video. Add one, or set the first pass back to Text to video.`,
      });
    if (!extend && !s.image)
      problems.push({
        code: "no_image",
        message: `${name} has no first frame. Add one, or set the first pass back to Text to video.`,
      });
    if (both && !s.last)
      problems.push({
        code: "no_image",
        message: "First and last frame has no last frame. Add one, or pick First frame.",
      });
    const image = extend ? undefined : uploaded(s.image);
    const last = both ? uploaded(s.last) : undefined;
    const clip = extend ? uploaded(s.video) : undefined;
    if (
      (!extend && s.image && image === undefined) ||
      (both && s.last && last === undefined) ||
      (extend && s.video && clip === undefined)
    )
      problems.push({
        code: "no_image",
        message: `${name}: a file couldn't be sent to ComfyUI. Add it again.`,
      });
    // Continue a video: the package's overlap (frames of the old video the new part starts
    // from, then drops), in frames and in seconds of sound at the workflow's frame rate.
    const overlap = Number(pkg.defaults.overlap ?? 5);
    const fpsBinding = bindingFor(ctx.bindings, "video.fps");
    const fps = Number(fpsBinding ? ctx.values[fpsBinding.id] : 24) || 24;
    // The video so far's own frame rate when its file says (a swap's follows its input video).
    const madeFps = s.video?.fps ?? fps;
    const overlapSeconds = Math.round((overlap / madeFps) * 10000) / 10000;
    const size = baseSize(ctx);
    const count = (role: string, fallback: number) => {
      const b = bindingFor(ctx.bindings, role);
      return Math.max(1, Math.round(Number(b ? ctx.values[b.id] : fallback)) || fallback);
    };
    // A workflow that reads its input video in a window (the swaps): the next part's window
    // starts where the video so far ends, less the overlap (its file's frames and frame rate).
    const seconds = (role: string) => {
      const b = bindingFor(ctx.bindings, role);
      return Math.max(0, Number(b ? ctx.values[b.id] : 0) || 0);
    };
    // A chain of parts says its whole window and part length (Generate's Length × Parts);
    // otherwise the window is the values' and a part the model's longest.
    const made = s.video?.frames ?? Math.round((s.video?.duration ?? 0) * madeFps);
    const window = s.window
      ? partWindow(s.window, madeFps, Math.round(s.window.part * madeFps), made)
      : partWindow(
          { start: seconds("video.start"), seconds: seconds("video.seconds") },
          madeFps,
          count("video.frames", 81),
          made,
        );
    return [
      {
        key: "source",
        label: name,
        // A package's own defaults first (Wan's first and last frame names its model there).
        values: {
          ...pkg.defaults,
          image,
          last,
          video: clip,
          width: size?.width,
          height: size?.height,
          length: count("latent.length", 49),
          batch: count("latent.batch", 1),
          overlap,
          overlapFrom: -overlap,
          // The new part's frame that matches the old last frame (its colors are matched there).
          overlapLast: overlap - 1,
          overlapSeconds: overlapSeconds,
          overlapSecondsFrom: -overlapSeconds,
          windowStart: window.start,
          windowLength: window.seconds,
        },
        flags: { last: both, resize: size !== null },
        loras: "",
      },
    ];
  }
  if (stage === "source") {
    // Checked as if on, like every stage: Text to image is checked as Image to image.
    const s = settings.source;
    const mode = s.mode === "txt2img" ? "img2img" : s.mode;
    const inpaint = mode === "inpaint";
    const name = SOURCE_MODE_LABELS[mode];
    if (!s.image)
      problems.push({
        code: "no_image",
        message: `${name} has no image. Add one, or set the first pass back to Text to image.`,
      });
    if (inpaint && !s.mask)
      problems.push({
        code: "no_image",
        message: "Inpaint has no mask. Paint over what should change.",
      });
    const image = uploaded(s.image);
    const mask = inpaint ? uploaded(s.mask) : undefined;
    if ((s.image && image === undefined) || (inpaint && s.mask && mask === undefined))
      problems.push({
        code: "no_image",
        message: `${name}: its image couldn't be sent to ComfyUI. Add it again.`,
      });
    const size = baseSize(ctx);
    const b = bindingFor(ctx.bindings, "latent.batch");
    const batch = Math.max(1, Math.round(Number(b ? ctx.values[b.id] : 1)) || 1);
    // Crop, scale and place the picture as framed (shared/workflow/frame.ts); without a size the
    // picture goes in as it is.
    const steps = size && s.image ? frameSteps(s.image, size, s.frame) : null;
    const resize = steps !== null;
    const cut = steps?.cut ?? false;
    const pad = steps ? !steps.covered : false;
    return [
      {
        key: "source",
        label: name,
        values: {
          image,
          mask,
          cropX: steps?.crop.x,
          cropY: steps?.crop.y,
          cropWidth: steps?.crop.width,
          cropHeight: steps?.crop.height,
          width: steps?.size.width,
          height: steps?.size.height,
          canvasWidth: size?.width,
          canvasHeight: size?.height,
          atX: steps?.at.x,
          atY: steps?.at.y,
          denoise: s.denoise,
          grow: s.grow,
          blur: s.blur,
          sigma: Math.max(0.1, s.blur / 2),
          batch,
        },
        flags: {
          inpaint,
          resize,
          cut,
          pad,
          maskResize: inpaint && resize,
          maskCut: inpaint && cut,
          maskPad: inpaint && pad,
          grow: inpaint && s.grow > 0,
          blur: inpaint && s.blur > 0,
          batch: batch > 1,
        },
        loras: "",
      },
    ];
  }
  if (stage === "hires") {
    const h = settings.hires;
    const size = hiresSize(h, baseSize(ctx));
    if (!size)
      problems.push({
        code: "no_size",
        message:
          "Hires fix can't scale this workflow: it has no width and height. Use Target size instead.",
      });
    const s = sampling(h, ctx, pkg.defaults, "Hires fix");
    return [
      {
        key: "hires",
        label,
        values: {
          ...s.values,
          width: size?.width,
          height: size?.height,
          upscaler: h.upscaler,
          denoise: h.denoise,
          prefix: `${ctx.filenamePrefix}-first`,
        },
        flags: { ...s.flags, upscaler: h.upscaler !== "", saveFirst: h.saveFirst },
        loras: s.loras,
      },
    ];
  }
  if (stage === "adetailer") {
    return settings.adetailer.units
      .filter((u) => u.enabled)
      .map((u: AdetailerUnit) => {
        const s = sampling(u, ctx, pkg.defaults, `ADetailer ${u.name}`);
        return {
          key: `adetailer-${u.id}`,
          label: `${label} · ${u.name}`,
          unit: u.id,
          values: {
            ...s.values,
            detector: u.detector,
            sam: u.sam,
            denoise: u.denoise,
            confidence: u.confidence,
            dilation: u.dilation,
            cropFactor: u.cropFactor,
            feather: u.feather,
            guideSize: u.guideSize,
            maxSize: Math.max(1024, u.guideSize),
          },
          flags: { ...s.flags, sam: u.sam !== "", segm: u.detector.startsWith("segm/") },
          loras: s.loras,
        };
      });
  }
  if (stage === "smooth") {
    const sm = settings.smooth;
    const fps = bindingFor(ctx.bindings, "video.fps");
    const rate = fps ? Number(ctx.values[fps.id]) : Number.NaN;
    // Without a frame rate setting, the package multiplies the linked one (the FPS port; a
    // swap's input video). A workflow with neither is told it has no frame rate.
    const linked = !Number.isFinite(rate);
    return [
      {
        key: "smooth",
        label,
        values: {
          ...pkg.defaults,
          model: sm.model,
          multiplier: sm.multiplier,
          ...(linked ? {} : { fps: rate * sm.multiplier }),
        },
        flags: { linkedFps: linked },
        loras: "",
      },
    ];
  }
  if (stage === "controlnet") {
    return settings.controlnet.units
      .filter((u) => u.enabled)
      .map((u: ControlnetUnit) => {
        if (!u.image)
          problems.push({
            code: "no_image",
            unit: u.id,
            message: `ControlNet ${u.name} has no image. Add one, or turn the unit off.`,
          });
        const image = uploaded(u.image);
        if (u.image && image === undefined)
          problems.push({
            code: "no_image",
            unit: u.id,
            message: `ControlNet ${u.name}: its image couldn't be sent to ComfyUI. Add it again.`,
          });
        return {
          key: `controlnet-${u.id}`,
          label: `${label} · ${u.name}`,
          unit: u.id,
          values: {
            image,
            preprocessor: u.preprocessor,
            resolution: u.resolution,
            model: u.model,
            strength: u.strength,
            start: u.start,
            end: Math.max(u.start, u.end),
          },
          flags: { preprocess: u.preprocessor !== "" && u.preprocessor !== "none" },
          loras: "",
        };
      });
  }
  return [];
}

/* ── checks ────────────────────────────────────────────────────────────── */

/** "Detector" → "detector", but "ControlNet model" and "SAM model" keep their capitals. */
function lowerFirst(label: string): string {
  const first = label.split(" ")[0] ?? "";
  return /^[A-Z][a-z]*$/.test(first) ? label.charAt(0).toLowerCase() + label.slice(1) : label;
}

function joinNames(names: string[]): string {
  if (names.length <= 1) return names.join("");
  return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

/**
 * How a missing pack is installed when Blombo can't do it. The stage check swaps it for
 * INSTALL_HERE when the profile's slot is managed and every pack is pinned (services/stages.ts).
 */
export const INSTALL_IN_COMFY =
  "Install the missing custom nodes in ComfyUI (Manager → Custom Nodes Manager), then restart ComfyUI.";
export const INSTALL_HERE = "Install adds them to this ComfyUI and restarts it.";

function nodeProblems(
  prompt: ApiPrompt,
  added: string[],
  pkg: StagePackage,
  info: ObjectInfo,
  label: string,
): StageProblem | null {
  const missing = [...new Set(added.map((id) => prompt[id]?.class_type ?? ""))].filter(
    (cls) => cls && !info[cls],
  );
  if (!missing.length) return null;
  const packs: NodePack[] = [];
  const core: string[] = [];
  for (const cls of missing) {
    const pack = pkg.packs.find((p) => p.nodes.includes(cls));
    if (pack) {
      const seen = packs.find((p) => p.name === pack.name);
      if (seen) seen.nodes = [...new Set([...seen.nodes, cls])];
      else packs.push({ ...pack, nodes: [cls] });
    } else core.push(cls);
  }
  // Packs in the order the package lists them.
  packs.sort(
    (a, b) =>
      pkg.packs.findIndex((p) => p.name === a.name) - pkg.packs.findIndex((p) => p.name === b.name),
  );
  const parts = packs.map((p) => `${joinNames(p.nodes)} (${p.name})`);
  if (core.length) parts.push(`${joinNames(core)} (built into newer ComfyUI)`);
  const how = packs.length ? INSTALL_IN_COMFY : "Update ComfyUI, then restart it.";
  return {
    code: "missing_nodes",
    message: `${label} needs ${joinNames(parts)}. ${how}`,
    packs,
  };
}

/** Every text value in the graph's inputs (the model files its loaders name, among others). */
export function graphFiles(prompt: ApiPrompt): Set<string> {
  const out = new Set<string>();
  for (const node of Object.values(prompt))
    for (const v of Object.values(node.inputs)) if (typeof v === "string") out.add(v);
  return out;
}

/** A package's `swap`: the loaders switch files; a file ComfyUI doesn't list is a problem. */
function swapFiles(
  prompt: ApiPrompt,
  swap: Record<string, string>,
  info: ObjectInfo | null,
  label: string,
): StageProblem[] {
  const out: StageProblem[] = [];
  for (const node of Object.values(prompt))
    for (const [input, value] of Object.entries(node.inputs)) {
      const to = typeof value === "string" ? swap[value] : undefined;
      if (!to) continue;
      node.inputs[input] = to;
      const options = inputOptions(info, node.class_type, input);
      const kind = MODEL_INPUTS[input];
      if (options && !options.includes(to))
        out.push({
          code: "missing_model",
          ...(kind ? { modelKind: kind } : {}),
          message: `${label} needs ${to} in your ${kind ?? "models"} folder. Download it, or set the first pass back to Text to video.`,
        });
    }
  return out;
}

function inputOptions(info: ObjectInfo | null, cls: string, input: string): string[] | null {
  if (!info) return null;
  return nodeInputs(info[cls]).find((i) => i.name === input)?.options ?? null;
}

const KIND_FOLDER: Record<string, string> = {
  ultralytics: "ultralytics/bbox or ultralytics/segm",
  sams: "sams",
  controlnet: "controlnet",
  upscale_models: "upscale_models",
};

function modelProblems(
  stage: LoadedStage,
  inst: Instance,
  keptFields: Set<string>,
  info: ObjectInfo,
): StageProblem[] {
  const out: StageProblem[] = [];
  for (const f of stage.pkg.fields) {
    if (!f.modelKind || !keptFields.has(f.field)) continue;
    const value = String(inst.values[f.field] ?? "");
    const cls = stage.graph[f.node]?.class_type ?? "";
    const options = inputOptions(info, cls, f.input);
    if (!options) continue;
    const name = lowerFirst(f.label ?? f.field);
    const folder = KIND_FOLDER[f.modelKind] ?? f.modelKind;
    if (!value)
      out.push({
        code: "pick_model",
        modelKind: f.modelKind,
        ...(inst.unit ? { unit: inst.unit } : {}),
        message: options.length
          ? `${inst.label}: pick a ${name}.`
          : `${inst.label} needs a ${name}, and your ${folder} folder has none. Get one from Models → Manager.`,
      });
    else if (!options.includes(value))
      out.push({
        code: "missing_model",
        modelKind: f.modelKind,
        ...(inst.unit ? { unit: inst.unit } : {}),
        message: `${inst.label}: "${value}" isn't in your ${folder} folder. Pick another ${name} or get it from Models → Manager.`,
      });
  }
  return out;
}

/** Fields whose node made it into the graph (a turned-off SAM isn't checked). */
function keptFields(stage: LoadedStage, inst: Instance): Set<string> {
  const out = new Set<string>();
  for (const f of stage.pkg.fields) {
    const node = stage.graph[f.node];
    const when = node ? blombo(node).when : undefined;
    if (node && (!when || inst.flags[when])) out.add(f.field);
  }
  return out;
}

function choicesFor(stage: LoadedStage | null, info: ObjectInfo | null): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  if (!stage || !info) return out;
  for (const f of stage.pkg.fields) {
    const cls = stage.graph[f.node]?.class_type ?? "";
    const options = inputOptions(info, cls, f.input);
    if (options && f.field !== "image") out[f.field] = options;
  }
  return out;
}

/* ── all stages ────────────────────────────────────────────────────────── */

const RUN_ORDER: StageId[] = ["source", "controlnet", "hires", "adetailer", "smooth"];

function isOn(settings: StageSettings, stage: StageId): boolean {
  if (stage === "source") return sourceOn(settings.source);
  return stage === "upscale" ? false : settings[stage].enabled;
}

/**
 * Splice the enabled stages (or, with `only`, that one stage whatever its switch says) into
 * `prompt`. Statuses are returned for the stages it looked at; the caller decides whether a
 * problem stops the run.
 */
export function applyStages(
  prompt: ApiPrompt,
  settings: StageSettings,
  packages: LoadedStage[],
  ctx: StageContext,
  only?: StageId,
): StageResult {
  const family = workflowFamily(ctx.bindings);
  const basePorts = findPorts(prompt);
  const ports: PortLinks = { ...basePorts };
  const nextId = idGenerator(prompt);
  const segments: RunSegment[] = [];
  const statuses: StageStatus[] = [];
  const texts: Record<string, string> = {};

  const videoClass = ports.VIDEO ? (prompt[ports.VIDEO[0]]?.class_type ?? null) : null;
  const files = graphFiles(prompt);
  // Text to image is checked as if on: as Image to image, or a video graph as First frame.
  const run: StageSettings =
    settings.source.mode === "txt2img"
      ? { ...settings, source: { ...settings.source, mode: videoClass ? "first" : "img2img" } }
      : settings;

  for (const stage of RUN_ORDER) {
    if (only ? only !== stage : !isOn(settings, stage)) continue;
    const problems: StageProblem[] = [];
    const { found, missing } = pickPackage(packages, stage, family, ports, {
      ...(stage === "source" ? { mode: run.source.mode } : {}),
      videoClass,
      files,
    });
    const status: StageStatus = {
      stage,
      package: found?.pkg.id ?? null,
      family,
      problems,
      choices: choicesFor(found, ctx.info),
    };
    statuses.push(status);
    if (!found) {
      problems.push({
        code: "missing_port",
        message: missing.length
          ? `${STAGE_LABELS[stage]} can't attach to this workflow: it has no ${joinNames(missing.map(portName))}.`
          : `There's no ${STAGE_LABELS[stage]} stage package. Reinstall BlomboUI's presets folder.`,
      });
      continue;
    }
    const instances = instancesFor(stage, run, ctx, found.pkg, problems);
    const addedAll: string[] = [];
    for (const inst of instances) {
      let instPorts = ports;
      if (inst.loras && ctx.loraFiles !== "skip") {
        const loras = lorasIn(inst.loras, ctx.loraFiles);
        if (loras.length && ports.MODEL) {
          const chained = chainLoras(
            prompt,
            ports.MODEL,
            ports.CLIP ?? null,
            loras,
            nextId,
            `${inst.label} · LoRA`,
          );
          instPorts = {
            ...ports,
            MODEL: chained.model,
            ...(chained.clip ? { CLIP: chained.clip } : {}),
          };
        }
      }
      const {
        added,
        missing: lacking,
        changed,
        linkTo,
      } = spliceStage(prompt, found, inst, instPorts, basePorts, nextId);
      // Republished ports flow on to the next instance and stage.
      for (const p of changed) if (instPorts[p]) ports[p] = instPorts[p];
      addedAll.push(...added);
      for (const [input, field] of Object.entries(found.pkg.base)) {
        const ref = mainSamplerInput(prompt, input as "denoise");
        const node = ref ? prompt[ref.node] : undefined;
        if (ref && node) node.inputs[ref.input] = inst.values[field];
        else
          problems.push({
            code: "missing_port",
            message: `${inst.label} sets the sampler's ${input}, and this workflow's sampler has none.`,
          });
      }
      // Role bindings the package sets: to a value (Smooth motion's frame rate) or a link to one
      // of its nodes (SCAIL's start frame).
      for (const [role, source] of Object.entries(found.pkg.roles)) {
        const b = bindingFor(ctx.bindings, role);
        const node = b ? prompt[b.node] : undefined;
        if (!b || !node) continue;
        const value = typeof source === "string" ? inst.values[source] : linkTo(source);
        if (value !== null && value !== undefined) node.inputs[b.input] = value;
      }
      if (lacking.length)
        problems.push({
          code: "missing_port",
          ...(inst.unit ? { unit: inst.unit } : {}),
          message: `${inst.label} needs the workflow's ${joinNames(lacking.map(portName))}, and this workflow has none.`,
        });
      if (ctx.info) problems.push(...modelProblems(found, inst, keptFields(found, inst), ctx.info));
      problems.push(...swapFiles(prompt, found.pkg.swap, ctx.info, inst.label));
      const g = new GraphView(prompt, null);
      const samplers = added.filter((id) => g.isSampler(id));
      if (samplers.length) segments.push({ id: inst.key, label: inst.label, nodes: samplers });
      if (typeof inst.values.prompt === "string") texts[`${inst.key}.prompt`] = inst.values.prompt;
    }
    if (ctx.info) {
      // The source stage is named by its mode ("Continue a video"), the others by their stage.
      const name = stage === "source" ? SOURCE_MODE_LABELS[run.source.mode] : STAGE_LABELS[stage];
      const nodes = nodeProblems(prompt, addedAll, found.pkg, ctx.info, name);
      if (nodes) problems.unshift(nodes);
    }
  }
  return { segments, statuses, texts };
}

const PORT_NAMES: Record<Port, string> = {
  MODEL: "model",
  CLIP: "text encoder (CLIP)",
  VAE: "VAE",
  POSITIVE: "prompt",
  NEGATIVE: "negative prompt",
  START: "sampler latent input",
  VIDEO: "video latent",
  LATENT: "latent",
  IMAGE: "decoded image",
  SOUND: "video sound",
  AUDIO_VAE: "audio VAE",
  FPS: "frame rate",
};

function portName(p: Port): string {
  return PORT_NAMES[p];
}

/** The workflow's own sampling passes, before stages ("Sampling", or "Pass 1", "Pass 2"…). */
export function baseSegments(prompt: ApiPrompt): RunSegment[] {
  const g = new GraphView(prompt, null);
  const samplers = g.ids().filter((id) => g.isSampler(id));
  if (samplers.length <= 1) return [{ id: "base", label: "Sampling", nodes: samplers }];
  return samplers.map((id, i) => ({ id: `base-${i + 1}`, label: `Pass ${i + 1}`, nodes: [id] }));
}

/**
 * What a workflow's first pass can start from, in menu order: an image workflow has Text to
 * image, Image to image and Inpaint; a video one Text to video plus the modes a package fits.
 */
export function sourceModes(
  prompt: ApiPrompt,
  packages: LoadedStage[],
  bindings: Binding[],
  media: WorkflowMedia,
  values: Record<string, unknown> = {},
): SourceMode[] {
  if (media === "image") return [...IMAGE_SOURCE_MODES];
  if (media === "audio") return ["txt2img"];
  // Decide its switches as a run would (the H3 swap's Fast / Quality picks a sampler after
  // sampling), so the ports are the ones the run's graph has.
  const graph = structuredClone(prompt);
  for (const b of bindings) {
    const node = graph[b.node];
    const value = values[b.id];
    if (b.input === "switch" && typeof value === "boolean" && node) node.inputs.switch = value;
  }
  foldSwitches(graph);
  const ports = findPorts(graph);
  const videoClass = ports.VIDEO ? (graph[ports.VIDEO[0]]?.class_type ?? null) : null;
  const family = workflowFamily(bindings);
  // The files the workflow runs with: its graph's, and the model values picked since.
  const files = graphFiles(graph);
  for (const v of Object.values(values)) if (typeof v === "string") files.add(v);
  const fits = (mode: SourceMode) =>
    pickPackage(packages, "source", family, ports, { mode, videoClass, files }).found !== null;
  return ["txt2img", ...(["first", "firstLast", "extend"] as const).filter(fits)];
}
