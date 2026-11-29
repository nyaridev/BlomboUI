/**
 * A job's own settings for one of its dataset parts, beside the job's Training tab: the same form
 * as a library dataset's (DatasetSettingsForm). A part still to copy in shows its dataset's
 * settings until one is changed here; from then on the job keeps its own copy. New repeats rename
 * the part's folder. Saves wait for each other, since a rename
 * changes the folder the next one goes to; the server tells every window (`training.job`), and
 * does when the part's dataset changes, so the form takes the server's copy whenever none of its
 * own changes wait to be saved.
 * Locked while the job runs or waits, since its config is written when it starts.
 */
import { api } from "@client/lib/api";
import { SectionTitle, toast } from "@client/ui";
import type { DatasetSettings, JobPart, TrainingJob } from "@shared/training";
import { useEffect, useRef, useState } from "react";
import { DatasetSettingsForm } from "./DatasetSettings";

export function JobPartSettings({
  job,
  part,
  lock,
  captionDropout,
}: {
  job: string;
  part: JobPart;
  /** The job type's caption dropout, a part without its own takes. */
  captionDropout?: number;
  /** Why it can't change now (the job runs, waits or is done), or null. */
  lock: string | null;
}) {
  const [draft, setDraft] = useState(part.settings);
  // The draft as last set, for a change that comes before the render of the one before it.
  const latest = useRef(draft);
  latest.current = draft;
  const folder = useRef(part.folder);
  const timer = useRef<number | undefined>(undefined);
  const chain = useRef<Promise<unknown>>(Promise.resolve());
  /** Saves waiting for their turn or the server. */
  const saving = useRef(0);
  // The server's copy, by value: a new object for the same settings changes nothing.
  const server = JSON.stringify(part.settings);
  useEffect(() => {
    if (timer.current === undefined && saving.current === 0) setDraft(JSON.parse(server));
  }, [server]);

  /** Run `call` after the saves before it; take the part as the server answers. */
  const send = (call: () => Promise<TrainingJob>) => {
    saving.current++;
    chain.current = chain.current
      .then(call)
      .then((j) => {
        const now = j.parts.find((p) => p.name === part.name);
        if (now) folder.current = now.folder;
        return now;
      })
      .catch((e: Error) => toast(e.message, "error"))
      .finally(() => saving.current--);
    return chain.current as Promise<JobPart | undefined>;
  };

  const set = (patch: Partial<DatasetSettings>) => {
    const next = { ...latest.current, ...patch };
    latest.current = next;
    setDraft(next);
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => {
      timer.current = undefined;
      void send(() => api.setJobPartSettings(job, folder.current, next));
    }, 400);
  };

  return (
    <div className="flex flex-col gap-4" title={lock ?? undefined}>
      <div className="flex flex-col gap-1">
        <SectionTitle icon="sliders">Dataset settings</SectionTitle>
        <span className="font-mono text-sm text-fg">{part.name}</span>
      </div>
      <DatasetSettingsForm
        settings={draft}
        images={part.images}
        base={part.base}
        copiedIn={part.dataset === null}
        disabled={!!lock}
        captionDropout={captionDropout}
        onChange={set}
      />
    </div>
  );
}
