import { describe, expect, it } from "vitest";
import { TORCH_BUILDS } from "./install.ts";
import { Profile } from "./profile.ts";
import {
  ComfyLaunch,
  ComfyLaunchBody,
  comfyArgs,
  flagsOf,
  launchArgs,
  SAGE_PACK,
  splitArgs,
  vramFlagOf,
} from "./speed.ts";
import { NodePack, pipLines } from "./workflow/packs.ts";

describe("launch options", () => {
  it("turns the attention and Triton choices into ComfyUI's flags", () => {
    expect(launchArgs(ComfyLaunch.parse({}))).toEqual([]);
    const base = ComfyLaunch.parse({});
    expect(launchArgs({ ...base, attention: "kitchen", triton: true, vramHeadroom: 2 })).toEqual([
      "--use-ck-attention",
      "--enable-triton-backend",
    ]);
    expect(launchArgs({ ...base, attention: "sage", vramHeadroom: 0 })).toEqual([
      "--use-sage-attention",
    ]);
    expect(launchArgs({ ...base, attention: "flash", vramHeadroom: 2 })).toEqual([
      "--use-flash-attention",
    ]);
  });

  it("keeps VRAM free with the flag this ComfyUI takes, and not at 0", () => {
    const launch = ComfyLaunch.parse({});
    expect(launchArgs(launch, { vram: "headroom" })).toEqual(["--vram-headroom", "1"]);
    expect(launchArgs(launch, { vram: "reserve" })).toEqual(["--reserve-vram", "1"]);
    expect(launchArgs(launch, { vram: "none" })).toEqual([]);
    expect(launchArgs(launch)).toEqual([]);
    expect(launchArgs({ ...launch, vramHeadroom: 0 }, { vram: "headroom" })).toEqual([]);
  });

  it("splits startup flags as a command line does, keeping quoted paths whole", () => {
    expect(splitArgs("  --lowvram   --cuda-device 1 ")).toEqual([
      "--lowvram",
      "--cuda-device",
      "1",
    ]);
    expect(splitArgs(`--temp-directory "D:\\Comfy temp" --x 'a b'`)).toEqual([
      "--temp-directory",
      "D:\\Comfy temp",
      "--x",
      "a b",
    ]);
    expect(splitArgs("")).toEqual([]);
  });

  it("builds ComfyUI's command line: Blombo's flags, then the profile's, which win", () => {
    const fixed = [
      ["--listen", "127.0.0.1"],
      ["--port", "8190"],
    ];
    const launch = ComfyLaunch.parse({});
    expect(comfyArgs(launch, { fixed, vram: "headroom" })).toEqual([
      ...["--listen", "127.0.0.1", "--port", "8190", "--disable-auto-launch"],
      ...["--preview-method", "auto", "--max-upload-size", "2048", "--vram-headroom", "1"],
    ]);
    // Defaults turned off, a default replaced, an attention flag replacing Blombo's.
    const own = {
      ...launch,
      attention: "sage" as const,
      off: ["--disable-auto-launch", "--max-upload-size"],
      extraArgs: "--preview-method taesd --use-pytorch-cross-attention --vram-headroom=2 --lowvram",
    };
    expect(comfyArgs(own, { fixed: [], vram: "headroom" })).toEqual([
      ...["--preview-method", "taesd", "--use-pytorch-cross-attention"],
      ...["--vram-headroom=2", "--lowvram"],
    ]);
    // A CPU-only PyTorch still gets --cpu, and the profile's flags.
    expect(comfyArgs({ ...launch, extraArgs: "--fp32-vae" }, { cpu: true }).slice(-2)).toEqual([
      "--cpu",
      "--fp32-vae",
    ]);
    // Locked flags never reach ComfyUI, and a request with one is refused with what to do.
    expect(comfyArgs({ ...launch, extraArgs: "--port 9 --listen=0.0.0.0 --lowvram" })).toContain(
      "--lowvram",
    );
    expect(comfyArgs({ ...launch, extraArgs: "--port 9 --listen=0.0.0.0" })).not.toContain("9");
    const refused = ComfyLaunchBody.safeParse({ extraArgs: "--lowvram --listen=0.0.0.0" });
    expect(refused.success).toBe(false);
    expect(refused.error?.issues[0]?.message).toBe(
      "Blombo sets --listen itself: take it out of the startup flags.",
    );
    expect(ComfyLaunchBody.safeParse({ extraArgs: "--lowvram" }).success).toBe(true);
  });

  it("lists the flags a ComfyUI takes", () => {
    const cli = `parser.add_argument("--lowvram", action="store_true")\nparser.add_argument('--cuda-device', type=int)\n`;
    expect(flagsOf(cli)).toEqual(["--lowvram", "--cuda-device"]);
  });

  it("reads which flag a ComfyUI takes from its cli_args.py", () => {
    // Lines as ComfyUI 0.25, 0.24, 0.15 and a much older one have them.
    const reserve = `parser.add_argument("--reserve-vram", type=float, default=None, help="…")\n`;
    const headroom = `parser.add_argument("--vram-headroom", type=float, default=0, help="…")\n`;
    const dynamic = `parser.add_argument("--disable-dynamic-vram", action="store_true", help="…")\n`;
    expect(vramFlagOf(reserve + headroom + dynamic)).toBe("headroom");
    expect(vramFlagOf(reserve + dynamic)).toBe("none");
    expect(vramFlagOf(reserve)).toBe("reserve");
    expect(vramFlagOf(`parser.add_argument("--lowvram", action="store_true")\n`)).toBe("none");
    expect(vramFlagOf("")).toBe("none");
    // A help text that names the flag isn't the flag.
    expect(vramFlagOf(`${reserve}# see --vram-headroom in newer versions\n`)).toBe("reserve");
  });

  it("reads a profile saved before the launch options with the defaults", () => {
    const profile = Profile.parse({ id: "abc", name: "Old", createdAt: "2026-01-01T00:00:00Z" });
    expect(profile.launch).toEqual({
      attention: "default",
      triton: false,
      vramHeadroom: 1,
      extraArgs: "",
      off: [],
    });
  });

  it("keeps SageAttention a valid, pinned pip-only pack with a wheel per CUDA build", () => {
    expect(NodePack.parse(SAGE_PACK)).toEqual(SAGE_PACK);
    for (const build of [null, ...TORCH_BUILDS]) {
      const lines = pipLines(SAGE_PACK, build);
      for (const line of lines) expect(line).toMatch(/--hash=sha256:[0-9a-f]{64}/);
      expect(lines[0]).toContain(build ?? "cu128");
    }
  });
});
