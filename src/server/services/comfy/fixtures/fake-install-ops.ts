/**
 * Fake network and processes for installers, used by the server's `--fake-comfy` dev flag:
 * GitHub source zips are made up on the spot (a custom node with an __init__.py and a
 * requirements.txt, or a stand-in OneTrainer for the trainer installer), nvidia-smi and the
 * install check answer as an RTX 50 card on CUDA 13 would, and uv only prints what it would
 * do, a little slowly so progress shows.
 * Nothing is downloaded and no Python package is installed.
 */
import fs from "node:fs/promises";
import path from "node:path";
import { zipSync } from "fflate";
import type { InstallOps } from "../installer.ts";
import { UV_WINDOWS } from "../uv.ts";

const enc = (s: string) => new TextEncoder().encode(s);

function wait(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(resolve, ms);
    signal.addEventListener(
      "abort",
      () => {
        clearTimeout(timer);
        reject(new Error("Stopped."));
      },
      { once: true },
    );
  });
}

/**
 * `torch` is the PyTorch the fake Python has; installing `torch==<version>` (a CUDA build
 * switch) changes it, and freeze and the import check report it.
 */
export function fakeInstallOps(stepMs = 250, torch = "2.13.0+cu130"): InstallOps {
  let installed = torch;
  return {
    // Not win32: uv is "on PATH", so nothing downloads uv either.
    platform: "linux",
    uv: UV_WINDOWS,
    async download(url, dest, onProgress, signal) {
      for (let i = 1; i <= 8; i++) {
        await wait(stepMs, signal);
        onProgress(i / 8);
      }
      // https://github.com/<owner>/<repo>/archive/<ref>.zip
      const [, , , , repo = "pack", , file = "ref.zip"] = url.split("/");
      const top = `${repo}-${file.replace(/\.zip$/, "")}`;
      await fs.mkdir(path.dirname(dest), { recursive: true });
      await fs.writeFile(
        dest,
        zipSync(
          repo === "OneTrainer"
            ? {
                [`${top}/scripts/train.py`]: enc("# fake OneTrainer\n"),
                [`${top}/requirements-cuda.txt`]: enc("fake-package\n"),
                [`${top}/requirements-cuda-legacy.txt`]: enc("fake-package\n"),
                [`${top}/requirements-global.txt`]: enc("fake-global\n"),
                [`${top}/modules/__init__.py`]: enc(""),
              }
            : {
                [`${top}/__init__.py`]: enc("NODE_CLASS_MAPPINGS = {}  # fake pack\n"),
                [`${top}/requirements.txt`]: enc("fake-package\n"),
              },
        ),
      );
    },
    async run(command, args, opts) {
      // The trainer installer asks the NVIDIA driver, then imports torch to check the install.
      if (path.basename(command) === "nvidia-smi") {
        opts.onLine(args.length ? "12.0" : "Driver Version: 580.88   CUDA Version: 13.0 (fake)");
        return 0;
      }
      if (args[0] === "-c") {
        opts.onLine(`${installed} True`);
        return 0;
      }
      if (args[1] === "freeze") {
        const build = installed.split("+")[1] ?? "cpu";
        opts.onLine(`torch==${installed}`);
        opts.onLine(`torchvision==0.26.0+${build}`);
        opts.onLine(`sageattention==2.2.0+${build}torch2.10.0andhigher.post6`);
        return 0;
      }
      if (args[1] === "install") {
        const pin = args.find((a) => a.startsWith("torch=="));
        if (pin) installed = pin.slice("torch==".length);
        for (const pkg of ["fake-package", "fake-dependency", "another-one"]) {
          opts.onLine(`Downloading ${pkg} (1.2MiB)`);
          await wait(stepMs * 2, opts.signal);
          opts.onLine(`Downloaded ${pkg}`);
        }
        opts.onLine("Installed 3 packages (fake)");
      }
      return 0;
    },
    async release() {
      throw new Error("The fake installer doesn't install ComfyUI slots.");
    },
    async latestCommit() {
      return "f".repeat(40);
    },
  };
}
