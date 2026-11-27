/**
 * A job's own settings for one of its dataset parts, beside the job's Training tab: the same form
 * as a library dataset's (DatasetSettingsForm). A part still to copy in shows its dataset's
 * settings until one is changed here; from then on the job keeps its own copy (Use the dataset's
 * drops it again). New repeats rename the part's folder. Saves wait for each other, since a rename
 * changes the folder the next one goes to; the server tells every window (`training.job`).
 * Locked while the job runs or waits, since its config is written when it starts.
 */
import { api } from "@client/lib/api";
import { Button, SectionTitle, toast } from "@client/ui";
import type { DatasetSettings, JobPart, TrainingJob } from "@shared/training";
import { useRef, useState } from "react";
import { DatasetSettingsForm } from "./DatasetSettings";

export function JobPartSettings({
  job,
  part,
  lock,
}: {
  job: string;
  part: JobPart;
  /** Why it can't change now (the job runs, waits or is done), or null. */
  lock: string | null;
}) {
  const [draft, setDraft] = useState(part.settings);
  const [own, setOwn] = useState(part.own);
  const folder = useRef(part.folder);
  const timer = useRef<number | undefined>(undefined);
  const chain = useRef<Promise<unknown>>(Promise.resolve());

  /** Run `call` after the saves before it; take the part as the server answers. */
  const send = (call: () => Promise<TrainingJob>) => {
    chain.current = chain.current
      .then(call)
      .then((j) => {
        const now = j.parts.find((p) => p.name === part.name);
        if (now) folder.current = now.folder;
        return now;
      })
      .catch((e: Error) => toast(e.message, "error"));
    return chain.current as Promise<JobPart | undefined>;
  };

  const set = (patch: Partial<DatasetSettings>) => {
    const next = { ...draft, ...patch };
    setDraft(next);
    setOwn(true);
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(
      () => void send(() => api.setJobPartSettings(job, folder.current, next)),
      400,
    );
  };

  const reset = () => {
    window.clearTimeout(timer.current);
    void send(() => api.setJobPartSettings(job, folder.current, null)).then((now) => {
      if (!now) return;
      setDraft(now.settings);
      setOwn(now.own);
    });
  };

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-1">
        <SectionTitle
          icon="sliders"
          actions={
            own && part.dataset ? (
              <Button size="sm" variant="ghost" icon="undo" disabled={!!lock} onClick={reset}>
                Use the dataset's
              </Button>
            ) : null
          }
        >
          Part settings
        </SectionTitle>
        <span className="font-mono text-sm text-fg">{part.name}</span>
        <p className="text-2xs text-fg-3">
          {lock
            ? lock
            : own
              ? "This job's own settings; the dataset's stay as they are."
              : part.dataset
                ? `Settings from the dataset ${part.dataset}. A change here is for this job only.`
                : "The defaults. A change here is for this job only."}
        </p>
      </div>
      <DatasetSettingsForm settings={draft} images={part.images} disabled={!!lock} onChange={set} />
    </div>
  );
}
