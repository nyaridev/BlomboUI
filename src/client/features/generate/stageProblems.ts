/**
 * The problems that stop a run, for one stage's check: only when the stage is on (the first pass
 * when it isn't text to image), and only for units that are on. Generate's check before a run and
 * the red pass and unit tabs read the same answer.
 */
import {
  type StageProblem,
  type StageSettings,
  type StageStatus,
  sourceOn,
} from "@shared/workflow/stages";

export function blockingProblems(status: StageStatus, stages: StageSettings): StageProblem[] {
  if (status.stage === "source") return sourceOn(stages.source) ? status.problems : [];
  if (status.stage === "upscale") return [];
  const settings = stages[status.stage];
  if (!settings.enabled) return [];
  const units: Array<{ id: string; enabled: boolean }> = "units" in settings ? settings.units : [];
  return status.problems.filter((p) => !p.unit || units.some((u) => u.id === p.unit && u.enabled));
}
