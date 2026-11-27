/**
 * The Training tab (ADR-0023), last in the header, in two views: Jobs (the jobs in the
 * profile's training folders on the left, the picked one on the right, and New job) and
 * Datasets (the library in _datasets/, and the picked dataset's images and captions). Before
 * that it sends you to install the trainer (Settings → Training) and to pick a training folder.
 * Job changes come over the live bus (`training` topic) while the tab is open.
 */
import { router } from "@client/app/router";
import { useSettingsNav } from "@client/features/settings/nav";
import { Icon } from "@client/icons/Icon";
import { api } from "@client/lib/api";
import { cn } from "@client/lib/cn";
import { followTopic, useLive } from "@client/lib/live";
import {
  queryClient,
  useDatasetGroups,
  useTrainingDatasets,
  useTrainingOverview,
} from "@client/lib/queries";
import { useSession } from "@client/lib/session";
import { Button, EmptyState, Segmented, Spinner, toast } from "@client/ui";
import { arrangeDatasets, NO_GROUPS } from "@shared/datasetgroups";
import type { TrainingJob } from "@shared/training";
import { useEffect, useMemo, useState } from "react";
import { DatasetList } from "./DatasetList";
import { DatasetPanel } from "./DatasetPanel";
import { JobPanel, queuePlace, StatusBadge } from "./JobPanel";
import { NewJobDialog } from "./NewJobDialog";
import { type TrainingMode, useTrainingUi } from "./state";

const MODES = [
  { value: "jobs" as const, label: "Jobs" },
  { value: "datasets" as const, label: "Datasets" },
];

function openSettings(page: "training" | "files"): void {
  const profileId = useSession.getState().profileId;
  useSettingsNav.getState().go(page);
  if (profileId)
    void router.navigate({ to: "/p/$profileId/$view", params: { profileId, view: "settings" } });
}

export function TrainingView() {
  useEffect(() => followTopic("training"), []);
  const overview = useTrainingOverview();
  const live = useLive((s) => s.trainingJobs);
  const picked = useTrainingUi((s) => s.job);
  const setPicked = useTrainingUi((s) => s.setJob);
  const [creating, setCreating] = useState(false);
  const [cloning, setCloning] = useState<TrainingJob | null>(null);
  const [adding, setAdding] = useState(false);
  const mode = useTrainingUi((s) => s.mode);
  const setMode = useTrainingUi((s) => s.setMode);
  const datasets = useTrainingDatasets().data ?? [];
  const pickedDataset = useTrainingUi((s) => s.dataset);
  const setPickedDataset = useTrainingUi((s) => s.setDataset);
  const groups = useDatasetGroups().data;
  // With none picked, the list's top dataset (its groups and order), not the first by name.
  const firstShown = useMemo(() => {
    for (const r of arrangeDatasets(groups ?? NO_GROUPS, datasets))
      if (r.kind === "dataset" && r.dataset) return r.name;
    return null;
  }, [groups, datasets]);
  const dataset =
    datasets.find((d) => d.name === pickedDataset) ??
    datasets.find((d) => d.name === firstShown) ??
    null;
  // The one shown by default becomes the picked one, so moving datasets around never switches it;
  // only once the groups are in, so it's the list's top one and not the first by name.
  useEffect(() => {
    if (groups && dataset && dataset.name !== pickedDataset) setPickedDataset(dataset.name);
  }, [groups, dataset, pickedDataset, setPickedDataset]);

  const jobs = useMemo(
    () => (overview.data?.jobs ?? []).map((j) => live[j.name] ?? j),
    [overview.data, live],
  );
  const job = jobs.find((j) => j.name === picked) ?? jobs[0] ?? null;
  const queue = overview.data?.queue ?? [];
  const placeOf = (name: string) => (queue.includes(name) ? queue.indexOf(name) + 1 : null);

  if (overview.isLoading)
    return (
      <div className="grid h-full place-items-center">
        <Spinner size={20} />
      </div>
    );
  const data = overview.data;
  if (!data?.trainerInstalled)
    return (
      <div className="grid h-full place-items-center">
        <EmptyState
          icon="activity"
          title="Install the trainer to train LoRAs"
          text="Blombo trains LoRAs with ai-toolkit. Install it once from Settings → Training; it needs an NVIDIA GPU."
          action={
            <Button variant="primary" icon="download" onClick={() => openSettings("training")}>
              Set up training
            </Button>
          }
        />
      </div>
    );
  if (!data.folders.length)
    return (
      <div className="grid h-full place-items-center">
        <EmptyState
          icon="folder"
          title="Pick a training folder"
          text={
            <>
              Each training job gets a folder there, named after it. Blombo suggests{" "}
              <span className="font-mono">{data.suggestedFolder}</span>.
            </>
          }
          action={
            <div className="flex gap-2">
              <Button
                variant="primary"
                icon="folder-plus"
                loading={adding}
                onClick={() => {
                  setAdding(true);
                  void api
                    .addTrainingFolder()
                    .then(() => queryClient.invalidateQueries({ queryKey: ["training"] }))
                    .catch((e: Error) => toast(e.message, "error"))
                    .finally(() => setAdding(false));
                }}
              >
                Use this folder
              </Button>
              <Button variant="ghost" onClick={() => openSettings("files")}>
                Pick another
              </Button>
            </div>
          }
        />
      </div>
    );

  return (
    <div className="flex h-full min-h-0 max-lg:flex-col">
      <aside className="flex w-72 shrink-0 flex-col gap-2 border-r border-line p-3 max-lg:w-full max-lg:border-r-0 max-lg:border-b">
        <Segmented<TrainingMode>
          options={MODES}
          value={mode}
          onChange={setMode}
          label="Training views"
          full
        />
        {mode === "datasets" ? (
          <DatasetList
            datasets={datasets}
            picked={dataset?.name ?? null}
            onPick={setPickedDataset}
          />
        ) : (
          <>
            <div className="flex items-center gap-2">
              <Button
                variant="primary"
                icon="plus"
                className="flex-1"
                onClick={() => setCreating(true)}
              >
                New job
              </Button>
              <Button
                variant="ghost"
                icon="folder-open"
                onClick={() =>
                  void api.revealTraining().catch((e: Error) => toast(e.message, "error"))
                }
              >
                Open folder
              </Button>
            </div>
            <ul className="flex min-h-0 flex-col gap-0.5 overflow-auto">
              {jobs.map((j) => (
                <li key={j.name}>
                  <button
                    type="button"
                    onClick={() => setPicked(j.name)}
                    aria-current={j.name === job?.name ? "true" : undefined}
                    className={cn(
                      "focus-ring flex w-full items-center gap-2.5 rounded-md px-2 py-2 text-left",
                      j.name === job?.name ? "bg-field" : "hover:bg-field/60",
                    )}
                  >
                    {data.covers[j.name] ? (
                      <img
                        src={data.covers[j.name]}
                        alt=""
                        loading="lazy"
                        className="size-10 shrink-0 rounded-sm bg-sunken object-cover"
                      />
                    ) : (
                      <span className="grid size-10 shrink-0 place-items-center rounded-sm bg-sunken text-fg-4">
                        <Icon name="activity" size={16} />
                      </span>
                    )}
                    <span className="flex min-w-0 flex-1 flex-col gap-1">
                      <span className="flex items-center gap-2">
                        <span className="min-w-0 flex-1 truncate font-mono text-sm text-fg">
                          {j.name}
                        </span>
                        <StatusBadge status={j.job.status} />
                      </span>
                      {j.progress && j.job.status === "running" ? (
                        <span className="font-mono text-2xs text-fg-3 tabular">
                          {j.progress.step} / {j.progress.totalSteps}
                        </span>
                      ) : j.job.status === "queued" && placeOf(j.name) ? (
                        <span className="text-2xs text-fg-3">
                          {queuePlace(placeOf(j.name) ?? 0)}
                        </span>
                      ) : null}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          </>
        )}
      </aside>
      <main className="min-h-0 flex-1 overflow-auto p-6 max-lg:p-4">
        {mode === "datasets" ? (
          dataset ? (
            <DatasetPanel
              key={dataset.name}
              name={dataset.name}
              onDeleted={() => setPickedDataset(null)}
            />
          ) : (
            <div className="grid h-full place-items-center">
              <EmptyState
                icon="image"
                title="No datasets yet"
                text="A dataset is a folder of images with a .txt caption each, in your training folder's _datasets/. New jobs copy the ones they use when they first start."
              />
            </div>
          )
        ) : job ? (
          <JobPanel
            key={job.name}
            job={job}
            preset={data.presets.find((p) => p.id === job.job.preset)}
            concept={data.concepts.find((c) => c.id === job.job.concept)}
            place={placeOf(job.name)}
            onClone={() => setCloning(job)}
            onDeleted={() => setPicked(null)}
          />
        ) : (
          <div className="grid h-full place-items-center">
            <EmptyState
              icon="activity"
              title="No training jobs yet"
              text="A job is a folder in your training folder: its logs, the trained LoRAs and its own copy of the dataset."
              action={
                <Button variant="primary" icon="plus" onClick={() => setCreating(true)}>
                  New job
                </Button>
              }
            />
          </div>
        )}
      </main>
      <NewJobDialog
        open={creating}
        onClose={() => setCreating(false)}
        presets={data.presets}
        concepts={data.concepts}
        datasets={datasets}
        onCreated={(j) => setPicked(j.name)}
      />
      {cloning ? (
        <NewJobDialog
          key={cloning.name}
          open
          onClose={() => setCloning(null)}
          presets={data.presets}
          concepts={data.concepts}
          datasets={datasets}
          onCreated={(j) => setPicked(j.name)}
          cloneFrom={cloning}
          taken={jobs.map((j) => j.name)}
        />
      ) : null}
    </div>
  );
}
