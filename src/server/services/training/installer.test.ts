import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { zipSync } from "fflate";
import { afterAll, describe, expect, it } from "vitest";
import type { TrainerInstallState } from "../../../shared/training.ts";
import type { InstallOps } from "../comfy/installer.ts";
import type { UvRelease } from "../comfy/uv.ts";
import {
  AITK_PIN,
  currentTrainer,
  installFolderName,
  listTrainerInstalls,
  trainersRoot,
} from "./aitk.ts";
import { TrainerInstaller } from "./installer.ts";

const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "blombo-trainer-"));
afterAll(() => fs.rm(tmp, { recursive: true, force: true }));

const enc = (s: string) => new TextEncoder().encode(s);
const UV_ZIP = zipSync({ "uv.exe": enc("uv"), "uvx.exe": enc("uvx") });
const UV_TEST: UvRelease = {
  version: "0.0.0-test",
  url: "https://example.invalid/uv-x86_64-pc-windows-msvc.zip",
  sha256: createHash("sha256").update(UV_ZIP).digest("hex"),
};
const top = `ai-toolkit-${AITK_PIN.commit}`;
const SOURCE_ZIP = zipSync({
  [`${top}/run.py`]: enc("print('run')"),
  [`${top}/version.py`]: enc(`VERSION = "${AITK_PIN.version}"\n`),
  [`${top}/requirements.txt`]: enc("-r requirements_base.txt\nscipy==1.12.0\n"),
  [`${top}/requirements_base.txt`]: enc(
    "git+https://github.com/huggingface/diffusers.git@c943837899b16cbae2f619b8dd4f7bb6f07dd81a\n",
  ),
  [`${top}/toolkit/__init__.py`]: enc(""),
});

/** Fake network and processes; `smi` is what nvidia-smi prints (null: not installed). */
function fakeOps(opts: { smi?: string | null; caps?: string; failRequirements?: boolean } = {}) {
  const calls: string[] = [];
  const ops: InstallOps = {
    platform: "win32",
    uv: UV_TEST,
    async download(url, dest, onProgress) {
      calls.push(`download ${url.includes("uv-") ? "uv" : "source"}`);
      await fs.mkdir(path.dirname(dest), { recursive: true });
      await fs.writeFile(dest, url.includes("uv-") ? UV_ZIP : SOURCE_ZIP);
      onProgress(1);
    },
    async release() {
      throw new Error("not used");
    },
    async latestCommit() {
      throw new Error("not used");
    },
    async run(command, args, o) {
      const name = path.basename(command);
      if (name === "nvidia-smi") {
        const smi =
          opts.smi === undefined ? "Driver Version: 580.88   CUDA Version: 13.0" : opts.smi;
        if (smi === null) throw new Error("spawn nvidia-smi ENOENT");
        o.onLine(args.length ? (opts.caps ?? "12.0") : smi);
        return 0;
      }
      if (name === "uv.exe") {
        calls.push(`uv ${args[0]} ${args[1] ?? ""}`.trim());
        if (args[0] === "venv") {
          const py = path.join(args[3] ?? "", "Scripts", "python.exe");
          await fs.mkdir(path.dirname(py), { recursive: true });
          await fs.writeFile(py, "");
        }
        if (args.includes("-r")) {
          calls.push(`reqs ${await fs.readFile(args[args.indexOf("-r") + 1] ?? "", "utf8")}`);
          if (opts.failRequirements) return 1;
        }
        if (args.includes("--upgrade")) calls.push("extras");
        o.onLine("Downloading pkg (1MiB)");
        o.onLine("Downloaded pkg");
        return 0;
      }
      calls.push(`python in ${path.basename(o.cwd)}`);
      o.onLine("2.13.0+cu130 True");
      return 0;
    },
  };
  return { ops, calls };
}

function finished(installer: TrainerInstaller): Promise<TrainerInstallState> {
  return new Promise((resolve) => {
    installer.on("state", (s) => {
      if (s.state !== "running") resolve(s);
    });
  });
}

describe("TrainerInstaller", () => {
  it("installs the pinned version, resumes after a failure and refuses a second install", async () => {
    const runtime = path.join(tmp, "a");
    const failing = fakeOps({ failRequirements: true });
    const first = new TrainerInstaller(runtime, failing.ops);
    const failed = finished(first);
    await first.start({ build: "auto" });
    expect((await failed).state).toBe("error");
    expect((await listTrainerInstalls(runtime))[0]).toMatchObject({ info: null, current: true });
    expect(await currentTrainer(runtime)).toBeNull();

    const { ops, calls } = fakeOps();
    const installer = new TrainerInstaller(runtime, ops);
    const done = finished(installer);
    await installer.start({ build: "auto" });
    const state = await done;
    expect(state.state).toBe("done");
    expect(state.build).toBe("cu130");
    // Finished steps were kept: no second download or venv.
    expect(state.steps.map((s) => `${s.id}:${s.state}`)).toEqual([
      "tools:done",
      "python:skipped",
      "source:skipped",
      "torch:done",
      "requirements:done",
      "extras:done",
      "verify:done",
    ]);
    expect(calls.filter((c) => c.startsWith("download"))).toEqual([]);
    const reqs = calls.find((c) => c.startsWith("reqs ")) ?? "";
    expect(reqs).toContain(
      "https://github.com/huggingface/diffusers/archive/c943837899b16cbae2f619b8dd4f7bb6f07dd81a.zip",
    );
    expect(reqs).not.toContain("git+");
    expect(calls).toContain("extras");

    const dir = path.join(trainersRoot(runtime), installFolderName());
    expect(await fs.readFile(path.join(dir, "blombo", "constraints.txt"), "utf8")).toContain(
      "torch==2.13.0+cu130",
    );
    expect(await currentTrainer(runtime)).toBe(dir);
    const [listed] = await listTrainerInstalls(runtime);
    expect(listed?.info).toMatchObject({
      version: AITK_PIN.version,
      torch: "2.13.0+cu130",
      build: "cu130",
    });

    await expect(installer.start({ build: "auto" })).rejects.toThrow(/already installed/);
  });

  it("says what to do when there's no NVIDIA driver, or it's too old for an RTX 50 card", async () => {
    for (const [smi, message] of [
      [null, /needs an NVIDIA GPU/],
      ["CUDA Version: 12.8", /RTX 50 cards need the CUDA 13 build/],
    ] as const) {
      const installer = new TrainerInstaller(path.join(tmp, "b"), fakeOps({ smi }).ops);
      const done = finished(installer);
      await installer.start({ build: "auto" });
      const state = await done;
      expect(state.state).toBe("error");
      expect(state.error).toMatch(message);
      expect(state.error).not.toMatch(/finished steps are kept/);
    }
  });
});
