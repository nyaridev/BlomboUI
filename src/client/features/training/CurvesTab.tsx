/**
 * A job's Curves tab (ADR-0023 §6): one LineChart per metric ai-toolkit logs (loss, learning
 * rate…), never two on one axis, with a smoothing slider (for the loss; a schedule isn't
 * smoothed) and a log scale switch, kept for the session. While the job trains, the curves are
 * read again as its progress messages come in, at most every few seconds.
 */
import { qk, queryClient, useTrainingCurves } from "@client/lib/queries";
import { useSession } from "@client/lib/session";
import { EmptyState, LineChart, Notice, Slider, Spinner, Switch } from "@client/ui";
import type { TrainingJob } from "@shared/training";
import { useEffect, useRef } from "react";
import { create } from "zustand";

const REFRESH_MS = 4000;
const LABELS: Record<string, string> = { "loss/loss": "Loss", learning_rate: "Learning rate" };
/** Schedules, drawn as they are. */
const UNSMOOTHED = new Set(["learning_rate"]);

// Diffusion loss swings with each step's noise level, so it takes more smoothing than
// TensorBoard's 0.6 to show the trend.
const useCurveSettings = create<{ smoothing: number; log: boolean }>(() => ({
  smoothing: 0.9,
  log: false,
}));

export function CurvesTab({ job }: { job: TrainingJob }) {
  const curves = useTrainingCurves(job.name);
  const profileId = useSession((s) => s.profileId);
  const smoothing = useCurveSettings((s) => s.smoothing);
  const log = useCurveSettings((s) => s.log);
  const step = job.progress?.step;
  const running = job.job.status === "running";

  const fetched = useRef(Date.now());
  useEffect(() => {
    if (!running || step === undefined || Date.now() - fetched.current < REFRESH_MS) return;
    fetched.current = Date.now();
    void queryClient.invalidateQueries({ queryKey: qk.trainingCurves(profileId, job.name) });
  }, [running, step, profileId, job.name]);

  if (curves.isLoading)
    return (
      <div className="grid place-items-center py-16">
        <Spinner size={20} />
      </div>
    );
  if (curves.error)
    return (
      <Notice tone="danger" title="Couldn't read the curves">
        {curves.error.message}
      </Notice>
    );
  const series = curves.data?.series ?? [];
  if (!series.length)
    return (
      <EmptyState
        icon="chart"
        title="No curves yet"
        text="The trainer logs the loss and the learning rate from its first step; they show up here (from logs/loss_log.db)."
      />
    );

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-6">
        <Slider
          value={smoothing}
          onChange={(v) => useCurveSettings.setState({ smoothing: v })}
          min={0}
          max={0.99}
          step={0.01}
          label="Smoothing"
          className="w-64 max-lg:w-full"
        />
        <label className="flex cursor-pointer items-center gap-2 text-sm text-fg-2">
          <Switch
            checked={log}
            onCheckedChange={(v) => useCurveSettings.setState({ log: v })}
            label="Log scale"
          />
          Log scale
        </label>
      </div>
      {series.map((s) => (
        <div key={s.key} className="card p-4">
          <LineChart
            points={s.points}
            title={LABELS[s.key] ?? s.key}
            smoothing={UNSMOOTHED.has(s.key) ? 0 : smoothing}
            log={log}
            height={s.key.startsWith("loss") ? 240 : 160}
          />
        </div>
      ))}
    </div>
  );
}
