import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import type { ComfyState } from "../../../shared/comfy.ts";
import { foldersFromPaths, Profile } from "../../../shared/profile.ts";
import { startFakeComfy } from "./fixtures/fake-comfy.ts";
import { extraModelPathsYaml } from "./paths.ts";
import { findLocal, findSlot } from "./slots.ts";
import { ComfySupervisor, findFreePort, type SupervisorOptions } from "./supervisor.ts";

const fake = path.join(path.dirname(fileURLToPath(import.meta.url)), "fixtures", "fake-comfy.ts");
const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "blombo-comfy-"));
const runtimeDir = path.join(tmp, "runtime");
const modelsDir = path.join(tmp, "models");
const supervisors: ComfySupervisor[] = [];

afterAll(async () => {
  for (const s of supervisors) await s.stop().catch(() => undefined);
  await fs.rm(tmp, { recursive: true, force: true });
});

async function makeSlot(slot: string) {
  const dir = path.join(runtimeDir, "comfyui", slot);
  await fs.mkdir(path.join(dir, "ComfyUI"), { recursive: true });
  await fs.writeFile(path.join(dir, "ComfyUI", "main.py"), "");
  const py =
    process.platform === "win32"
      ? path.join(dir, "python", "python.exe")
      : path.join(dir, ".venv", "bin", "python");
  await fs.mkdir(path.dirname(py), { recursive: true });
  await fs.writeFile(py, "");
}

function profile(comfy: Profile["comfy"]): Profile {
  return Profile.parse({
    id: "t",
    name: "T",
    createdAt: new Date().toISOString(),
    folders: foldersFromPaths({ models: modelsDir, outputs: "", wildcards: "" }),
    comfy,
  });
}

async function supervisor(extra: Partial<SupervisorOptions> = {}) {
  const s = new ComfySupervisor({
    runtimeDir,
    keepAlive: false,
    preferredPort: await findFreePort(18_000 + Math.floor(Math.random() * 2000)),
    // The fake server stands in for `python -s ComfyUI/main.py …`.
    launch: (layout, args) => ({
      command: process.execPath,
      args: [fake, ...args.slice(2)],
      cwd: layout.dir,
    }),
    ...extra,
  });
  supervisors.push(s);
  return s;
}

function until(s: ComfySupervisor, state: ComfyState, ms = 15_000): Promise<void> {
  if (s.status().state === state) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`still ${s.status().state}, wanted ${state}`)), ms);
    const off = s.on("status", (st) => {
      if (st.state !== state) return;
      clearTimeout(t);
      off();
      resolve();
    });
  });
}

describe("extraModelPathsYaml", () => {
  it("points every model folder at the profile's models root", () => {
    const yaml = extraModelPathsYaml(["D:\\AI\\Models"]) ?? "";
    expect(yaml).toContain("base_path: D:/AI/Models");
    expect(yaml).toContain("is_default: true");
    expect(yaml).toMatch(/diffusion_models: \|-?\n\s+diffusion_models\n\s+unet/);
    expect(extraModelPathsYaml(["  "])).toBeNull();
    expect(extraModelPathsYaml([])).toBeNull();
  });

  it("adds one section per model folder, the main one as the default", () => {
    const yaml = extraModelPathsYaml(["D:/Main", "E:/More"]) ?? "";
    expect(yaml).toMatch(/blombo:\n\s+base_path: D:\/Main\n\s+is_default: true/);
    expect(yaml).toMatch(/blombo_2:\n\s+base_path: E:\/More\n\s+checkpoints/);
    expect(yaml.match(/is_default/g)).toHaveLength(1);
  });
});

describe("findSlot", () => {
  it("explains what's missing", async () => {
    expect(await findSlot(runtimeDir, "absent")).toMatchObject({ ok: false });
    expect(await findSlot(runtimeDir, "../escape")).toMatchObject({ ok: false });
    await makeSlot("found");
    const found = await findSlot(runtimeDir, "found");
    expect(found.ok && found.layout.slot).toBe("found");
    expect(found.ok && found.layout.torch).toBeNull();
  });

  it("reads the PyTorch build the installer recorded", async () => {
    await makeSlot("cpu-slot");
    await fs.mkdir(path.join(runtimeDir, "comfyui", "cpu-slot", "blombo"), { recursive: true });
    await fs.writeFile(
      path.join(runtimeDir, "comfyui", "cpu-slot", "blombo", "slot.json"),
      JSON.stringify({ variant: "cpu" }),
    );
    const found = await findSlot(runtimeDir, "cpu-slot");
    expect(found.ok && found.layout.torch).toBe("cpu");
  });
});

/** A ComfyUI the user has: a portable build (python one level up) or a checkout with a venv. */
async function makeOwn(name: string, kind: "portable" | "checkout") {
  const root = path.join(tmp, "own", name);
  const comfyDir = kind === "portable" ? path.join(root, "ComfyUI") : root;
  await fs.mkdir(comfyDir, { recursive: true });
  await fs.writeFile(path.join(comfyDir, "main.py"), "");
  const py =
    process.platform === "win32"
      ? path.join(
          root,
          kind === "portable" ? "python_embeded/python.exe" : "venv/Scripts/python.exe",
        )
      : path.join(root, "venv", "bin", "python");
  await fs.mkdir(path.dirname(py), { recursive: true });
  await fs.writeFile(py, "");
  return { root, comfyDir };
}

describe("findLocal", () => {
  it("finds ComfyUI and its Python in a portable build, its inner folder, or a checkout", async () => {
    const portable = await makeOwn("portable", "portable");
    for (const pick of [portable.root, portable.comfyDir]) {
      const found = await findLocal(runtimeDir, pick);
      expect(found.ok && found.layout.comfyDir).toBe(portable.comfyDir);
    }
    const checkout = await makeOwn("checkout", "checkout");
    const found = await findLocal(runtimeDir, checkout.root);
    expect(found.ok && found.layout.main).toBe(path.join(checkout.root, "main.py"));
    // Blombo's own files stay in runtime/, not in the user's folder.
    expect(found.ok && found.layout.stateDir.startsWith(runtimeDir)).toBe(true);
  });

  it("explains a folder without ComfyUI or without Python", async () => {
    expect(await findLocal(runtimeDir, path.join(tmp, "nowhere"))).toMatchObject({ ok: false });
    const bare = path.join(tmp, "own", "bare");
    await fs.mkdir(bare, { recursive: true });
    await fs.writeFile(path.join(bare, "main.py"), "");
    const lookup = await findLocal(runtimeDir, bare);
    expect(lookup.ok ? "" : lookup.reason).toMatch(/no Python/);
  });
});

describe("the user's own ComfyUI folder", () => {
  it("starts from the folder, reports it, and puts blombo's files in runtime/", async () => {
    const own = await makeOwn("started", "portable");
    const before = (await fs.readdir(own.root, { recursive: true })).sort();
    const s = await supervisor();
    await s.applyProfile(profile({ mode: "local", dir: own.root }));
    await until(s, "running");
    expect(s.status()).toMatchObject({ mode: "managed", slot: null, dir: own.root });
    expect((await fs.readdir(own.root, { recursive: true })).sort()).toEqual(before);
    await s.stop();
    expect(s.status().state).toBe("stopped");
  });
});

describe("managed slot", () => {
  it("starts, reports running with logs, writes model paths and stops", async () => {
    await makeSlot("main");
    const s = await supervisor();
    await s.applyProfile(profile({ mode: "managed", slot: "main" }));
    await until(s, "running");
    expect(s.status()).toMatchObject({ mode: "managed", slot: "main", version: "0.0.0-fake" });
    expect(s.status().pid).toBeGreaterThan(0);
    await new Promise((r) => setTimeout(r, 200));
    expect(s.logs().some((l) => l.text.includes("To see the GUI"))).toBe(true);
    const yaml = await fs.readFile(
      path.join(runtimeDir, "comfyui", "main", "blombo", "extra_model_paths.yaml"),
      "utf8",
    );
    expect(yaml).toContain(modelsDir.replace(/\\/g, "/"));
    expect(await s.objectInfo()).toHaveProperty("KSampler");
    // Its temp folder exists, so Python's tempfile doesn't fall back to the system temp.
    expect((await fs.stat(path.join(runtimeDir, "cache", "comfy", "tmp"))).isDirectory()).toBe(
      true,
    );

    await s.stop();
    expect(s.status()).toMatchObject({ state: "stopped", pid: null });
  });

  it("keeps VRAM free with the flag each ComfyUI takes, and says which in its speed info", async () => {
    const flags = {
      new: 'parser.add_argument("--reserve-vram")\nparser.add_argument("--vram-headroom")\n',
      old: 'parser.add_argument("--reserve-vram")\n',
      between:
        'parser.add_argument("--reserve-vram")\nparser.add_argument("--disable-dynamic-vram")\n',
    };
    for (const [slot, cli] of Object.entries(flags)) {
      await makeSlot(slot);
      const file = path.join(runtimeDir, "comfyui", slot, "ComfyUI", "comfy", "cli_args.py");
      await fs.mkdir(path.dirname(file), { recursive: true });
      await fs.writeFile(file, cli);
    }
    await makeSlot("bare");
    const seen: string[] = [];
    const s = await supervisor({
      launch: (layout, args) => {
        seen.push(args.join(" "));
        return { command: process.execPath, args: [fake, ...args.slice(2)], cwd: layout.dir };
      },
    });
    const vram: Record<string, unknown> = {};
    for (const slot of ["new", "old", "between", "bare"]) {
      await s.applyProfile(profile({ mode: "managed", slot }));
      await until(s, "running");
      vram[slot] = (await s.speedInfo()).vram;
    }
    expect(seen[0]).toContain("--vram-headroom 1");
    expect(seen[1]).toContain("--reserve-vram 1");
    for (const args of seen.slice(2)) expect(args).not.toMatch(/--vram-headroom|--reserve-vram/);
    expect(vram).toEqual({ new: "headroom", old: "reserve", between: "none", bare: "none" });
  });

  it("starts ComfyUI with the profile's own startup flags, and lists the flags it takes", async () => {
    await makeSlot("own");
    const file = path.join(runtimeDir, "comfyui", "own", "ComfyUI", "comfy", "cli_args.py");
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, 'parser.add_argument("--lowvram")\nparser.add_argument("--port")\n');
    let seen: string[] = [];
    const s = await supervisor({
      launch: (layout, args) => {
        seen = args;
        return { command: process.execPath, args: [fake, ...args.slice(2)], cwd: layout.dir };
      },
    });
    const own = profile({ mode: "managed", slot: "own" });
    own.launch = { ...own.launch, extraArgs: "--lowvram", off: ["--disable-auto-launch"] };
    await s.applyProfile(own);
    await until(s, "running");
    expect(seen.at(-1)).toBe("--lowvram");
    expect(seen).not.toContain("--disable-auto-launch");
    expect(seen).toContain("--preview-method");
    expect((await s.speedInfo()).flags).toEqual(["--lowvram", "--port"]);
  });

  it("notices a crash", async () => {
    await makeSlot("crashy");
    const s = await supervisor();
    await s.applyProfile(profile({ mode: "managed", slot: "crashy" }));
    await until(s, "running");
    process.kill(s.status().pid ?? 0);
    await until(s, "crashed");
    expect(s.status().message).toMatch(/stopped unexpectedly/);
  });

  it("re-adopts a ComfyUI left running by a previous server (dev keep-alive)", async () => {
    await makeSlot("kept");
    const first = await supervisor({ keepAlive: true });
    await first.applyProfile(profile({ mode: "managed", slot: "kept" }));
    await until(first, "running");
    const pid = first.status().pid;
    // Detached, it writes to comfy.log instead of pipes; the log view follows the file.
    await expect
      .poll(() => first.logs().some((l) => l.stream === "out" && /Total VRAM/.test(l.text)))
      .toBe(true);
    await first.shutdown();

    // prepareSlot added a pack (ComfyUI-GGUF) the running ComfyUI hasn't loaded: say restart.
    const second = await supervisor({ prepareSlot: async () => "ComfyUI-GGUF installed." });
    await second.applyProfile(profile({ mode: "managed", slot: "kept" }));
    await until(second, "running");
    expect(second.status().pid).toBe(pid);
    expect(second.status().restartNeeded).toBe(true);
    // Applying the same profile again doesn't hide it.
    await second.applyProfile(profile({ mode: "managed", slot: "kept" }));
    expect(second.status().restartNeeded).toBe(true);
    await second.stop();
    expect(second.status().state).toBe("stopped");
  });

  it("starts again instead of re-adopting a ComfyUI left running for other model folders", async () => {
    await makeSlot("shared");
    const first = await supervisor({ keepAlive: true });
    await first.applyProfile(profile({ mode: "managed", slot: "shared" }));
    await until(first, "running");
    const pid = first.status().pid;
    await first.shutdown();

    // Another profile on the same slot, with its own models folder.
    const other = Profile.parse({
      ...profile({ mode: "managed", slot: "shared" }),
      folders: foldersFromPaths({
        models: path.join(runtimeDir, "other-models"),
        outputs: "",
        wildcards: "",
      }),
    });
    const second = await supervisor();
    await second.applyProfile(other);
    await until(second, "running");
    expect(second.status().pid).not.toBe(pid);
    expect(second.logs().some((l) => /started for other folders/.test(l.text))).toBe(true);
    await second.stop();
  });

  it("reports a missing slot instead of starting", async () => {
    const s = await supervisor();
    await s.applyProfile(profile({ mode: "managed", slot: "not-installed" }));
    expect(s.status()).toMatchObject({ state: "missing" });
    expect(s.status().message).toMatch(/isn't installed/);
  });
});

describe("external ComfyUI", () => {
  it("connects, notices when it goes away and reconnects", async () => {
    const port = await findFreePort(20_500);
    let server = await startFakeComfy(port);
    const s = await supervisor();
    await s.applyProfile(profile({ mode: "external", url: server.url }));
    await until(s, "running");
    await expect(s.stop()).resolves.toMatchObject({ state: "running" });

    await server.close();
    await until(s, "unreachable");
    server = await startFakeComfy(port);
    await until(s, "running", 20_000);

    // Switching the profile to a managed slot lets go of the external ComfyUI.
    await s.applyProfile(profile({ mode: "managed", slot: "not-installed" }));
    expect(s.status()).toMatchObject({ mode: "managed", state: "missing" });
    expect(s.api).toBeNull();
    await server.close();
  });
});
