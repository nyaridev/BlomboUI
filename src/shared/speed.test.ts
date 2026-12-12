import { describe, expect, it } from "vitest";
import { TORCH_BUILDS } from "./install.ts";
import { Profile } from "./profile.ts";
import { ComfyLaunch, launchArgs, SAGE_PACK, vramFlagOf } from "./speed.ts";
import { NodePack, pipLines } from "./workflow/packs.ts";

describe("launch options", () => {
  it("turns the attention and Triton choices into ComfyUI's flags", () => {
    expect(launchArgs(ComfyLaunch.parse({}))).toEqual([]);
    expect(launchArgs({ attention: "kitchen", triton: true, vramHeadroom: 2 })).toEqual([
      "--use-ck-attention",
      "--enable-triton-backend",
    ]);
    expect(launchArgs({ attention: "sage", triton: false, vramHeadroom: 0 })).toEqual([
      "--use-sage-attention",
    ]);
    expect(launchArgs({ attention: "flash", triton: false, vramHeadroom: 2 })).toEqual([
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
    expect(profile.launch).toEqual({ attention: "default", triton: false, vramHeadroom: 1 });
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
