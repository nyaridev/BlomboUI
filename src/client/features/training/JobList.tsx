/**
 * The Jobs view's list in its fixed groups, only those with jobs (jobFacts' jobGroups: the one
 * training, then Waiting, Not started, Failed, Stopped and Done, each newest first; the named
 * ones fold away like the dataset list's groups; a search box on top, like the dataset list's,
 * matches job and group names and opens folded groups while it's on): each row its cover, name, status, the steps it
 * trains (and what they come to in epochs, or how far a run got) and when it was made. Right-click a
 * row for Start / Continue, Restart or Stop, Open folder, Clone and Delete. Delete's question is
 * DeleteJobDialog, which the job panel's menu opens too.
 */
import { Icon } from "@client/icons/Icon";
import { api } from "@client/lib/api";
import { cn } from "@client/lib/cn";
import { queryClient } from "@client/lib/queries";
import { Button, Dialog, type MenuEntry, openContextMenu, TextField, toast } from "@client/ui";
import type { TrainingJob } from "@shared/training";
import { Fragment, useState } from "react";
import { GroupHeader } from "./GroupHeader";
import { queuePlace, revealJob, StatusBadge } from "./JobPanel";
import { type JobGroup, jobDate, lengthText } from "./jobFacts";
import { canRestart, RestartJobDialog } from "./RestartJobDialog";
import { StopJobDialog, stopJob, stopNeedsQuestion } from "./StopJobDialog";
import { useTrainingUi } from "./state";

const act = (run: () => Promise<unknown>) =>
  run()
    .then(() => queryClient.invalidateQueries({ queryKey: ["training"] }))
    .catch((e: Error) => toast(e.message, "error"));

export function JobList({
  groups,
  picked,
  covers,
  placeOf,
  onPick,
  onClone,
  onDelete,
}: {
  groups: JobGroup[];
  picked: string | null;
  covers: Record<string, string>;
  placeOf: (name: string) => number | null;
  onPick: (name: string) => void;
  onClone: (job: TrainingJob) => void;
  onDelete: (job: TrainingJob) => void;
}) {
  const collapsed = useTrainingUi((s) => s.collapsed);
  const toggleGroup = useTrainingUi((s) => s.toggleGroup);
  const [stopping, setStopping] = useState<TrainingJob | null>(null);
  const [restarting, setRestarting] = useState<TrainingJob | null>(null);
  const [query, setQuery] = useState("");
  const q = query.trim().toLowerCase();
  // A group whose name matches keeps all its jobs; a group with none left is hidden.
  const shown = groups
    .map((g) => ({
      ...g,
      jobs:
        !q || g.label?.toLowerCase().includes(q)
          ? g.jobs
          : g.jobs.filter((j) => j.name.toLowerCase().includes(q)),
    }))
    .filter((g) => g.jobs.length);
  const folded = (g: JobGroup) => !q && collapsed[`jobs:${g.id}`];
  const menu = (j: TrainingJob): MenuEntry[] => {
    const { status } = j.job;
    const held = status === "running" || status === "queued";
    const images = j.parts.reduce((n, part) => n + part.images, 0);
    const run: MenuEntry[] = held
      ? [
          {
            id: "stop",
            label: stopNeedsQuestion(j) ? "Stop…" : "Stop",
            icon: "stop",
            onSelect: () => (stopNeedsQuestion(j) ? setStopping(j) : void stopJob(j)),
          },
        ]
      : status === "done"
        ? []
        : [
            {
              id: "start",
              label: j.job.startedAt ? "Continue training" : "Start training",
              icon: "play",
              disabled: images === 0,
              hint: images === 0 ? "It has no images" : undefined,
              onSelect: () => void act(() => api.startTrainingJob(j.name)),
            },
            ...(canRestart(j)
              ? [
                  {
                    id: "restart",
                    label: "Restart training…",
                    icon: "refresh",
                    disabled: images === 0,
                    hint: images === 0 ? "It has no images" : undefined,
                    onSelect: () => setRestarting(j),
                  } satisfies MenuEntry,
                ]
              : []),
          ];
    return [
      ...run,
      ...(run.length ? [{ id: "sep-1", type: "separator" } as const] : []),
      {
        id: "folder",
        label: "Open folder",
        icon: "folder-open",
        onSelect: () => revealJob(j.name, "job"),
      },
      { id: "clone", label: "Clone…", icon: "duplicate", onSelect: () => onClone(j) },
      { id: "sep-2", type: "separator" },
      {
        id: "delete",
        label: "Delete…",
        icon: "trash",
        tone: "danger",
        disabled: held,
        hint: held ? "Stop it first" : undefined,
        onSelect: () => onDelete(j),
      },
    ];
  };

  return (
    <>
      {groups.length ? (
        <TextField
          icon="search"
          size="sm"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onClear={() => setQuery("")}
          placeholder="Search jobs"
          aria-label="Search jobs"
          className="shrink-0"
        />
      ) : null}
      {/* Room around the rows, so the picked row's focus outline isn't cut off by the scrolling. */}
      <ul className="scroll-quiet -m-1 flex min-h-0 flex-col gap-1.5 overflow-x-hidden overflow-y-auto p-1">
        {shown.map((g) => (
          <Fragment key={g.id}>
            {g.label ? (
              <li className="pt-2">
                <GroupHeader
                  name={g.label}
                  open={!folded(g)}
                  onToggle={() => toggleGroup(`jobs:${g.id}`)}
                />
              </li>
            ) : null}
            {(folded(g) ? [] : g.jobs).map((j) => {
              const { status } = j.job;
              const p = j.progress;
              const place = status === "queued" ? placeOf(j.name) : null;
              return (
                <li key={j.name}>
                  <button
                    type="button"
                    onClick={() => onPick(j.name)}
                    onContextMenu={(e) => openContextMenu(e, menu(j))}
                    aria-current={j.name === picked ? "true" : undefined}
                    className={cn(
                      "focus-ring flex w-full items-center gap-2.5 rounded-md px-2 py-2.5 text-left",
                      j.name === picked ? "bg-field" : "hover:bg-field/60",
                    )}
                  >
                    {covers[j.name] ? (
                      <img
                        src={covers[j.name]}
                        alt=""
                        loading="lazy"
                        className="size-10 shrink-0 rounded-sm bg-sunken object-cover"
                      />
                    ) : (
                      <span className="grid size-10 shrink-0 place-items-center rounded-sm bg-sunken text-fg-4">
                        <Icon name="activity" size={16} />
                      </span>
                    )}
                    <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                      <span className="flex items-center gap-2">
                        <span className="min-w-0 flex-1 truncate font-mono text-sm text-fg">
                          {j.name}
                        </span>
                        <StatusBadge status={status} />
                      </span>
                      <span className="truncate text-2xs text-fg-3 tabular">
                        {place
                          ? queuePlace(place)
                          : // How far a run got while it runs (or just stopped), else what it trains.
                            p && status !== "draft" && status !== "done"
                            ? `${p.step} / ${p.totalSteps} steps`
                            : lengthText(j)}
                      </span>
                      <span className="truncate text-2xs text-fg-4 tabular">
                        {jobDate(j.job.createdAt)}
                      </span>
                    </span>
                  </button>
                </li>
              );
            })}
          </Fragment>
        ))}
        {q && !shown.length ? (
          <li className="px-2 py-6 text-center text-xs text-fg-3">
            No job or group matches "{query.trim()}".
          </li>
        ) : null}
      </ul>
      <StopJobDialog job={stopping} onClose={() => setStopping(null)} />
      <RestartJobDialog job={restarting} onClose={() => setRestarting(null)} />
    </>
  );
}

/** "Delete <job>?": its whole folder moves to the profile's trash. */
export function DeleteJobDialog({
  job,
  onClose,
  onDeleted,
}: {
  job: TrainingJob | null;
  onClose: () => void;
  onDeleted: (job: TrainingJob) => void;
}) {
  const [busy, setBusy] = useState(false);
  const remove = async (j: TrainingJob) => {
    setBusy(true);
    try {
      await api.deleteTrainingJob(j.name);
      await queryClient.invalidateQueries({ queryKey: ["training"] });
      onClose();
      onDeleted(j);
    } catch (e) {
      toast((e as Error).message, "error");
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog
      open={job !== null}
      onOpenChange={(o) => !o && onClose()}
      title={`Delete ${job?.name ?? "job"}?`}
      width={460}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button
            variant="danger"
            icon="trash"
            loading={busy}
            onClick={() => job && void remove(job)}
          >
            Move to trash
          </Button>
        </>
      }
    >
      <p className="text-sm text-fg-2">
        Its whole folder (LoRAs, samples, logs and its copy of the dataset) moves to the profile's
        trash. Empty the trash yourself to free the space.
      </p>
    </Dialog>
  );
}
