import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { zipSync } from "fflate";
import { afterAll, describe, expect, it } from "vitest";
import type { TrainerInstallState } from "../../../shared/training.ts";
import type { InstallOps } from "../comfy/installer.ts";
import type { UvRelease } from "../comfy/uv.ts";
import { TrainerInstaller } from "./installer.ts";
import {
  currentTrainer,
  installFolderName,
  listTrainerInstalls,
  ONETRAINER_PIN,
  trainersRoot,
} from "./onetrainer.ts";

const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "blombo-trainer-"));
afterAll(() => fs.rm(tmp, { recursive: true, force: true }));

const enc = (s: string) => new TextEncoder().encode(s);
const UV_ZIP = zipSync({ "uv.exe": enc("uv"), "uvx.exe": enc("uvx") });
const UV_TEST: UvRelease = {
  version: "0.0.0-test",
  url: "https://example.invalid/uv-x86_64-pc-windows-msvc.zip",
  sha256: createHash("sha256").update(UV_ZIP).digest("hex"),
};
const top = `OneTrainer-${ONETRAINER_PIN.commit}`;
const SOURCE_ZIP = zipSync({
  [`${top}/scripts/train.py`]: enc("print('train')"),
  [`${top}/requirements-cuda.txt`]: enc(
    "--extra-index-url https://download.pytorch.org/whl/cu130\ntorch==2.12.0+cu130\n",
  ),
  [`${top}/requirements-cuda-legacy.txt`]: enc("torch==2.12.0+cu126\n"),
  [`${top}/requirements-global.txt`]: enc(
    "scipy==1.15.3\n-e git+https://github.com/Nerogar/mgds.git@3a6994a#egg=mgds\n",
  ),
  [`${top}/modules/__init__.py`]: enc(""),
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
        o.onLine("Downloading pkg (1MiB)");
        o.onLine("Downloaded pkg");
        return 0;
      }
      calls.push(`python in ${path.basename(o.cwd)}`);
      o.onLine("2.12.0+cu130 True 262144.0");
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
      "verify:done",
    ]);
    expect(calls.filter((c) => c.startsWith("download"))).toEqual([]);
    const reqs = calls.find((c) => c.startsWith("reqs ")) ?? "";
    expect(reqs).toContain("torch==2.12.0+cu130");
    expect(reqs).toContain("mgds @ https://github.com/Nerogar/mgds/archive/3a6994a.zip");
    expect(reqs).not.toContain("git+");
    expect(reqs).not.toContain("index-url");
    expect(reqs).not.toContain("cu126");

    const dir = path.join(trainersRoot(runtime), installFolderName());
    expect(await fs.readFile(path.join(dir, "blombo", "constraints.txt"), "utf8")).toContain(
      "torch==2.12.0+cu130",
    );
    expect(await currentTrainer(runtime)).toBe(dir);
    const [listed] = await listTrainerInstalls(runtime);
    expect(listed?.info).toMatchObject({
      commit: ONETRAINER_PIN.commit,
      torch: "2.12.0+cu130",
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
