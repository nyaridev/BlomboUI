/**
 * How Blombo starts a ComfyUI it runs (a managed slot or your own folder): which attention it
 * uses, whether Comfy Kitchen's Triton kernels are on, how much VRAM it keeps free, and the
 * profile's own startup flags (`comfyArgs` builds the command line). Saved on the profile
 * (`profile.launch`); changing it restarts that ComfyUI. SageAttention isn't part of a
 * slot, so it's a pip-only pack the custom node installer can add (`SAGE_PACK`, pinned wheels).
 */
import { z } from "zod";
import type { NodePack } from "./workflow/packs.ts";

export const ATTENTIONS = ["default", "kitchen", "sage", "flash"] as const;
export type Attention = (typeof ATTENTIONS)[number];

export const ATTENTION_LABELS: Record<Attention, string> = {
  default: "PyTorch (default)",
  kitchen: "Comfy Kitchen",
  sage: "SageAttention",
  flash: "FlashAttention",
};

/** The Python module each one needs in the slot (PyTorch's is always there). */
export const ATTENTION_MODULES: Record<Attention, string | null> = {
  default: null,
  kitchen: "comfy_kitchen",
  sage: "sageattention",
  flash: "flash_attn",
};

/** The VRAM headroom choices in GB; 0 is ComfyUI's own (a few hundred MB). */
export const VRAM_HEADROOMS = [0, 1, 2, 3, 4] as const;

/**
 * How a ComfyUI keeps VRAM free, read from its flags (`vramFlagOf`). `headroom`: dynamic VRAM's
 * `--vram-headroom` (0.25 and newer). `reserve`: `--reserve-vram`, which the model loader before
 * dynamic VRAM honors (older than 0.16). `none`: dynamic VRAM from 0.16 to 0.24 ignores
 * --reserve-vram and has no other flag for it, and a ComfyUI older than both flags has neither.
 */
export const VRAM_FLAGS = ["headroom", "reserve", "none"] as const;
export type VramFlag = (typeof VRAM_FLAGS)[number];

/**
 * Which of those a ComfyUI takes, from its `comfy/cli_args.py` (an older one refuses to start on a
 * flag it doesn't know).
 * shortcut: a ComfyUI 0.25+ without dynamic VRAM (not NVIDIA, WSL, PyTorch before 2.8) ignores
 * --vram-headroom and keeps its own margin; pass --reserve-vram there if one needs it.
 */
export function vramFlagOf(cliArgs: string): VramFlag {
  const has = (flag: string) => new RegExp(`add_argument\\(\\s*["']${flag}["']`).test(cliArgs);
  if (has("--vram-headroom")) return "headroom";
  if (has("--disable-dynamic-vram")) return "none";
  return has("--reserve-vram") ? "reserve" : "none";
}

export const ComfyLaunch = z.object({
  attention: z.enum(ATTENTIONS).default("default"),
  /** Comfy Kitchen's Triton kernels (`--enable-triton-backend`); needs triton in the slot. */
  triton: z.boolean().default(false),
  /**
   * GB of VRAM that ComfyUI's dynamic VRAM keeps free, other apps' use counted
   * (`--vram-headroom`). With its own thin margin, runs with new prompts or sizes work within a few
   * hundred MB of Windows' VRAM budget and step up to twice as slow; 1 GB kept an Ideogram 4.6 batch on a 16 GB card at
   * its first run's speed, also with 3 GB taken by another app halfway through.
   */
  vramHeadroom: z.number().min(0).max(16).default(1),
  /** The profile's own startup flags, as typed (`splitArgs`); they win over Blombo's. */
  extraArgs: z.string().max(4000).default(""),
  /** `DEFAULT_FLAGS` the profile turned off. */
  off: z.array(z.string()).default([]),
});
export type ComfyLaunch = z.infer<typeof ComfyLaunch>;

/** Flags Blombo passes by default that a profile can turn off, and why each is there. */
export const DEFAULT_FLAGS = [
  {
    flag: "--disable-auto-launch",
    values: [],
    why: "Keeps ComfyUI from opening a browser tab every time it starts.",
  },
  { flag: "--preview-method", values: ["auto"], why: "Live previews while a run samples." },
  {
    flag: "--max-upload-size",
    values: ["2048"],
    why: "Lets a long video upload the video so far (ComfyUI's own limit is 100 MB).",
  },
] as const;

/** Flags only Blombo sets: it picks the port, connects at 127.0.0.1 and indexes the outputs. */
export const LOCKED_FLAGS = ["--listen", "--port", "--output-directory"] as const;

/** Startup flags as a command line has them: spaces split, "double" or 'single' quotes keep. */
export function splitArgs(text: string): string[] {
  return [...text.matchAll(/"([^"]*)"|'([^']*)'|(\S+)/g)].map((m) => m[1] ?? m[2] ?? m[3] ?? "");
}

/** The flag a token names (`--port=8188` → `--port`), or null for a value. */
export function flagName(token: string): string | null {
  return /^--?[A-Za-z]/.test(token) ? (token.split("=")[0] ?? token) : null;
}

/** Tokens grouped as flag + its values; values before any flag stay a group of their own. */
function groupArgs(tokens: readonly string[]): string[][] {
  const out: string[][] = [];
  for (const token of tokens) {
    const last = out.at(-1);
    if (flagName(token) || !last) out.push([token]);
    else last.push(token);
  }
  return out;
}

const isAttention = (flag: string | null) => !!flag && /^--use-[a-z-]*attention$/.test(flag);

/** The first locked flag in a profile's own flags, or null. */
export function lockedFlagIn(extraArgs: string): string | null {
  for (const token of splitArgs(extraArgs)) {
    const name = flagName(token);
    if (name && (LOCKED_FLAGS as readonly string[]).includes(name)) return name;
  }
  return null;
}

/** The launch options as a request sends them: a locked flag is refused with what to do. */
export const ComfyLaunchBody = ComfyLaunch.superRefine((launch, ctx) => {
  const locked = lockedFlagIn(launch.extraArgs);
  if (locked)
    ctx.addIssue({
      code: "custom",
      path: ["extraArgs"],
      message: `Blombo sets ${locked} itself: take it out of the startup flags.`,
    });
});

/**
 * ComfyUI's whole command line after `main.py`: the flags Blombo needs (`fixed`: address, port,
 * model and output folders), the defaults the profile kept, the choices above (or `--cpu` for a
 * CPU-only PyTorch), then the profile's own flags. One of those replaces Blombo's flag of the same
 * name, and any attention flag replaces Blombo's attention, since ComfyUI takes only one; locked
 * flags in them are dropped.
 */
export function comfyArgs(
  launch: ComfyLaunch,
  {
    fixed = [],
    vram = "none",
    cpu = false,
  }: { fixed?: string[][]; vram?: VramFlag; cpu?: boolean } = {},
): string[] {
  const locked: readonly string[] = LOCKED_FLAGS;
  const own = groupArgs(splitArgs(launch.extraArgs)).filter(
    (g) => !locked.includes(flagName(g[0] ?? "") ?? ""),
  );
  const named = new Set(own.map((g) => flagName(g[0] ?? "")));
  const ownAttention = [...named].some(isAttention);
  const blombo = [
    ...DEFAULT_FLAGS.filter((d) => !launch.off.includes(d.flag)).map((d) => [d.flag, ...d.values]),
    ...groupArgs(cpu ? ["--cpu"] : launchArgs(launch, { vram })),
  ].filter((g) => !named.has(g[0] ?? "") && !(ownAttention && isAttention(g[0] ?? null)));
  return [...fixed, ...blombo, ...own].flat();
}

/** Every flag a ComfyUI takes, from its `comfy/cli_args.py` (a flag it doesn't know stops it). */
export function flagsOf(cliArgs: string): string[] {
  return [...cliArgs.matchAll(/add_argument\(\s*["'](--?[\w-]+)["']/g)].map((m) => m[1] ?? "");
}

/** ComfyUI's flags for these choices. `vram`: how this ComfyUI keeps VRAM free (`vramFlagOf`). */
export function launchArgs(
  launch: ComfyLaunch,
  { vram = "none" }: { vram?: VramFlag } = {},
): string[] {
  const free = launch.vramHeadroom > 0 && vram !== "none";
  const flag: Record<Attention, string | null> = {
    default: null,
    kitchen: "--use-ck-attention",
    sage: "--use-sage-attention",
    flash: "--use-flash-attention",
  };
  const attention = flag[launch.attention];
  return [
    ...(attention ? [attention] : []),
    ...(launch.triton ? ["--enable-triton-backend"] : []),
    ...(free
      ? [vram === "headroom" ? "--vram-headroom" : "--reserve-vram", String(launch.vramHeadroom)]
      : []),
  ];
}

/** Which of the modules above (and triton) the slot's Python can import (`GET /api/comfy/speed`). */
export const SpeedInfo = z.object({
  /** False for a ComfyUI Blombo doesn't start (an address): nothing here applies. */
  managed: z.boolean(),
  modules: z.record(z.string(), z.boolean()),
  /** How it keeps VRAM free (Settings → Free VRAM); null when Blombo couldn't read it. */
  vram: z.enum(VRAM_FLAGS).nullable(),
  /** The flags it takes (`flagsOf`), to warn about a typo before it restarts; null when unread. */
  flags: z.array(z.string()).nullable(),
});
export type SpeedInfo = z.infer<typeof SpeedInfo>;

const TRITON =
  "triton-windows==3.7.1.post27 --hash=sha256:01ede775b102c91acc89fc6946b946451f966cb64856c650d244d37ea3bbdee5 --hash=sha256:b739bd7d39f919280294d8af172a90aa2f17a4377bfbca2ea30a8afae61d5eaa --hash=sha256:f5406230d7dbf6965bc4051fcad27b81c39ba4a4bfde06f494dd7ff4eb325a9e --hash=sha256:e8ed215c02afc85a81f0097196f8bebdf6f68085f1bc0fe8771b9a74783f15ab --hash=sha256:b4b581bc56ea75321c404f0ef9f08aff0369cd05c4e5811a57c86bfe4e532938";

/**
 * SageAttention for Windows (woct0rdho's builds) with the Triton it needs, pinned by hash: one
 * wheel per CUDA build, PyTorch 2.10 and newer, any Python 3.10+ (abi3); triton-windows 3.7 goes
 * with PyTorch 2.11. `ref` is the release tag's commit.
 * shortcut: Windows only; add Linux wheels when a slot runs there.
 */
export const SAGE_PACK: NodePack = {
  name: "SageAttention",
  url: "https://github.com/woct0rdho/SageAttention",
  ref: "93128b972683e52cd382c6731c1f09505e7524b5",
  nodes: [],
  pip: [
    "sageattention @ https://github.com/woct0rdho/SageAttention/releases/download/v2.2.0-windows.post6/sageattention-2.2.0%2Bcu128torch2.10.0andhigher.post6-cp310-abi3-win_amd64.whl --hash=sha256:103e06df49486daa87c3338bf2490ada2b074da1422f2b90566a8f2f81a6b76e",
    TRITON,
  ],
  pipFor: {
    cu130: [
      "sageattention @ https://github.com/woct0rdho/SageAttention/releases/download/v2.2.0-windows.post6/sageattention-2.2.0%2Bcu130torch2.10.0andhigher.post6-cp310-abi3-win_amd64.whl --hash=sha256:1635283f5c01ec3cda58a784d0d7eabbcaffaf9511d1b263db4750e1ed7958bb",
      TRITON,
    ],
  },
};
