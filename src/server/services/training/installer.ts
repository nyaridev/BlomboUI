/**
 * Installs the pinned ai-toolkit (ADR-0023) into runtime/trainers/ai-toolkit/<folder>/, with
 * progress on the live bus, the way ComfyInstaller installs a slot (ADR-0010):
 *
 *   tools         uv, shared with the slot installer (runtime/tools/uv/)
 *   python        a private Python 3.12 venv in the install folder
 *   source        the pinned commit's GitHub zip, unpacked into <folder>/ai-toolkit/
 *   torch         ai-toolkit's torch trio for the CUDA build the NVIDIA driver runs
 *   requirements  its requirements (git pins turned into zips) under torch constraints
 *   extras        Windows only: Triton, TorchCodec and the build helpers spec.py adds
 *   verify        import torch and ai-toolkit's `toolkit`; write blombo/install.json
 *
 * Not ai-toolkit's own `manager install`: that also installs git, Node.js and its web UI.
 * Every step skips finished work, and <folder>/blombo/installing marks it unfinished until
 * verify passes. Network and processes go through `InstallOps`, so tests use fakes.
 */
import fs from "node:fs/promises";
import path from "node:path";
import {
  type CudaBuild,
  idleTrainerInstall,
  type TrainerInstallBody,
  type TrainerInstallState,
  type TrainerInstallStep,
  type TrainerInstallStepId,
} from "../../../shared/training.ts";
import { stripAnsi } from "../../lib/ansi.ts";
import { Emitter } from "../../lib/emitter.ts";
import { exists, writeFileAtomic, writeJsonAtomic } from "../../lib/fsx.ts";
import { HttpError } from "../../lib/http.ts";
import { defaultOps, type InstallOps, type RunOptions } from "../comfy/installer.ts";
import {
  ensureUv,
  extractTopFolder,
  linkModeLine,
  runPip,
  toolsDir,
  type UvLinkMode,
  uvEnv,
  uvLinkMode,
} from "../comfy/uv.ts";
import {
  AITK_PIN,
  flattenRequirements,
  installFolderName,
  PYTORCH_INDEX,
  parseDriverCuda,
  pickCudaBuild,
  sourceDir,
  sourceZipUrl,
  torchConstraints,
  torchFindLinks,
  trainersRoot,
  trainingCacheEnv,
  trainingTempDir,
  venvPython,
} from "./aitk.ts";

const MAX_LOG = 200;

type Events = { state: (state: TrainerInstallState) => void; installed: (folder: string) => void };

class Cancelled extends Error {}

export class TrainerInstaller extends Emitter<Events> {
  private readonly runtimeDir: string;
  private readonly ops: InstallOps;
  private current: TrainerInstallState = idleTrainerInstall();
  private abort: AbortController | null = null;
  private linkMode: UvLinkMode = "copy";
  private lastEmit = 0;
  private emitTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(runtimeDir: string, ops: InstallOps = defaultOps()) {
    super();
    this.runtimeDir = runtimeDir;
    this.ops = ops;
  }

  state(): TrainerInstallState {
    return this.current;
  }

  get running(): boolean {
    return this.current.state === "running";
  }

  /** Start installing the pinned version; progress comes as events. */
  async start(body: Required<TrainerInstallBody>): Promise<void> {
    if (this.running) throw new HttpError(409, "ai-toolkit is already being installed.", "busy");
    const folder = installFolderName();
    const dir = path.join(trainersRoot(this.runtimeDir), folder);
    const unfinished = await exists(path.join(dir, "blombo", "installing"));
    if (!unfinished && (await exists(path.join(dir, "blombo", "install.json"))))
      throw new HttpError(409, `ai-toolkit ${AITK_PIN.version} is already installed.`, "exists");
    const abort = new AbortController();
    this.abort = abort;
    this.current = { ...idleTrainerInstall(), state: "running", folder, startedAt: Date.now() };
    this.emitNow();
    void this.install(dir, body.build, abort.signal);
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

  /** Progress ticks are throttled; step changes go out at once. */
  private emitSoon(): void {
    if (this.emitTimer) return;
    const wait = Math.max(0, 200 - (Date.now() - this.lastEmit));
    this.emitTimer = setTimeout(() => this.emitNow(), wait);
  }

  private step(id: TrainerInstallStepId, patch: Partial<TrainerInstallStep>, now = true): void {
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
    dir: string,
    wanted: Required<TrainerInstallBody>["build"],
    signal: AbortSignal,
  ) {
    const marker = path.join(dir, "blombo", "installing");
    const src = sourceDir(dir);
    const python = venvPython(dir, this.ops.platform);
    let active: TrainerInstallStepId | null = null;
    const run = async (id: TrainerInstallStepId, fn: () => Promise<string | null>) => {
      if (signal.aborted) throw new Cancelled();
      active = id;
      this.step(id, { state: "active", progress: null, detail: null });
      const skipped = await fn();
      this.step(id, { state: skipped ? "skipped" : "done", progress: 1, detail: skipped });
    };
    try {
      const build = wanted === "auto" ? await this.detectBuild(dir, signal) : wanted;
      this.current = { ...this.current, build };
      this.emitNow();
      await writeFileAtomic(marker, new Date().toISOString());
      await fs.mkdir(trainingTempDir(this.runtimeDir), { recursive: true });
      this.linkMode = await uvLinkMode(this.runtimeDir, dir);
      this.log(linkModeLine(this.linkMode));

      let uv = "";
      await run("tools", async () => {
        uv = await ensureUv(this.runtimeDir, this.ops, signal, (f) =>
          this.step("tools", { progress: f }, false),
        );
        return null;
      });

      await run("python", async () => {
        if (await exists(python)) return "Already set up";
        const venv = path.join(dir, ".venv");
        const code = await this.ops.run(
          uv,
          ["venv", "--python", AITK_PIN.python, venv],
          this.runOpts(dir, signal),
        );
        if (code !== 0) throw new Error(`Setting up Python failed (exit code ${code}).`);
        return null;
      });

      await run("source", async () => {
        if (await exists(path.join(src, "run.py"))) return "Already downloaded";
        this.step("source", {
          detail: `ai-toolkit ${AITK_PIN.version} (${AITK_PIN.commit.slice(0, 7)})`,
        });
        const zip = path.join(
          toolsDir(this.runtimeDir),
          "downloads",
          `ai-toolkit-${AITK_PIN.commit}.zip`,
        );
        await this.ops.download(
          sourceZipUrl(),
          zip,
          (f) => this.step("source", { progress: f === null ? null : f * 0.8 }, false),
          signal,
        );
        await extractTopFolder(zip, src);
        await fs.rm(zip, { force: true });
        if (!(await exists(path.join(src, "run.py"))))
          throw new Error("The ai-toolkit download didn't contain run.py.");
        const version = await fs.readFile(path.join(src, "version.py"), "utf8").catch(() => "");
        if (!version.includes(`"${AITK_PIN.version}"`))
          this.log(`Note: version.py doesn't say ${AITK_PIN.version}; the pin may need a look.`);
        return null;
      });

      const opts = () => this.runOpts(dir, signal);
      await run("torch", async () => {
        const pins = Object.entries(AITK_PIN.torch).map(([k, v]) => `${k}==${v}`);
        await this.pip(
          uv,
          [
            "pip",
            "install",
            "--python",
            python,
            ...pins,
            "--index-url",
            `${PYTORCH_INDEX}${build}`,
          ],
          opts(),
          "torch",
        );
        return null;
      });

      const constraints = path.join(dir, "blombo", "constraints.txt");
      await writeFileAtomic(constraints, `${torchConstraints(build).join("\n")}\n`);
      const pinned = ["-c", constraints, ...torchFindLinks(build)];

      await run("requirements", async () => {
        const reqs = path.join(dir, "blombo", "requirements.txt");
        const text = await flattenRequirements(path.join(src, "requirements.txt"), (f) =>
          fs.readFile(f, "utf8"),
        );
        await writeFileAtomic(reqs, text);
        await this.pip(
          uv,
          ["pip", "install", "--python", python, "-r", reqs, ...pinned],
          opts(),
          "requirements",
        );
        return null;
      });

      await run("extras", async () => {
        if (this.ops.platform !== "win32") return "Only needed on Windows";
        await this.pip(
          uv,
          ["pip", "install", "--python", python, "--upgrade", ...AITK_PIN.windowsExtras, ...pinned],
          opts(),
          "extras",
        );
        return null;
      });

      await run("verify", async () => {
        let out = "";
        const code = await this.ops.run(
          python,
          [
            "-c",
            "import sys, torch; sys.path.insert(0, '.'); import toolkit; print(torch.__version__, torch.cuda.is_available())",
          ],
          {
            ...this.runOpts(src, signal),
            onLine: (l) => {
              out = l;
              this.log(l);
            },
          },
        );
        if (code !== 0) throw new Error("ai-toolkit didn't load in the new Python. See the log.");
        const [torch, cuda] = out.trim().split(/\s+/);
        if (cuda !== "True")
          this.log("Note: PyTorch can't see an NVIDIA GPU, so training won't start until it can.");
        await writeJsonAtomic(path.join(dir, "blombo", "install.json"), {
          version: AITK_PIN.version,
          commit: AITK_PIN.commit,
          torch: torch ?? null,
          build,
          installedAt: new Date().toISOString(),
        });
        await fs.rm(marker, { force: true });
        return null;
      });

      this.current = { ...this.current, state: "done", finishedAt: Date.now() };
      this.emitNow();
      this.emit("installed", path.basename(dir));
    } catch (error) {
      const cancelled = signal.aborted || error instanceof Cancelled;
      if (active) this.step(active, { state: cancelled ? "pending" : "error" }, false);
      this.current = {
        ...this.current,
        state: cancelled ? "cancelled" : "error",
        finishedAt: Date.now(),
        error: cancelled
          ? "Install stopped. Install again to continue where it left off."
          : `${error instanceof Error ? error.message : String(error)}${error instanceof HttpError ? "" : " Install again to retry; finished steps are kept."}`,
      };
      this.emitNow();
    } finally {
      this.abort = null;
    }
  }

  /** The CUDA build the NVIDIA driver can run (manager/spec.py's rule), from nvidia-smi. */
  private async detectBuild(dir: string, signal: AbortSignal): Promise<CudaBuild> {
    const lines: string[] = [];
    const smi = async (args: string[]) => {
      lines.length = 0;
      const code = await this.ops
        .run("nvidia-smi", args, {
          ...this.runOpts(this.runtimeDir, signal),
          onLine: (l) => lines.push(l),
        })
        .catch(() => -1);
      return code === 0 ? lines.join("\n") : null;
    };
    const header = await smi([]);
    if (header === null)
      throw new HttpError(
        400,
        "Training needs an NVIDIA GPU, and nvidia-smi didn't answer. Install or update the NVIDIA driver, then install again.",
      );
    const caps = ((await smi(["--query-gpu=compute_cap", "--format=csv,noheader"])) ?? "")
      .split(/\r?\n/)
      .map(Number)
      .filter((n) => Number.isFinite(n) && n > 0);
    const cuda = parseDriverCuda(header);
    const pick = pickCudaBuild(cuda, caps);
    if ("error" in pick) throw new HttpError(400, pick.error);
    this.log(
      `NVIDIA driver: CUDA ${cuda ?? "unknown"} · installing the ${pick.build} build into ${path.basename(dir)}.`,
    );
    if (pick.note) this.log(pick.note);
    return pick.build;
  }

  private runOpts(cwd: string, signal: AbortSignal): RunOptions {
    return {
      cwd,
      signal,
      onLine: (l) => this.log(l),
      env: { ...uvEnv(this.runtimeDir, this.linkMode), ...trainingCacheEnv(this.runtimeDir) },
    };
  }

  private pip(
    uv: string,
    args: string[],
    opts: RunOptions,
    id: TrainerInstallStepId,
  ): Promise<void> {
    return runPip(this.ops, uv, args, opts, (progress, detail) =>
      this.step(id, { progress, detail: detail.slice(0, 120) }, false),
    );
  }
}
