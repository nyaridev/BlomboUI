/**
 * LoRA training (ADR-0023). BlomboUI installs a pinned ai-toolkit into
 * runtime/trainers/ai-toolkit/<version>-<short commit>/ and runs its trainer; these are the
 * shapes the install crosses the wire with. The server runs the steps and reports this state
 * on the live bus (`install` topic, `trainer.install`); the UI only shows it.
 */
import { z } from "zod";

export const TRAINER_INSTALL_STEPS = [
  "tools",
  "python",
  "source",
  "torch",
  "requirements",
  "extras",
  "verify",
] as const;
export type TrainerInstallStepId = (typeof TRAINER_INSTALL_STEPS)[number];

export const TRAINER_INSTALL_STEP_LABELS: Record<TrainerInstallStepId, string> = {
  tools: "Download the installer tool (uv)",
  python: "Set up Python",
  source: "Download ai-toolkit",
  torch: "Install PyTorch",
  requirements: "Install ai-toolkit's packages",
  extras: "Install the Windows extras (Triton, TorchCodec)",
  verify: "Check the install",
};

/** PyTorch CUDA builds ai-toolkit's pinned torch comes in; "auto" asks the NVIDIA driver. */
export const CUDA_BUILDS = ["cu130", "cu126"] as const;
export type CudaBuild = (typeof CUDA_BUILDS)[number];

export const TrainerInstallBody = z.object({
  build: z.enum(["auto", ...CUDA_BUILDS]).default("auto"),
});
export type TrainerInstallBody = z.input<typeof TrainerInstallBody>;

export const TrainerInstallStep = z.object({
  id: z.enum(TRAINER_INSTALL_STEPS),
  state: z.enum(["pending", "active", "done", "error", "skipped"]),
  /** 0–1 when the step knows how far it is (downloads), else null. */
  progress: z.number().nullable(),
  detail: z.string().nullable(),
});
export type TrainerInstallStep = z.infer<typeof TrainerInstallStep>;

export const TrainerInstallState = z.object({
  state: z.enum(["idle", "running", "done", "error", "cancelled"]),
  /** The install folder's name ("0.13.43-73c84b0"), once started. */
  folder: z.string().nullable(),
  build: z.enum(CUDA_BUILDS).nullable(),
  steps: z.array(TrainerInstallStep),
  startedAt: z.number().nullable(),
  finishedAt: z.number().nullable(),
  /** What went wrong and what to do next. */
  error: z.string().nullable(),
  /** The last lines the tools printed. */
  log: z.array(z.string()),
});
export type TrainerInstallState = z.infer<typeof TrainerInstallState>;

export function idleTrainerInstall(): TrainerInstallState {
  return {
    state: "idle",
    folder: null,
    build: null,
    steps: TRAINER_INSTALL_STEPS.map((id) => ({
      id,
      state: "pending",
      progress: null,
      detail: null,
    })),
    startedAt: null,
    finishedAt: null,
    error: null,
    log: [],
  };
}

/** What the installer writes once an install is checked: <install>/blombo/install.json. */
export const TrainerInstallInfo = z.object({
  version: z.string(),
  commit: z.string(),
  torch: z.string().nullable(),
  build: z.enum(CUDA_BUILDS),
  installedAt: z.string(),
});
export type TrainerInstallInfo = z.infer<typeof TrainerInstallInfo>;

/** One folder under runtime/trainers/ai-toolkit/. */
export const TrainerInstall = z.object({
  folder: z.string(),
  /** Null while unfinished (an install that stopped part way). */
  info: TrainerInstallInfo.nullable(),
  /** This is the version BlomboUI is pinned to (the one jobs run on). */
  current: z.boolean(),
});
export type TrainerInstall = z.infer<typeof TrainerInstall>;

export const TrainerStatus = z.object({
  /** The ai-toolkit version and commit this BlomboUI is pinned to. */
  pin: z.object({ version: z.string(), commit: z.string(), folder: z.string() }),
  installs: z.array(TrainerInstall),
  install: TrainerInstallState,
});
export type TrainerStatus = z.infer<typeof TrainerStatus>;
