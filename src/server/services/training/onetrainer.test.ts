import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  flattenRequirements,
  installFolderName,
  parseDriverCuda,
  pickCudaBuild,
  scmVersionEnv,
  torchConstraints,
  torchFindLinks,
} from "./onetrainer.ts";

describe("pickCudaBuild", () => {
  it("takes cu130 on a CUDA 13 driver, cu126 on 12.6–12.9 unless the card needs 13", () => {
    expect(pickCudaBuild("13.0", [12.0])).toEqual({ build: "cu130", note: null });
    expect(pickCudaBuild(null, [])).toEqual({ build: "cu130", note: null });
    expect(pickCudaBuild("12.8", [8.9])).toMatchObject({ build: "cu126" });
    expect(pickCudaBuild("12.8", [12.0])).toHaveProperty("error");
    expect(pickCudaBuild("12.4", [8.6])).toHaveProperty("error");
  });

  it("reads the driver's CUDA version from nvidia-smi", () => {
    expect(
      parseDriverCuda("| NVIDIA-SMI 580.88   Driver Version: 580.88   CUDA Version: 13.0 |"),
    ).toBe("13.0");
    expect(
      parseDriverCuda("| NVIDIA-SMI 617.42   KMD Version: 617.42   CUDA UMD Version: 13.4 |"),
    ).toBe("13.4");
    expect(parseDriverCuda("no gpu here")).toBeNull();
  });
});

describe("flattenRequirements", () => {
  // The shape of OneTrainer's requirements at the pin.
  const files: Record<string, string> = {
    [path.resolve("/r/requirements-cuda.txt")]: [
      "-r requirements-global.txt",
      "--extra-index-url https://download.pytorch.org/whl/cu130",
      "torch==2.12.0+cu130",
      'triton-windows==3.7.0.post26; sys_platform == "win32"',
    ].join("\n"),
    [path.resolve("/r/requirements-global.txt")]: [
      "numpy==2.2.6",
      "-e git+https://github.com/huggingface/diffusers.git@1ffa423#egg=diffusers",
      "transformers==5.5.4 # pinned below 5.6",
      "-e git+https://github.com/KellerJordan/Muon.git@f90a42b#egg=muon-optimizer",
      "git+https://github.com/o/pkg@abcdef1234567890",
    ].join("\n"),
  };
  const read = async (f: string) => {
    const text = files[path.resolve(f)];
    if (text === undefined) throw new Error(`no ${f}`);
    return text;
  };

  it("inlines includes, drops index lines and turns GitHub git pins into archive zips", async () => {
    const out = await flattenRequirements(path.resolve("/r/requirements-cuda.txt"), read);
    expect(out.split("\n")).toEqual([
      "numpy==2.2.6",
      "diffusers @ https://github.com/huggingface/diffusers/archive/1ffa423.zip",
      "transformers==5.5.4 # pinned below 5.6",
      "muon-optimizer @ https://github.com/KellerJordan/Muon/archive/f90a42b.zip",
      "https://github.com/o/pkg/archive/abcdef1234567890.zip",
      "torch==2.12.0+cu130",
      'triton-windows==3.7.0.post26; sys_platform == "win32"',
    ]);
  });

  it("refuses a git line that would need git", async () => {
    files[path.resolve("/r/requirements-global.txt")] = "-e git+https://gitlab.com/x/y.git@main";
    await expect(
      flattenRequirements(path.resolve("/r/requirements-cuda.txt"), read),
    ).rejects.toThrow(/need git/);
  });
});

describe("scmVersionEnv", () => {
  it("gives each package from a GitHub archive a version naming its commit", () => {
    expect(
      scmVersionEnv(
        [
          "numpy==2.2.6",
          "mgds @ https://github.com/Nerogar/mgds/archive/3a6994a.zip",
          "muon-optimizer @ https://github.com/KellerJordan/Muon/archive/f90a42b.zip",
        ].join("\n"),
      ),
    ).toEqual({
      SETUPTOOLS_SCM_PRETEND_VERSION_FOR_MGDS: "0.0.0+g3a6994a",
      SETUPTOOLS_SCM_PRETEND_VERSION_FOR_MUON_OPTIMIZER: "0.0.0+gf90a42b",
    });
  });
});

describe("pins", () => {
  it("names folders by short commit, and pins torch and torchvision per build", () => {
    expect(installFolderName({ commit: "4d239422775772dd" })).toBe("4d239422");
    expect(torchConstraints("cu130")).toEqual(["torch==2.12.0+cu130", "torchvision==0.27.0+cu130"]);
    expect(torchFindLinks("cu126")).toContain("https://download.pytorch.org/whl/cu126/torch/");
  });
});
