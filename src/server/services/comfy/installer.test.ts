import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { zipSync } from "fflate";
import { afterAll, describe, expect, it } from "vitest";
import { type InstallState, releaseTag, slotForRelease } from "../../../shared/install.ts";
import { stripAnsi } from "../../lib/ansi.ts";
import { ComfyInstaller, extractTopFolder, type InstallOps, pickTorchBuild } from "./installer.ts";
import { findSlot } from "./slots.ts";
import {
  ensureUv,
  slotCacheEnv,
  slotTempDir,
  UV_WINDOWS,
  type UvRelease,
  uvCacheDir,
  uvEnv,
  uvLinkMode,
} from "./uv.ts";

const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "blombo-install-"));
afterAll(() => fs.rm(tmp, { recursive: true, force: true }));

const enc = (s: string) => new TextEncoder().encode(s);

/** The fake uv download and the release pinned to it. */
const UV_ZIP = zipSync({ "uv.exe": enc("uv"), "uvx.exe": enc("uvx"), "README.md": enc("x") });
const UV_TEST: UvRelease = {
  version: "0.0.0-test",
  url: "https://example.invalid/uv-x86_64-pc-windows-msvc.zip",
  sha256: createHash("sha256").update(UV_ZIP).digest("hex"),
};

/**
 * Fake network and processes: downloads write fixture zips, `uv venv` makes a python.exe.
 * `smi` is nvidia-smi's header (null: it doesn't answer); `args` keeps every command line.
 */
function fakeOps(
  opts: { failTorch?: boolean; hang?: boolean; uv?: UvRelease; smi?: string | null } = {},
) {
  const calls: string[] = [];
  const lines: string[][] = [];
  const ops: InstallOps = {
    platform: "win32",
    uv: opts.uv ?? UV_TEST,
    async download(url, dest, onProgress) {
      calls.push(`download ${url.includes("uv-") ? "uv" : "comfy"}`);
      await fs.mkdir(path.dirname(dest), { recursive: true });
      const zip = url.includes("uv-")
        ? UV_ZIP
        : zipSync({
            "ComfyUI-0.9.9/main.py": enc("print('hi')"),
            "ComfyUI-0.9.9/requirements.txt": enc("numpy"),
            "ComfyUI-0.9.9/comfy/__init__.py": enc(""),
          });
      onProgress(0.5);
      await fs.writeFile(dest, zip);
      onProgress(1);
    },
    async release(version) {
      calls.push(`release ${version}`);
      return { tag: "v0.9.9", zip: "https://example.invalid/comfy.zip" };
    },
    async latestCommit() {
      throw new Error("not used");
    },
    async run(command, args, o) {
      const name = path.basename(command);
      const what =
        name === "uv.exe" ? args.slice(0, 2).join(" ") : name === "nvidia-smi" ? name : "python";
      calls.push(`run ${what}`);
      lines.push(args);
      if (what === "nvidia-smi") {
        if (opts.smi === null) return 1;
        o.onLine(
          opts.smi ?? "| NVIDIA-SMI 617.42   KMD Version: 617.42   CUDA UMD Version: 13.4 |",
        );
        return 0;
      }
      if (args[0] === "venv") {
        const py = path.join(args[3] ?? "", "Scripts", "python.exe");
        await fs.mkdir(path.dirname(py), { recursive: true });
        await fs.writeFile(py, "");
      }
      if (args.includes("torch")) {
        o.onLine("Downloading torch (2.3GiB)");
        if (opts.hang)
          await new Promise<void>((_, reject) =>
            o.signal.addEventListener("abort", () => reject(new Error("stopped"))),
          );
        o.onLine("Downloaded torch");
        if (opts.failTorch) return 1;
      }
      if (what === "python") o.onLine("2.8.0+cu128 True");
      return 0;
    },
  };
  return { ops, calls, args: lines };
}

function waitFor(
  installer: ComfyInstaller,
  states: InstallState["state"][],
): Promise<InstallState> {
  return new Promise((resolve) => {
    const off = installer.on("state", (s) => {
      if (states.includes(s.state)) {
        off();
        resolve(s);
      }
    });
  });
}

describe("ComfyUI installer", () => {
  it("installs a slot the supervisor can start", async () => {
    const runtime = path.join(tmp, "a");
    const { ops, calls, args } = fakeOps();
    const installer = new ComfyInstaller(runtime, ops);
    const installed: string[] = [];
    installer.on("installed", (slot) => installed.push(slot));
    const done = waitFor(installer, ["done", "error"]);
    await installer.start({ slot: "latest", torch: "cuda", build: "auto", version: "latest" });
    const state = await done;
    expect(state.error).toBeNull();
    expect(state.state).toBe("done");
    expect(state.version).toBe("v0.9.9");
    expect(state.build).toBe("cu130");
    expect(state.steps.every((s) => s.state === "done")).toBe(true);
    expect(installed).toEqual(["latest"]);
    expect(calls).toEqual([
      "download uv",
      "run venv --python",
      "release latest",
      "download comfy",
      "run nvidia-smi",
      "run pip install",
      "run pip install",
      "run python",
    ]);
    expect(args.find((a) => a.includes("torch"))).toContain(
      "https://download.pytorch.org/whl/cu130",
    );
    const lookup = await findSlot(runtime, "latest");
    expect(lookup.ok).toBe(true);
    const meta = JSON.parse(
      await fs.readFile(path.join(runtime, "comfyui", "latest", "blombo", "slot.json"), "utf8"),
    );
    expect(meta).toMatchObject({ comfyui: "v0.9.9", torch: "2.8.0+cu128", variant: "cuda" });
    await expect(
      installer.start({ slot: "latest", torch: "cuda", build: "auto", version: "latest" }),
    ).rejects.toThrow(/already installed/);
  });

  it("installs CUDA 12.8 on an older driver, and a picked build without asking the driver", async () => {
    const old = fakeOps({
      smi: "| NVIDIA-SMI 570.86   Driver Version: 570.86   CUDA Version: 12.8 |",
    });
    const first = new ComfyInstaller(path.join(tmp, "old-driver"), old.ops);
    const done = waitFor(first, ["done", "error"]);
    await first.start({ slot: "s", torch: "cuda", build: "auto", version: "latest" });
    const state = await done;
    expect(state.build).toBe("cu128");
    expect(state.log.some((l) => l.includes("update the NVIDIA driver"))).toBe(true);
    expect(old.args.find((a) => a.includes("torch"))).toContain(
      "https://download.pytorch.org/whl/cu128",
    );

    const picked = fakeOps({ smi: null });
    const second = new ComfyInstaller(path.join(tmp, "picked"), picked.ops);
    const ok = waitFor(second, ["done", "error"]);
    await second.start({ slot: "s", torch: "cuda", build: "cu128", version: "latest" });
    expect((await ok).build).toBe("cu128");
    expect(picked.calls).not.toContain("run nvidia-smi");
  });

  it("picks CUDA 13.0 unless the driver says it runs an older CUDA", () => {
    expect(pickTorchBuild("13.4").build).toBe("cu130");
    expect(pickTorchBuild(null)).toEqual({ build: "cu130", note: null });
    expect(pickTorchBuild("12.8").build).toBe("cu128");
    expect(pickTorchBuild("12.8").note).toMatch(/12\.8/);
  });

  it("names a slot after the release when no name is given, and looks it up once", async () => {
    const runtime = path.join(tmp, "named");
    const { ops, calls } = fakeOps();
    const installer = new ComfyInstaller(runtime, ops);
    const done = waitFor(installer, ["done", "error"]);
    await installer.start({ slot: "", torch: "cpu", build: "auto", version: "0.9.9" });
    const state = await done;
    expect(state.error).toBeNull();
    expect(state.slot).toBe("0.9.9");
    expect(calls.filter((c) => c.startsWith("release"))).toEqual(["release v0.9.9"]);
    expect((await findSlot(runtime, "0.9.9")).ok).toBe(true);
    await expect(
      installer.start({ slot: "", torch: "cpu", build: "auto", version: "latest" }),
    ).rejects.toThrow(/"0.9.9" is already installed/);
    expect(releaseTag("0.43.0")).toBe("v0.43.0");
    expect(releaseTag(" ")).toBe("latest");
    expect(releaseTag("v0.43.0")).toBe("v0.43.0");
    expect(slotForRelease("v0.43.0")).toBe("0.43.0");
  });

  it("stops on a failed step, keeps the slot unfinished and resumes", async () => {
    const runtime = path.join(tmp, "b");
    const failing = fakeOps({ failTorch: true });
    const installer = new ComfyInstaller(runtime, failing.ops);
    const failed = waitFor(installer, ["done", "error"]);
    await installer.start({ slot: "s1", torch: "cpu", build: "auto", version: "v0.9.9" });
    const state = await failed;
    expect(state.state).toBe("error");
    expect(state.error).toMatch(/Installing packages failed/);
    expect(state.steps.find((s) => s.id === "torch")?.state).toBe("error");
    expect(state.log).toContain("Downloading torch (2.3GiB)");
    const lookup = await findSlot(runtime, "s1");
    expect(lookup.ok).toBe(false);
    if (!lookup.ok) expect(lookup.reason).toMatch(/isn't finished installing/);

    const retry = fakeOps();
    const again = new ComfyInstaller(runtime, retry.ops);
    const done = waitFor(again, ["done", "error"]);
    await again.start({ slot: "s1", torch: "cpu", build: "auto", version: "v0.9.9" });
    const resumed = await done;
    expect(resumed.state).toBe("done");
    expect(resumed.steps.filter((s) => s.state === "skipped").map((s) => s.id)).toEqual([
      "python",
      "comfyui",
    ]);
    expect(retry.calls).not.toContain("download comfy");
    expect((await findSlot(runtime, "s1")).ok).toBe(true);
  });

  it("refuses a uv download whose checksum doesn't match the pin", async () => {
    const runtime = path.join(tmp, "uv-bad");
    const { ops, calls } = fakeOps({ uv: { ...UV_TEST, sha256: "0".repeat(64) } });
    const installer = new ComfyInstaller(runtime, ops);
    const done = waitFor(installer, ["done", "error"]);
    await installer.start({ slot: "s3", torch: "cpu", build: "auto", version: "latest" });
    const state = await done;
    expect(state.state).toBe("error");
    expect(state.error).toMatch(/didn't match its checksum/);
    expect(calls).toEqual(["download uv"]);
    await expect(fs.access(path.join(runtime, "tools", "uv", "uv.exe"))).rejects.toThrow();
    await expect(fs.access(path.join(runtime, "tools", "downloads", "uv.zip"))).rejects.toThrow();
  });

  it("pins uv to one release with its SHA-256", () => {
    expect(UV_WINDOWS.url).toBe(
      `https://github.com/astral-sh/uv/releases/download/${UV_WINDOWS.version}/uv-x86_64-pc-windows-msvc.zip`,
    );
    expect(UV_WINDOWS.url).not.toContain("latest");
    expect(UV_WINDOWS.sha256).toMatch(/^[0-9a-f]{64}$/);
  });

  it("can be cancelled", async () => {
    const runtime = path.join(tmp, "c");
    const { ops } = fakeOps({ hang: true });
    const installer = new ComfyInstaller(runtime, ops);
    const torchStarted = new Promise<void>((resolve) => {
      const off = installer.on("state", (s) => {
        if (s.log.some((l) => l.startsWith("Downloading torch"))) {
          off();
          resolve();
        }
      });
    });
    const stopped = waitFor(installer, ["cancelled", "error", "done"]);
    await installer.start({ slot: "s2", torch: "cuda", build: "auto", version: "latest" });
    await torchStarted;
    installer.cancel();
    const state = await stopped;
    expect(state.state).toBe("cancelled");
    expect(state.error).toMatch(/continue where it left off/);
  });

  it("keeps the slot's library caches and settings inside runtime/", () => {
    const runtime = path.join(tmp, "rt");
    const env = slotCacheEnv(runtime);
    for (const key of [
      "HF_HOME",
      "TORCH_HOME",
      "YOLO_CONFIG_DIR",
      "TRANSPARENT_BACKGROUND_FILE_PATH",
      "TMP",
      "TEMP",
      "TMPDIR",
    ])
      expect(path.relative(runtime, env[key] as string).startsWith("..")).toBe(false);
    expect(env.TMP).toBe(slotTempDir(runtime));
    expect(env.TEMP).toBe(env.TMP);
    expect(env.TMPDIR).toBe(env.TMP);
    expect(uvEnv(runtime, "hardlink").HF_HOME).toBe(env.HF_HOME);
    expect(uvEnv(runtime, "hardlink").TMP).toBe(env.TMP);
  });

  it("links packages from uv's cache when it can, and copies when it can't", async () => {
    const runtime = path.join(tmp, "rt-link");
    const slot = path.join(runtime, "comfyui", "s");
    await fs.mkdir(slot, { recursive: true });
    expect(await uvLinkMode(runtime, slot)).toBe("hardlink");
    expect(uvEnv(runtime, "hardlink").UV_LINK_MODE).toBe("hardlink");
    // The probe leaves nothing behind on either side.
    expect(await fs.readdir(slot)).toEqual([]);
    expect(await fs.readdir(uvCacheDir(runtime))).toEqual([]);

    // A target the link can't be made in (here: a path under a file) falls back to copies.
    const file = path.join(runtime, "not-a-folder");
    await fs.writeFile(file, "");
    expect(await uvLinkMode(runtime, path.join(file, "slot"))).toBe("copy");
    expect(uvEnv(runtime, "copy").UV_LINK_MODE).toBe("copy");
  });

  it("runs every uv command of an install with the link mode it probed", async () => {
    const runtime = path.join(tmp, "rt-mode");
    const { ops } = fakeOps();
    const modes: Array<string | undefined> = [];
    const installer = new ComfyInstaller(runtime, {
      ...ops,
      run: (command, args, o) => {
        modes.push(o.env.UV_LINK_MODE);
        return ops.run(command, args, o);
      },
    });
    const done = waitFor(installer, ["done", "error"]);
    await installer.start({ slot: "linked", torch: "cpu", build: "auto", version: "latest" });
    const state = await done;
    expect(state.state).toBe("done");
    expect(modes.length).toBeGreaterThan(2);
    expect(new Set(modes)).toEqual(new Set(["hardlink"]));
    expect(state.log.some((l) => l.includes("hardlinks"))).toBe(true);
  });

  it("makes the temp folder before uv runs", async () => {
    const runtime = path.join(tmp, "rt-temp");
    const { ops } = fakeOps();
    await ensureUv(runtime, { ...ops, platform: "linux" }, new AbortController().signal, () => {});
    expect((await fs.stat(slotTempDir(runtime))).isDirectory()).toBe(true);
  });

  it("strips terminal color codes", () => {
    expect(stripAnsi("\x1b[2mPrepared \x1b[1m14 packages\x1b[0m")).toBe("Prepared 14 packages");
  });

  it("strips the top folder of a source zip", async () => {
    const zip = path.join(tmp, "src.zip");
    await fs.writeFile(zip, zipSync({ "Top-1/a.txt": enc("a"), "Top-1/d/b.txt": enc("b") }));
    const dest = path.join(tmp, "out");
    await extractTopFolder(zip, dest);
    expect(await fs.readFile(path.join(dest, "d", "b.txt"), "utf8")).toBe("b");
  });

  it("never writes outside the folder, whichever separator a zip entry uses", async () => {
    const zip = path.join(tmp, "evil.zip");
    await fs.writeFile(
      zip,
      zipSync({
        "Top-1/ok.txt": enc("ok"),
        "Top-1/..\\..\\escaped.txt": enc("x"),
        "Top-1/../../escaped2.txt": enc("x"),
        "Top-1/C:\\escaped3.txt": enc("x"),
      }),
    );
    const dest = path.join(tmp, "out-evil");
    await extractTopFolder(zip, dest);
    expect(await fs.readFile(path.join(dest, "ok.txt"), "utf8")).toBe("ok");
    expect(await fs.readdir(dest)).toEqual(["ok.txt"]);
    for (const name of ["escaped.txt", "escaped2.txt", "escaped3.txt"])
      await expect(fs.stat(path.join(tmp, name))).rejects.toThrow();
  });
});
