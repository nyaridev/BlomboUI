/**
 * The Generate screen for a batch workflow (background removal, upscale, captioning, dataset
 * prep, or any graph that takes a picture and no prompt), laid out like Generate: where the
 * images come from and where results go on top, beside the Run batch stack (Generate's button);
 * under them one panel with the workflow's settings on the left and the batch's stage on the
 * right (BatchStage: each file's result, its caption or tags). Each file is one job in the server
 * queue; progress, outputs and errors come over the live bus (`batch`). The Training tab's Auto
 * caption and Dataset prep fill in the folders through `handoff.ts`.
 */
import { FolderField } from "@client/features/profiles/FolderField";
import { api } from "@client/lib/api";
import { cn } from "@client/lib/cn";
import { followTopic, useLive } from "@client/lib/live";
import { bouncy } from "@client/lib/motion";
import {
  qk,
  useBatchCheck,
  useBatchSnapshot,
  useSettings,
  useUpdateSettings,
} from "@client/lib/queries";
import { useSession } from "@client/lib/session";
import {
  Button,
  DropZone,
  Notice,
  Segmented,
  Splitter,
  Switch,
  TextField,
  Tooltip,
  toast,
} from "@client/ui";
import type { BatchRun, StagedFile } from "@shared/batch";
import { BATCH_IMAGE_EXTENSIONS, batchCounts } from "@shared/batch";
import { GenerateSettings } from "@shared/settings";
import type { WorkflowDetail } from "@shared/workflow/manifest";
import { useQueryClient } from "@tanstack/react-query";
import { motion } from "motion/react";
import { useEffect, useId, useRef, useState } from "react";
import { ProblemNotice } from "../blocks/stages/common";
import { ParamsColumn } from "../ParamsColumn";
import { takePendingSave, useValues } from "../state";
import { MissingModelNotices } from "../WorkflowCheck";
import { BatchStage, useBatchProgress } from "./BatchStage";
import { useBatchHandoff } from "./handoff";

const ACCEPT = BATCH_IMAGE_EXTENSIONS.join(",");
const DEFAULT_SHARE = GenerateSettings.parse({}).paramsShare;

/** "D:\\shots" → "D:\\shots\\caption". */
function joinPath(folder: string, name: string): string {
  const sep = folder.includes("\\") ? "\\" : "/";
  return `${folder.replace(/[\\/]+$/, "")}${sep}${name}`;
}

export function BatchView({ manifest }: { manifest: WorkflowDetail }) {
  useEffect(() => followTopic("batch"), []);
  const initial = useBatchSnapshot();
  const live = useLive((s) => s.batch);
  const run = live ?? initial.data?.run ?? null;
  const profileId = useSession((s) => s.profileId);
  const mine = run && run.profileId === profileId && run.workflowId === manifest.id ? run : null;
  const check = useBatchCheck(manifest.id);
  const textOnly = check.data ? !check.data.makesImages && check.data.makesText : false;
  const makesText = check.data?.makesText ?? false;
  const ids = useId();

  const [source, setSource] = useState<"folder" | "files">("folder");
  const [folder, setFolder] = useState("");
  const [recursive, setRecursive] = useState(false);
  const [files, setFiles] = useState<StagedFile[]>([]);
  const [output, setOutput] = useState("");
  const [outputTouched, setOutputTouched] = useState(false);
  const [skipExisting, setSkipExisting] = useState(true);
  const [prefix, setPrefix] = useState("");
  const [staging, setStaging] = useState(0);
  const [starting, setStarting] = useState(false);

  // A batch the Training tab set up (handoff.ts): its folder and output, taken once.
  const handoff = useBatchHandoff((s) => s.pending);
  useEffect(() => {
    if (handoff?.workflowId !== manifest.id) return;
    useBatchHandoff.setState({ pending: null });
    setSource("folder");
    setFolder(handoff.folder);
    setRecursive(false);
    setOutput(handoff.output);
    setOutputTouched(true);
    setSkipExisting(true);
  }, [handoff, manifest.id]);

  // Results next to the inputs for captions; in a subfolder named after the workflow otherwise.
  useEffect(() => {
    if (outputTouched || source !== "folder" || !folder.trim()) return;
    setOutput(textOnly ? folder.trim() : joinPath(folder.trim(), manifest.id));
  }, [folder, source, textOnly, manifest.id, outputTouched]);

  const running = run?.state === "running";
  // The batch makes the output folder, so "doesn't exist yet" under it is stale once it starts.
  const qc = useQueryClient();
  useEffect(() => {
    if (running) void qc.invalidateQueries({ queryKey: ["check-path"] });
  }, [running, qc]);
  const ready =
    (source === "folder" ? folder.trim() !== "" : files.length > 0) &&
    output.trim() !== "" &&
    staging === 0 &&
    !running;

  const addFiles = async (picked: File[]) => {
    setStaging((n) => n + picked.length);
    for (const f of picked) {
      try {
        const staged = await api.stageBatchFile(f);
        setFiles((list) => (list.some((x) => x.path === staged.path) ? list : [...list, staged]));
      } catch (error) {
        toast(error instanceof Error ? error.message : String(error), "error");
      } finally {
        setStaging((n) => n - 1);
      }
    }
  };

  const chooseFiles = async () => {
    const res = await api.pickImages("Choose images for the batch");
    if (!res.paths.length) return;
    setFiles((list) => {
      const known = new Set(list.map((f) => f.path));
      const added = res.paths
        .filter((p) => !known.has(p))
        .map((p) => ({ path: p, name: p.split(/[\\/]/).pop() ?? p }));
      return [...list, ...added];
    });
  };

  const start = async () => {
    setStarting(true);
    takePendingSave();
    const { values, run, merge } = useValues.getState();
    try {
      const res = await api.startBatch({
        workflowId: manifest.id,
        values,
        seedMode: run.seedMode,
        source:
          source === "folder"
            ? { type: "folder", folder: folder.trim(), recursive }
            : { type: "files", files },
        output: output.trim(),
        skipExisting,
        captionPrefix: prefix,
      });
      if (Object.keys(res.values).length) merge(res.values);
      // The request carried the values (the queued save was dropped): keep the cached workflow
      // in step, or switching away and back would show the values from before.
      qc.setQueryData<WorkflowDetail>(qk.workflow(profileId, manifest.id), (old) =>
        old
          ? {
              ...old,
              values: { ...old.values, ...values, ...res.values },
              run: { ...old.run, seedMode: run.seedMode },
            }
          : old,
      );
    } catch (error) {
      toast(error instanceof Error ? error.message : String(error), "error");
    } finally {
      setStarting(false);
    }
  };

  // The settings' share of the panel: Generate's, so both screens split the same way.
  const savedShare = useSettings().data?.generate.paramsShare;
  const updateSettings = useUpdateSettings();
  const [share, setShare] = useState<number | null>(null);
  const row = useRef<HTMLDivElement>(null);
  const paramsShare = share ?? savedShare ?? DEFAULT_SHARE;
  const problems = check.data?.problems ?? [];

  return (
    <div className="scroll-quiet flex h-full flex-col gap-3 overflow-y-auto p-3 max-lg:p-2">
      <div className="flex gap-3 max-lg:flex-col">
        {/* Two columns on shared rows (filled down each column), so the folder fields and the
            switches under them line up; one column on narrow screens. */}
        <div
          className={cn(
            "grid min-w-0 flex-1 grid-flow-col grid-cols-2 items-center gap-x-5 gap-y-2 rounded-lg border border-line bg-surface p-3",
            "max-lg:grid-flow-row max-lg:grid-cols-1 max-lg:grid-rows-none",
            makesText ? "grid-rows-[repeat(4,auto)]" : "grid-rows-[repeat(3,auto)]",
          )}
        >
          <div className="flex items-center justify-between gap-2">
            <label htmlFor={`${ids}-in`} className="text-xs font-medium text-fg-2">
              Images
            </label>
            <Segmented
              size="sm"
              label="Images from"
              value={source}
              onChange={setSource}
              options={[
                { value: "folder", label: "A folder", icon: "folder" },
                { value: "files", label: "Files", icon: "image" },
              ]}
            />
          </div>
          {source === "folder" ? (
            <>
              <FolderField
                id={`${ids}-in`}
                value={folder}
                onChange={setFolder}
                pickTitle="Folder with the images"
                placeholder="D:\Pictures\to-process"
              />
              <Toggle checked={recursive} onChange={setRecursive}>
                Include subfolders
              </Toggle>
            </>
          ) : (
            <>
              <DropZone
                compact
                multiple
                accept={ACCEPT}
                busy={staging > 0}
                onFiles={(list) => void addFiles(list)}
                icon="image"
                title={staging > 0 ? `Adding ${staging}…` : "Drop images here"}
                hint="PNG, JPEG, WebP or BMP · or click to pick"
              />
              <div className="flex items-center gap-2">
                <Button size="sm" icon="folder-open" onClick={() => void chooseFiles()}>
                  Choose files…
                </Button>
                <span className="text-xs text-fg-3 tabular">
                  {files.length} file{files.length === 1 ? "" : "s"}
                </span>
                {files.length ? (
                  <Button size="sm" variant="ghost" icon="x" onClick={() => setFiles([])}>
                    Clear
                  </Button>
                ) : null}
              </div>
            </>
          )}
          {makesText ? <span className="max-lg:hidden" /> : null}

          <div className="flex min-h-6 items-center max-lg:mt-2">
            <label htmlFor={`${ids}-out`} className="text-xs font-medium text-fg-2">
              Save to
            </label>
          </div>
          <FolderField
            id={`${ids}-out`}
            value={output}
            onChange={(v) => {
              setOutput(v);
              setOutputTouched(true);
            }}
            pickTitle="Where the results go"
            placeholder="D:\Pictures\processed"
          />
          <Toggle checked={skipExisting} onChange={setSkipExisting}>
            Skip images that already have a result
          </Toggle>
          {makesText ? (
            <div className="flex items-center gap-2">
              <label htmlFor={`${ids}-prefix`} className="text-xs text-fg-2">
                Caption prefix
              </label>
              <TextField
                id={`${ids}-prefix`}
                size="sm"
                className="w-44"
                value={prefix}
                placeholder="my_trigger"
                onChange={(e) => setPrefix(e.target.value)}
              />
            </div>
          ) : null}
        </div>

        <RunStack
          run={mine}
          otherRunning={running && !mine ? (run?.workflowName ?? null) : null}
          ready={ready}
          starting={starting}
          onRun={() => void start()}
        />
      </div>

      <MissingModelNotices workflowId={manifest.id} />
      {problems.map((p) => (
        <ProblemNotice key={p.message} problem={p} />
      ))}
      {check.data && !check.data.checked ? (
        <Notice tone="info">Start ComfyUI to check what this workflow needs.</Notice>
      ) : null}
      {mine?.error ? <Notice tone="danger">{mine.error}</Notice> : null}

      {/* One lighter panel, like Generate's: the settings beside the stage. */}
      <div className="flex flex-col rounded-lg border border-line bg-surface p-3">
        <div ref={row} className="flex items-stretch max-lg:flex-col-reverse max-lg:gap-3">
          <div
            className="min-w-0 shrink-0 max-lg:w-full!"
            style={{ width: `${paramsShare * 100}%` }}
          >
            <ParamsColumn batch />
          </div>
          <Splitter
            container={row}
            share={paramsShare}
            onChange={setShare}
            onCommit={(next) => updateSettings.mutate({ generate: { paramsShare: next } })}
            onReset={() => {
              setShare(null);
              updateSettings.mutate({ generate: { paramsShare: DEFAULT_SHARE } });
            }}
            label="Resize the settings and the results"
            className="max-lg:hidden"
          />
          <div className="min-w-0 flex-1">
            <BatchStage run={mine} />
          </div>
        </div>
      </div>
    </div>
  );
}

function Toggle({
  checked,
  onChange,
  children,
}: {
  checked: boolean;
  onChange: (v: boolean) => void;
  children: string;
}) {
  return (
    <div className="flex items-center gap-2">
      <Switch size="sm" checked={checked} onCheckedChange={onChange} label={children} />
      <span className="text-xs text-fg-2">{children}</span>
    </div>
  );
}

/** Generate's stack for a batch: Run batch (filling as the batch goes), then Stop and the folder. */
function RunStack({
  run,
  otherRunning,
  ready,
  starting,
  onRun,
}: {
  run: BatchRun | null;
  otherRunning: string | null;
  ready: boolean;
  starting: boolean;
  onRun: () => void;
}) {
  const running = run?.state === "running";
  return (
    <div className="flex w-[288px] shrink-0 flex-col gap-2 max-lg:w-full">
      <motion.button
        type="button"
        whileTap={{ scale: 0.97 }}
        transition={bouncy}
        disabled={!ready || starting}
        onClick={onRun}
        className={cn(
          "relative flex min-h-[72px] flex-1 flex-col items-center justify-center gap-1 overflow-hidden rounded-md text-on-generate focus-ring disabled:opacity-50",
          "bg-generate transition-[filter] hover:brightness-110",
          running && "disabled:opacity-100",
        )}
      >
        {run && running ? <RunFill run={run} /> : null}
        <span className="relative text-xl font-semibold tracking-tight">
          {running ? "Running" : "Run batch"}
        </span>
        {run || otherRunning ? (
          <span className="relative text-xs text-white/80 tabular">
            {run ? <RunLine run={run} /> : `"${otherRunning}" is running`}
          </span>
        ) : null}
      </motion.button>
      <div className="grid grid-cols-2 gap-1.5">
        <Tooltip content="Stop after the image that's running">
          <Button
            variant="danger"
            size="lg"
            disabled={!running}
            onClick={() => void api.cancelBatch().catch(() => undefined)}
            className="w-full"
          >
            Stop
          </Button>
        </Tooltip>
        <Tooltip content="Show the output folder">
          <Button
            size="lg"
            icon="folder-open"
            disabled={!run}
            onClick={() =>
              run &&
              void api
                .revealBatch(run.id)
                .catch((e) => toast(e instanceof Error ? e.message : String(e), "error"))
            }
            className="w-full"
          >
            Folder
          </Button>
        </Tooltip>
      </div>
    </div>
  );
}

function RunFill({ run }: { run: BatchRun }) {
  const { value } = useBatchProgress(run);
  return (
    <span
      className="absolute inset-y-0 left-0 bg-white/18 transition-[width] duration-500 ease-out"
      style={{ width: `${value * 100}%` }}
    />
  );
}

/** "12 of 40 · 2 failed" (the file running, as the stage's bar counts), or how the last batch ended. */
function RunLine({ run }: { run: BatchRun }) {
  const c = batchCounts(run);
  const total = run.items.length;
  const parts = [
    run.state === "running"
      ? `${Math.min(total - c.queued - c.running + 1, total)} of ${total}`
      : run.state === "cancelled"
        ? `Stopped · ${c.done} of ${total} done`
        : `Last batch · ${c.done} done`,
    c.skipped ? `${c.skipped} already done` : null,
    c.error ? `${c.error} failed` : null,
  ];
  return <>{parts.filter(Boolean).join(" · ")}</>;
}
