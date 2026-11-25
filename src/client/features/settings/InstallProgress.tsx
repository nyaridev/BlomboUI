/**
 * An install's progress (ComfyUI slots, the LoRA trainer): its steps with a bar on the active
 * one, the problem when it stopped, Stop while it runs, and the tools' output behind a toggle.
 * The installers' states come over the live bus, so this only shows them.
 */
import { Icon, type IconName } from "@client/icons/Icon";
import { cn } from "@client/lib/cn";
import { Badge, Button, Panel, ProgressBar, Spinner } from "@client/ui";
import { useState } from "react";

export interface InstallProgressStep {
  id: string;
  label: string;
  state: "pending" | "active" | "done" | "error" | "skipped";
  progress: number | null;
  detail: string | null;
}

const STEP_ICON: Record<string, IconName> = {
  done: "check-circle",
  skipped: "check",
  error: "x-circle",
  pending: "clock",
};

export function InstallProgress({
  state,
  title,
  subtitle,
  error,
  steps,
  log,
  onStop,
}: {
  state: "idle" | "running" | "done" | "error" | "cancelled";
  title: string;
  /** Under the title, after "n of m steps". */
  subtitle?: string;
  error: string | null;
  steps: InstallProgressStep[];
  log: string[];
  onStop: () => Promise<unknown>;
}) {
  const [showLog, setShowLog] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const running = state === "running";
  const done = steps.filter((s) => s.state === "done" || s.state === "skipped").length;
  return (
    <Panel className="flex flex-col gap-4 p-4">
      <div className="flex items-center gap-3">
        {running ? (
          <Spinner size={18} className="text-accent-ink" />
        ) : (
          <Icon
            name={state === "done" ? "check-circle" : state === "error" ? "x-circle" : "info"}
            size={18}
            className={
              state === "done" ? "text-success" : state === "error" ? "text-danger" : "text-fg-3"
            }
          />
        )}
        <div className="flex min-w-0 flex-1 flex-col">
          <span className="text-sm font-medium text-fg">{title}</span>
          <span className="text-xs text-fg-3">
            {done} of {steps.length} steps
            {subtitle ? ` · ${subtitle}` : ""}
          </span>
        </div>
        {running ? (
          <Button
            size="sm"
            variant="ghost"
            loading={cancelling}
            onClick={() => {
              setCancelling(true);
              void onStop().finally(() => setCancelling(false));
            }}
          >
            Stop
          </Button>
        ) : null}
      </div>
      {error ? (
        <p className="flex items-start gap-2 rounded-md border border-red/30 bg-red/10 px-3 py-2 text-sm text-danger">
          <Icon name="errors" size={14} className="mt-0.5 shrink-0" />
          {error}
        </p>
      ) : null}
      <ol className="flex flex-col gap-2.5">
        {steps.map((s) => (
          <li key={s.id} className="flex flex-col gap-1.5">
            <div className="flex items-center gap-2.5 text-sm">
              {s.state === "active" ? (
                <Spinner size={15} className="text-accent-ink" />
              ) : (
                <Icon
                  name={STEP_ICON[s.state] ?? "clock"}
                  size={15}
                  className={cn(
                    s.state === "done" && "text-success",
                    s.state === "skipped" && "text-fg-3",
                    s.state === "error" && "text-danger",
                    s.state === "pending" && "text-fg-4",
                  )}
                />
              )}
              <span className={cn(s.state === "pending" ? "text-fg-3" : "text-fg")}>{s.label}</span>
              {s.state === "skipped" ? <Badge>{s.detail ?? "Already done"}</Badge> : null}
              {s.state === "active" && s.progress !== null ? (
                <span className="ml-auto font-mono text-xs text-fg-3 tabular">
                  {Math.round(s.progress * 100)}%
                </span>
              ) : null}
            </div>
            {s.state === "active" ? (
              <div className="flex flex-col gap-1 pl-6">
                <ProgressBar value={s.progress} label={s.label} size="sm" />
                {s.detail ? (
                  <span className="truncate font-mono text-2xs text-fg-3">{s.detail}</span>
                ) : null}
              </div>
            ) : null}
          </li>
        ))}
      </ol>
      <div className="flex flex-col gap-2">
        <Button
          size="sm"
          variant="ghost"
          icon={showLog ? "chevron-up" : "terminal"}
          className="self-start"
          onClick={() => setShowLog((v) => !v)}
        >
          {showLog ? "Hide details" : "Show details"}
        </Button>
        {showLog ? (
          <pre className="max-h-64 overflow-auto rounded-md border border-line bg-sunken p-2.5 font-mono text-2xs leading-relaxed whitespace-pre-wrap text-fg-2">
            {log.length ? log.join("\n") : "Nothing printed yet."}
          </pre>
        ) : null}
      </div>
    </Panel>
  );
}
