/**
 * Installs the custom node packs a stage needs (Impact Pack, Impact Subpack, controlnet_aux…)
 * into the active profile's managed slot, so a stage's "Needs custom nodes" offers Install the
 * way a missing model offers the Manager.
 *
 *   download:<folder>   the pack's GitHub source zip at the commit its stage package pins,
 *                       unpacked in <slot>/blombo/tmp/ and moved into ComfyUI/custom_nodes/
 *   stop                ComfyUI, when it's running: Windows locks loaded .pyd files, so pip
 *                       can't replace a package a running ComfyUI has imported
 *   packages:<folder>   the pack's requirements.txt with uv into the slot's Python, with the
 *                       installed torch builds as constraints so a pack can't swap CUDA for CPU
 *   restart / verify    start ComfyUI again and check its object_info has the pack's nodes
 *
 * Packs a stage package lists with a pinned commit can be installed by URL. Others only as
 * `confirmed` packs (ADR-0018): ones the user said yes to for a workflow that needs them, after
 * Blombo showed where they come from; they're pinned to the commit the workflow names, else to
 * the default branch's latest commit at install time. A pack folder that's already there
 * (installed by hand or by ComfyUI-Manager) is kept and only gets its requirements, which is
 * also how a pack whose import failed for a missing package gets fixed. An external ComfyUI
 * is the user's: Blombo says what to install there and changes nothing.
 *
 * Switching a managed slot's PyTorch to another CUDA build (`switchTorch`) runs the same way:
 * stop ComfyUI, `torch` reinstalls torch, torchvision and torchaudio at the versions the slot has
 * from that build's index, checks PyTorch sees the GPU and records it in slot.json, then the
 * pip-only packs built against CUDA (`pipFor`) that are in the slot get that build's wheels.
 *
 * Network and processes go through `InstallOps` (as in the slot installer), ComfyUI through
 * `NodePackComfy`, so tests run the whole flow with fakes.
 */
import fs from "node:fs/promises";
import path from "node:path";
import {
  InstalledPacks,
  idleNodeInstall,
  type NodeInstallState,
  type NodeInstallStep,
  TORCH_BUILD_LABELS,
  type TorchBuild,
  torchBuildOf,
} from "../../../shared/install.ts";
import type { ObjectInfo } from "../../../shared/workflow/graph.ts";
import { pipLines } from "../../../shared/workflow/packs.ts";
import type { NodePack } from "../../../shared/workflow/stages.ts";
import { stripAnsi } from "../../lib/ansi.ts";
import { Emitter } from "../../lib/emitter.ts";
import { exists, movePath, readJsonFile, writeFileAtomic, writeJsonAtomic } from "../../lib/fsx.ts";
import { HttpError } from "../../lib/http.ts";
import {
  defaultOps,
  driverCuda,
  type InstallOps,
  pickTorchBuild,
  type RunOptions,
  torchIndex,
} from "./installer.ts";
import { findLocal, findSlot, type SlotLayout, slotTorchVersion } from "./slots.ts";
import {
  ensureUv,
  extractTopFolder,
  linkModeLine,
  runPip,
  toolsDir,
  type UvLinkMode,
  uvEnv,
  uvLinkMode,
} from "./uv.ts";

const MAX_LOG = 200;
/** First starts import every custom node (and some download helpers): give them time. */
const START_TIMEOUT_MS = 5 * 60_000;
/** Packages the slot installer chose for the GPU; a pack's requirements must not replace them. */
const PINNED = new Set(["torch", "torchvision", "torchaudio"]);

/** What the installer needs from ComfyUI (the supervisor in the app, a fake in tests). */
export interface NodePackComfy {
  /**
   * The active profile's ComfyUI: a managed slot (with `dir`, the user's own folder), an
   * external URL, or none yet.
   */
  target():
    | { mode: "managed"; slot: string; dir?: string }
    | { mode: "external"; url: string }
    | null;
  running(): boolean;
  stop(): Promise<void>;
  /** Start ComfyUI and wait until it answers; false when it didn't come up. */
  startAndWait(timeoutMs: number): Promise<boolean>;
  /** Fresh node definitions (cache dropped first). */
  objectInfo(): Promise<ObjectInfo | null>;
}

export interface NodePackDeps {
  runtimeDir: string;
  comfy: NodePackComfy;
  /** The packs stage packages list (the only ones that can be installed). */
  known(): Promise<NodePack[]>;
  /** Why installing can't start now (jobs running, the slot being installed), or null. */
  blocked(): string | null;
  ops?: InstallOps;
}

type NodePackEvents = {
  state: (state: NodeInstallState) => void;
  /** Packs landed in a slot (ComfyUI may still need a start to load them). */
  installed: (slot: string) => void;
};

interface Planned {
  pack: NodePack;
  folder: string;
  /** Set once the folder is in custom_nodes/. */
  dir: string | null;
  /** A pip-only pack a PyTorch switch found isn't in the slot: nothing to install or check. */
  absent?: boolean;
}

/** A Python package's name as pip compares it ("Llama_CPP.python" → "llama-cpp-python"). */
const pipName = (line: string) =>
  (line.split(/\s*(?:==|@|\s)\s*/)[0] ?? "").toLowerCase().replace(/[-_.]+/g, "-");

/** cu130 wheels start at PyTorch 2.9. */
const cu130Missing = (version: string) => {
  const [major = 0, minor = 0] = version.split(".").map(Number);
  return major * 100 + minor < 209;
};

class Cancelled extends Error {}

/** The folder name ComfyUI-Manager would use: the repository's name. */
export function packFolder(pack: NodePack): string {
  return pack.folder ?? new URL(pack.url).pathname.split("/").filter(Boolean).pop() ?? "pack";
}

/** Manager installs from its registry use lower-case ids ("comfyui-impact-pack"). */
const sameFolder = (a: string, b: string) =>
  a.toLowerCase().replace(/_/g, "-") === b.toLowerCase().replace(/_/g, "-");

/** What to tell someone whose ComfyUI Blombo doesn't manage. */
export function externalHowTo(packs: NodePack[]): string {
  const names = packs.map((p) => p.name).join(", ");
  return `This profile uses a ComfyUI you run yourself, so Blombo doesn't add custom nodes to it. Install ${names} there (ComfyUI-Manager → Custom Nodes Manager, or git clone into custom_nodes), restart that ComfyUI, then check again.`;
}

export class NodePackInstaller extends Emitter<NodePackEvents> {
  private readonly deps: NodePackDeps;
  private readonly ops: InstallOps;
  private current: NodeInstallState = idleNodeInstall();
  private abort: AbortController | null = null;
  /** Decided per install (`uvLinkMode`). */
  private linkMode: UvLinkMode = "copy";
  private lastEmit = 0;
  private emitTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(deps: NodePackDeps) {
    super();
    this.deps = deps;
    this.ops = deps.ops ?? defaultOps();
  }

  state(): NodeInstallState {
    return this.current;
  }

  get running(): boolean {
    return this.current.state === "running";
  }

  /**
   * Start installing these packs (repository URLs); progress comes as events. `confirmed` are
   * the packs the user said yes to for a workflow (any GitHub repository, see the top).
   */
  async start(urls: string[], confirmed: NodePack[] = []): Promise<void> {
    if (this.running) throw new HttpError(409, "Custom nodes are already being installed.", "busy");
    const known = await this.deps.known();
    const packs: Planned[] = [];
    for (const url of new Set(urls)) {
      const pack =
        known.find((p) => p.url === url && p.ref) ?? confirmed.find((p) => p.url === url);
      if (!pack)
        throw new HttpError(
          400,
          "Blombo can only install the custom nodes its stages list. Install other packs inside ComfyUI.",
          "unknown_pack",
        );
      packs.push({ pack, folder: packFolder(pack), dir: null });
    }
    const target = this.deps.comfy.target();
    if (!target) throw new HttpError(409, "Open a profile first.", "no_profile");
    if (target.mode === "external")
      throw new HttpError(409, externalHowTo(packs.map((p) => p.pack)), "external");
    const blocked = this.deps.blocked();
    if (blocked) throw new HttpError(409, blocked, "blocked");
    const lookup = target.dir
      ? await findLocal(this.deps.runtimeDir, target.dir)
      : await findSlot(this.deps.runtimeDir, target.slot);
    if (!lookup.ok) throw new HttpError(409, lookup.reason, "no_slot");
    if (this.running) throw new HttpError(409, "Custom nodes are already being installed.", "busy");

    const wasRunning = this.deps.comfy.running();
    const steps = plannedSteps(packs, wasRunning);
    const abort = new AbortController();
    this.abort = abort;
    this.current = {
      ...idleNodeInstall(),
      state: "running",
      slot: target.slot,
      packs: packs.map((p) => p.pack.url),
      steps,
      startedAt: Date.now(),
    };
    this.emitNow();
    void this.install(
      target.slot,
      lookup.layout.dir,
      lookup.layout.comfyDir,
      lookup.layout.python,
      packs,
      wasRunning,
      abort.signal,
    );
  }

  /**
   * Switch the active profile's managed slot to PyTorch for another CUDA build (see the top).
   * Refused before anything stops when the slot already has it, isn't one of Blombo's own NVIDIA
   * slots, or the driver runs a CUDA older than the build needs.
   */
  async switchTorch(build: TorchBuild): Promise<void> {
    if (this.running) throw new HttpError(409, "Custom nodes are already being installed.", "busy");
    const target = this.deps.comfy.target();
    if (!target) throw new HttpError(409, "Open a profile first.", "no_profile");
    if (target.mode === "external" || target.dir)
      throw new HttpError(
        409,
        "Blombo only switches PyTorch in the ComfyUI installs it made (Install ComfyUI below).",
        "not_managed",
      );
    const blocked = this.deps.blocked();
    if (blocked) throw new HttpError(409, blocked, "blocked");
    const lookup = await findSlot(this.deps.runtimeDir, target.slot);
    if (!lookup.ok) throw new HttpError(409, lookup.reason, "no_slot");
    const { layout } = lookup;
    if (layout.torch === "cpu")
      throw new HttpError(
        409,
        "This slot has PyTorch for the CPU. Install a new slot for NVIDIA GPUs instead.",
        "cpu_slot",
      );
    const label = TORCH_BUILD_LABELS[build];
    if (torchBuildOf(await slotTorchVersion(layout.stateDir)) === build)
      throw new HttpError(409, `This slot already has PyTorch for ${label}.`, "same_build");
    if (build === "cu130") {
      const cuda = await driverCuda(this.ops, {
        cwd: layout.dir,
        env: uvEnv(this.deps.runtimeDir, this.linkMode),
        signal: AbortSignal.timeout(20_000),
      });
      if (pickTorchBuild(cuda).build !== "cu130")
        throw new HttpError(
          409,
          `Your NVIDIA driver runs CUDA ${cuda}, too old for PyTorch's ${label} build. Update the NVIDIA driver (580 or newer), then switch again.`,
          "old_driver",
        );
    }
    if (this.running) throw new HttpError(409, "Custom nodes are already being installed.", "busy");

    const packs: Planned[] = [];
    for (const pack of await this.deps.known())
      if (pack.pip?.length && pack.pipFor && !packs.some((p) => p.pack.url === pack.url))
        packs.push({ pack, folder: packFolder(pack), dir: null });
    const wasRunning = this.deps.comfy.running();
    const abort = new AbortController();
    this.abort = abort;
    this.current = {
      ...idleNodeInstall(),
      state: "running",
      slot: target.slot,
      packs: packs.map((p) => p.pack.url),
      build,
      steps: plannedSteps(packs, wasRunning, build),
      startedAt: Date.now(),
    };
    this.emitNow();
    void this.install(
      target.slot,
      layout.dir,
      layout.comfyDir,
      layout.python,
      packs,
      wasRunning,
      abort.signal,
      build,
    );
  }

  /**
   * Before one of Blombo's own slots starts: installs the packs every slot gets (ComfyUI-GGUF)
   * that aren't in its custom_nodes/ yet, with the usual progress. ComfyUI isn't running, so
   * nothing stops or restarts. A failure is shown and the slot starts anyway; the next start
   * tries again. Returns a line for ComfyUI's log, or null when there was nothing to do.
   */
  async ensureBase(layout: SlotLayout, base: NodePack[]): Promise<string | null> {
    if (this.running) return null;
    const customNodes = path.join(layout.comfyDir, "custom_nodes");
    const packs: Planned[] = [];
    for (const pack of base)
      if (!(await findPackDir(customNodes, packFolder(pack))))
        packs.push({ pack, folder: packFolder(pack), dir: null });
    if (!packs.length) return null;
    const abort = new AbortController();
    this.abort = abort;
    this.current = {
      ...idleNodeInstall(),
      state: "running",
      slot: layout.slot,
      packs: packs.map((p) => p.pack.url),
      steps: plannedSteps(packs, false),
      startedAt: Date.now(),
    };
    this.emitNow();
    await this.install(
      layout.slot,
      layout.dir,
      layout.comfyDir,
      layout.python,
      packs,
      false,
      abort.signal,
    );
    const names = packs.map((p) => p.pack.name).join(", ");
    if (this.current.state !== "done") return `Couldn't install ${names}: ${this.current.error}`;
    // ComfyUI starts right after this, so it loads them now.
    this.current = { ...this.current, note: null };
    this.emitNow();
    return `${names} installed in custom_nodes/.`;
  }

  cancel(): void {
    this.abort?.abort();
  }

  /* ── state ───────────────────────────────────────────────────────────── */

  private emitNow(): void {
    if (this.emitTimer) clearTimeout(this.emitTimer);
    this.emitTimer = null;
    this.lastEmit = Date.now();
    this.emit("state", this.current);
  }

  private emitSoon(): void {
    if (this.emitTimer) return;
    const wait = Math.max(0, 200 - (Date.now() - this.lastEmit));
    this.emitTimer = setTimeout(() => this.emitNow(), wait);
  }

  private step(id: string, patch: Partial<NodeInstallStep>, now = true): void {
    this.current = {
      ...this.current,
      steps: this.current.steps.map((s) => (s.id === id ? { ...s, ...patch } : s)),
    };
    if (now) this.emitNow();
    else this.emitSoon();
  }

  private log(line: string): void {
    const text = stripAnsi(line).trimEnd();
    if (!text.trim()) return;
    this.current = { ...this.current, log: [...this.current.log, text].slice(-MAX_LOG) };
    this.emitSoon();
  }

  /* ── steps ───────────────────────────────────────────────────────────── */

  private async install(
    slot: string,
    slotDir: string,
    comfyDir: string,
    python: string,
    packs: Planned[],
    wasRunning: boolean,
    signal: AbortSignal,
    /** Switch the slot's PyTorch to this CUDA build first (`switchTorch`). */
    torch: TorchBuild | null = null,
  ): Promise<void> {
    const comfy = this.deps.comfy;
    const customNodes = path.join(comfyDir, "custom_nodes");
    // Set inside the step callbacks; an object so TypeScript doesn't narrow them to null.
    const at: { active: string | null; stopped: boolean } = { active: null, stopped: false };
    const run = async (id: string, fn: () => Promise<string | null>) => {
      if (signal.aborted) throw new Cancelled();
      at.active = id;
      this.step(id, { state: "active", progress: null, detail: null });
      const skipped = await fn();
      this.step(id, { state: skipped ? "skipped" : "done", progress: 1, detail: skipped });
      at.active = null;
    };
    // The profile may switch to another slot meanwhile: only touch ComfyUI if it's still ours.
    const stillOurs = () => {
      const t = comfy.target();
      return t?.mode === "managed" && t.slot === slot;
    };
    try {
      this.linkMode = await uvLinkMode(this.deps.runtimeDir, slotDir);
      this.log(linkModeLine(this.linkMode));
      for (const p of packs.filter((p) => !p.pack.pip?.length))
        await run(`download:${p.folder}`, async () => {
          const found = await findPackDir(customNodes, p.folder);
          if (found) {
            p.dir = found;
            return "Already in custom_nodes";
          }
          p.dir = await this.download(p, slotDir, customNodes, signal);
          return null;
        });

      if (wasRunning)
        await run("stop", async () => {
          if (!comfy.running() || !stillOurs()) return "Not running";
          await comfy.stop();
          at.stopped = true;
          return null;
        });

      let uv = "";
      const getUv = async (id: string) =>
        (uv ||= await ensureUv(this.deps.runtimeDir, this.ops, signal, (f) =>
          this.step(id, { progress: f, detail: "Getting uv" }, false),
        ));
      // What the slot's Python has, read by the torch step: a switch skips packs it lacks. An
      // object, like `at`, so TypeScript doesn't narrow it to null.
      const slotHas: { names: Set<string> | null } = { names: null };
      if (torch)
        await run("torch", async () => {
          const lines = (await this.freeze(await getUv("torch"), python, slotDir, signal)) ?? [];
          slotHas.names = new Set(lines.map(pipName));
          await this.switchTorchBuild(uv, python, slotDir, lines, torch, signal);
          return null;
        });

      // Pinned after a switch, so they hold the new build.
      let pinned: { file: string | null; build: TorchBuild | null } | undefined;
      for (const p of packs)
        await run(`packages:${p.folder}`, async () => {
          const pip = Boolean(p.pack.pip?.length);
          if (pip && slotHas.names && !slotHas.names.has(pipName(p.pack.pip?.[0] ?? ""))) {
            p.absent = true;
            return "Not in this ComfyUI";
          }
          // A pip-only pack (SageAttention) installs its pinned lines for the slot's CUDA build;
          // uv checks their hashes.
          const req = pip
            ? path.join(slotDir, "blombo", `${p.folder}.requirements.txt`)
            : path.join(p.dir as string, "requirements.txt");
          if (!pip && !(await exists(req))) return "No requirements.txt";
          await getUv(`packages:${p.folder}`);
          pinned ??= await this.pinTorch(uv, python, slotDir, signal);
          if (pip) await writeFileAtomic(req, `${pipLines(p.pack, pinned.build).join("\n")}\n`);
          const args = ["pip", "install", "--python", python, "-r", req];
          if (pinned.file) args.push("-c", pinned.file);
          await runPip(this.ops, uv, args, this.runOpts(slotDir, signal), (progress, detail) =>
            this.step(`packages:${p.folder}`, { progress, detail: detail.slice(0, 120) }, false),
          );
          return null;
        });
      this.emit("installed", slot);

      let note: string | null = null;
      if (wasRunning) {
        let up = false;
        await run("restart", async () => {
          if (!stillOurs()) return "The profile uses another ComfyUI now";
          up = await comfy.startAndWait(START_TIMEOUT_MS);
          at.stopped = false;
          if (!up)
            throw new Error(
              "ComfyUI didn't start again. Open its log from the status menu to see why.",
            );
          return null;
        });
        await run("verify", async () => {
          if (!up) return "ComfyUI isn't running";
          const info = await comfy.objectInfo();
          if (!info) return "ComfyUI isn't running";
          const failed = packs.filter((p) => !p.absent && p.pack.nodes.some((n) => !info[n]));
          if (failed.length)
            throw new Error(
              `ComfyUI didn't load ${failed.map((p) => p.pack.name).join(", ")}. Open ComfyUI's log from the status menu to see why (often a package that failed to install), then install again.`,
            );
          return null;
        });
      } else {
        note = torch
          ? "ComfyUI uses it the next time it starts."
          : "ComfyUI loads them the next time it starts.";
      }

      this.current = { ...this.current, state: "done", note, finishedAt: Date.now() };
      this.emitNow();
    } catch (error) {
      const cancelled = signal.aborted || error instanceof Cancelled;
      if (at.active) this.step(at.active, { state: cancelled ? "pending" : "error" }, false);
      const message = error instanceof Error ? error.message : String(error);
      this.current = {
        ...this.current,
        state: cancelled ? "cancelled" : "error",
        finishedAt: Date.now(),
        error: cancelled
          ? "Install stopped. Install again to continue; downloaded packs are kept."
          : at.active?.startsWith("download:")
            ? `${message} Check your internet connection and install again.`
            : message,
      };
      this.emitNow();
    } finally {
      this.abort = null;
      // Never leave ComfyUI stopped because of a failed or cancelled install.
      if (at.stopped && stillOurs())
        void comfy.startAndWait(START_TIMEOUT_MS).catch(() => undefined);
    }
  }

  private runOpts(slotDir: string, signal: AbortSignal): RunOptions {
    return {
      cwd: slotDir,
      signal,
      onLine: (l) => this.log(l),
      env: uvEnv(this.deps.runtimeDir, this.linkMode),
    };
  }

  /** The source zip at the pinned commit → custom_nodes/<folder>. Returns the folder. */
  private async download(
    p: Planned,
    slotDir: string,
    customNodes: string,
    signal: AbortSignal,
  ): Promise<string> {
    const id = `download:${p.folder}`;
    const ref = p.pack.ref ?? (await this.ops.latestCommit(p.pack.url, signal));
    const zip = path.join(
      toolsDir(this.deps.runtimeDir),
      "downloads",
      `${p.folder}-${ref.slice(0, 12)}.zip`,
    );
    await this.ops.download(
      `${p.pack.url}/archive/${ref}.zip`,
      zip,
      (f) => this.step(id, { progress: f === null ? null : f * 0.9 }, false),
      signal,
    );
    // Unpack beside the slot, then move in whole: ComfyUI never sees half a pack.
    const tmp = path.join(slotDir, "blombo", "tmp", p.folder);
    await fs.rm(tmp, { recursive: true, force: true });
    await extractTopFolder(zip, tmp);
    await fs.rm(zip, { force: true });
    if (!(await exists(path.join(tmp, "__init__.py"))))
      throw new Error(`The ${p.pack.name} download isn't a ComfyUI custom node (no __init__.py).`);
    const dest = path.join(customNodes, p.folder);
    await movePath(tmp, dest);
    const record = path.join(slotDir, "blombo", "packs.json");
    // A damaged record only loses Blombo's notes, never the packs: start it over.
    const installed: InstalledPacks = await readJsonFile(record, InstalledPacks, {}).catch(
      () => ({}),
    );
    installed[p.folder] = {
      url: p.pack.url,
      ref,
      installedAt: new Date().toISOString(),
    };
    await writeJsonAtomic(record, installed);
    this.log(`${p.pack.name} ${ref.slice(0, 7)} → custom_nodes/${p.folder}`);
    return dest;
  }

  /** `uv pip freeze` of the slot's Python, or null when it can't be read. */
  private async freeze(
    uv: string,
    python: string,
    slotDir: string,
    signal: AbortSignal,
  ): Promise<string[] | null> {
    const lines: string[] = [];
    const code = await this.ops
      .run(uv, ["pip", "freeze", "--python", python], {
        ...this.runOpts(slotDir, signal),
        onLine: (l) => lines.push(l.trim()),
      })
      .catch(() => 1);
    return code === 0 ? lines : null;
  }

  /**
   * A constraints file holding torch, torchvision and torchaudio at the versions in the slot,
   * so uv refuses a pack that would replace them instead of quietly installing a CPU build, and
   * the CUDA build they are. File null when they can't be read (a hand-made slot): the install
   * goes on without it.
   */
  private async pinTorch(
    uv: string,
    python: string,
    slotDir: string,
    signal: AbortSignal,
  ): Promise<{ file: string | null; build: TorchBuild | null }> {
    const lines = (await this.freeze(uv, python, slotDir, signal)) ?? [];
    const pins = lines.filter((l) => PINNED.has(l.split("==")[0]?.toLowerCase() ?? ""));
    const build = torchBuildOf(pins.find((l) => l.startsWith("torch=="))?.split("==")[1]);
    if (!pins.length) return { file: null, build };
    const file = path.join(slotDir, "blombo", "constraints.txt");
    await writeFileAtomic(file, `${pins.join("\n")}\n`);
    return { file, build };
  }

  /**
   * torch, torchvision and torchaudio at the versions in `frozen`, for `build`, from its index;
   * then PyTorch must load and see the GPU. slot.json gets the version that's there either way,
   * so Settings shows the build the slot really has.
   */
  private async switchTorchBuild(
    uv: string,
    python: string,
    slotDir: string,
    frozen: string[],
    build: TorchBuild,
    signal: AbortSignal,
  ): Promise<void> {
    const label = TORCH_BUILD_LABELS[build];
    const pins = frozen
      .map((l) => l.split("=="))
      .filter(([name]) => PINNED.has(name?.toLowerCase() ?? ""))
      .map(([name = "", version = ""]) => ({ name, base: version.split("+")[0] ?? "" }));
    const torch = pins.find((p) => p.name.toLowerCase() === "torch");
    if (!torch) throw new Error("PyTorch isn't in this ComfyUI's Python. Reinstall the slot.");
    if (build === "cu130" && cu130Missing(torch.base))
      throw new Error(
        `PyTorch ${torch.base} has no ${label} build (it starts at 2.9). Install a new slot with ${label} instead.`,
      );
    this.step("torch", { detail: `PyTorch ${torch.base} for ${label}` });
    const args = ["pip", "install", "--python", python];
    for (const p of pins) args.push(`${p.name}==${p.base}+${build}`);
    args.push("--index-url", torchIndex(build));
    try {
      await runPip(this.ops, uv, args, this.runOpts(slotDir, signal), (progress, detail) =>
        this.step("torch", { progress, detail: detail.slice(0, 120) }, false),
      );
    } catch (error) {
      if (signal.aborted) throw error;
      throw new Error(
        `${error instanceof Error ? error.message : String(error)} If it says no version matches, PyTorch ${torch.base} has no ${label} build: install a new slot with ${label} instead.`,
      );
    }

    let out = "";
    const code = await this.ops
      .run(python, ["-c", "import torch; print(torch.__version__, torch.cuda.is_available())"], {
        ...this.runOpts(slotDir, signal),
        onLine: (l) => {
          out = l;
          this.log(l);
        },
      })
      .catch(() => 1);
    const [version, cuda] = out.trim().split(/\s+/);
    if (code === 0 && version) await recordTorch(slotDir, version);
    if (code !== 0) throw new Error("PyTorch didn't load after the switch. Switch again.");
    if (cuda !== "True")
      throw new Error(
        `PyTorch for ${label} can't see the GPU. Update the NVIDIA driver, or switch back to the other build.`,
      );
  }
}

/** The PyTorch version in a managed slot's slot.json, after a switch. */
async function recordTorch(slotDir: string, torch: string): Promise<void> {
  const file = path.join(slotDir, "blombo", "slot.json");
  const meta: unknown = await fs
    .readFile(file, "utf8")
    .then((t) => JSON.parse(t))
    .catch(() => ({}));
  await writeJsonAtomic(file, { ...(meta && typeof meta === "object" ? meta : {}), torch });
}

function plannedSteps(
  packs: Planned[],
  wasRunning: boolean,
  torch: TorchBuild | null = null,
): NodeInstallStep[] {
  return [
    ...packs
      .filter((p) => !p.pack.pip?.length)
      .map((p) => step(`download:${p.folder}`, `Download ${p.pack.name}`)),
    ...(wasRunning ? [step("stop", "Stop ComfyUI")] : []),
    ...(torch ? [step("torch", `Install PyTorch for ${TORCH_BUILD_LABELS[torch]}`)] : []),
    ...packs.map((p) => step(`packages:${p.folder}`, `Install ${p.pack.name}'s packages`)),
    ...(wasRunning
      ? [step("restart", "Start ComfyUI again"), step("verify", "Check the nodes loaded")]
      : []),
  ];
}

function step(id: string, label: string): NodeInstallStep {
  return { id, label, state: "pending", progress: null, detail: null };
}

/** An existing pack folder in custom_nodes/ (any spelling ComfyUI-Manager uses), or null. */
export async function findPackDir(customNodes: string, folder: string): Promise<string | null> {
  let entries: string[] = [];
  try {
    entries = (await fs.readdir(customNodes, { withFileTypes: true }))
      .filter((e) => e.isDirectory())
      .map((e) => e.name);
  } catch {
    return null;
  }
  const name = entries.find((e) => sameFolder(e, folder));
  return name ? path.join(customNodes, name) : null;
}
