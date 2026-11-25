import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  flattenRequirements,
  installFolderName,
  parseDriverCuda,
  pickCudaBuild,
  torchConstraints,
  torchFindLinks,
} from "./aitk.ts";

describe("pickCudaBuild", () => {
  it("follows ai-toolkit's driver rule", () => {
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
  const files: Record<string, string> = {
    [path.resolve("/r/requirements.txt")]: "-r requirements_base.txt\nscipy==1.12.0",
    [path.resolve("/r/requirements_base.txt")]: [
      "torchao==0.10.0",
      "git+https://github.com/huggingface/diffusers.git@c943837899b16cbae2f619b8dd4f7bb6f07dd81a",
      "#pip install git+https://github.com/huggingface/diffusers.git@refs/pull/13432/head",
      "git+https://github.com/o/pkg@abcdef1#egg=pkg-name",
    ].join("\n"),
  };
  const read = async (f: string) => {
    const text = files[path.resolve(f)];
    if (text === undefined) throw new Error(`no ${f}`);
    return text;
  };

  it("inlines includes and turns GitHub git pins into archive zips", async () => {
    const out = await flattenRequirements(path.resolve("/r/requirements.txt"), read);
    expect(out.split("\n")).toEqual([
      "torchao==0.10.0",
      "https://github.com/huggingface/diffusers/archive/c943837899b16cbae2f619b8dd4f7bb6f07dd81a.zip",
      "#pip install git+https://github.com/huggingface/diffusers.git@refs/pull/13432/head",
      "pkg-name @ https://github.com/o/pkg/archive/abcdef1.zip",
      "scipy==1.12.0",
    ]);
  });

  it("refuses a git line that would need git", async () => {
    files[path.resolve("/r/requirements_base.txt")] = "git+https://gitlab.com/x/y.git@main";
    await expect(flattenRequirements(path.resolve("/r/requirements.txt"), read)).rejects.toThrow(
      /need git/,
    );
  });
});

describe("pins", () => {
  it("names folders by version and short commit, and pins the torch trio per build", () => {
    expect(installFolderName({ version: "1.2.3", commit: "abcdef1234567890" })).toBe(
      "1.2.3-abcdef1",
    );
    expect(torchConstraints("cu130")).toEqual([
      "torch==2.13.0+cu130",
      "torchvision==0.28.0+cu130",
      "torchaudio==2.11.0+cu130",
    ]);
    expect(torchFindLinks("cu126")).toContain("https://download.pytorch.org/whl/cu126/torch/");
  });
});
