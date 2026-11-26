/**
 * A job's Log tab (ADR-0023 §6): the end of its logs/log.txt and, while it trains, the lines the
 * trainer writes as they come (the `training-log` topic, followed only while this is open). The
 * server's answer ends where the live pieces start, so they're added on; a piece that doesn't
 * follow on (the view fell behind) reads the end again. It keeps to the bottom unless you
 * scroll up.
 */
import { api } from "@client/lib/api";
import { followTopic, useLive } from "@client/lib/live";
import { qk, queryClient, useTrainingLog } from "@client/lib/queries";
import { useSession } from "@client/lib/session";
import { Button, Notice, Spinner, toast } from "@client/ui";
import type { TrainingJob } from "@shared/training";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { logLines, MAX_LINES, trimLog } from "./logLines";

export function LogTab({ job }: { job: TrainingJob }) {
  useEffect(() => followTopic("training-log"), []);
  const profileId = useSession((s) => s.profileId);
  const log = useTrainingLog(job.name);
  const [text, setText] = useState("");
  const size = useRef<number | null>(null);

  // Each answer from the server starts the text over.
  useEffect(() => {
    if (!log.data) return;
    size.current = log.data.size;
    setText(log.data.text);
  }, [log.data]);

  useEffect(
    () =>
      useLive.subscribe((s, prev) => {
        const piece = s.trainingLog;
        if (!piece || piece === prev.trainingLog || piece.name !== job.name) return;
        if (size.current === null || piece.to <= size.current) return;
        if (piece.from === size.current) {
          size.current = piece.to;
          setText((t) => trimLog(t + piece.text));
        } else
          void queryClient.invalidateQueries({ queryKey: qk.trainingLog(profileId, job.name) });
      }),
    [job.name, profileId],
  );

  const lines = useMemo(() => logLines(text), [text]);
  const box = useRef<HTMLPreElement>(null);
  const atBottom = useRef(true);
  useLayoutEffect(() => {
    const el = box.current;
    if (el && atBottom.current && lines.length) el.scrollTop = el.scrollHeight;
  }, [lines]);

  if (log.isLoading)
    return (
      <div className="grid place-items-center py-16">
        <Spinner size={20} />
      </div>
    );
  if (log.error)
    return (
      <Notice tone="danger" title="Couldn't read the log">
        {log.error.message}
      </Notice>
    );

  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs text-fg-3">
          {lines.length >= MAX_LINES
            ? `The last ${MAX_LINES} lines of logs/log.txt`
            : "logs/log.txt: every start of this job, oldest first"}
        </span>
        <Button
          size="sm"
          variant="ghost"
          icon="folder-open"
          onClick={() =>
            void api
              .revealTrainingJob(job.name, "logs")
              .catch((e: Error) => toast(e.message, "error"))
          }
        >
          Open logs folder
        </Button>
      </div>
      {lines.length ? (
        <pre
          ref={box}
          onScroll={(e) => {
            const el = e.currentTarget;
            atBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24;
          }}
          className="scroll-quiet max-h-[60vh] min-h-48 overflow-auto rounded-lg bg-sunken p-3 font-mono text-2xs leading-relaxed whitespace-pre-wrap break-all text-fg-2"
        >
          {lines.join("\n")}
        </pre>
      ) : (
        <p className="rounded-lg bg-sunken p-3 text-xs text-fg-3">
          Nothing yet: the trainer's output lands here once the job starts.
        </p>
      )}
    </div>
  );
}
