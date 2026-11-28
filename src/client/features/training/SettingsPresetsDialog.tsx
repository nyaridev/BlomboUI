/**
 * Training presets: the job's settings saved by name (the profile's training-presets.json),
 * applied to this job, exported as a .json file or imported from one. Applying keeps the job's
 * samples, and a trained job's LoRA type, rank and alpha (`presetForJob`); a job that runs,
 * waits or is done can't take one. New job offers them too (NewJobDialog).
 */
import { api, settingsPresetExportUrl } from "@client/lib/api";
import { qk, queryClient, useSettingsPresets, useTrainingOverview } from "@client/lib/queries";
import { useSession } from "@client/lib/session";
import { Button, Dialog, EmptyState, IconButton, TextField, toast } from "@client/ui";
import { presetForJob, type SettingsPreset, type TrainingJob } from "@shared/training";
import { useRef, useState } from "react";
import { flushSaves } from "./jobSettingRows";

export function SettingsPresetsDialog({
  job,
  open,
  onClose,
  onApplied,
}: {
  job: TrainingJob;
  open: boolean;
  onClose: () => void;
  /** The job's settings changed: the form starts over from them. */
  onApplied: () => void;
}) {
  const profileId = useSession((s) => s.profileId);
  const presets = useSettingsPresets().data ?? [];
  const models = useTrainingOverview().data?.presets ?? [];
  const [name, setName] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const picker = useRef<HTMLInputElement>(null);
  const { status } = job.job;
  const lock =
    status === "running" || status === "queued"
      ? "Stop the job first"
      : status === "done"
        ? "The job is done"
        : null;
  const same = presets.find((p) => p.name.toLowerCase() === name.trim().toLowerCase());

  const run = async (what: string, call: () => Promise<unknown>, done?: string) => {
    setBusy(what);
    try {
      await call();
      await queryClient.invalidateQueries({ queryKey: qk.settingsPresets(profileId) });
      if (done) toast(done, "success");
      return true;
    } catch (e) {
      toast((e as Error).message, "error");
      return false;
    } finally {
      setBusy(null);
    }
  };

  const save = () =>
    run(
      "save",
      () =>
        api.saveSettingsPreset({
          id: same?.id,
          name: name.trim(),
          model: job.job.preset,
          tier: job.job.tier,
          concept: job.job.concept,
          settings: job.job.settings,
        }),
      same ? `Replaced “${same.name}”` : `Saved “${name.trim()}”`,
    ).then((ok) => ok && setName(""));

  const apply = (p: SettingsPreset) =>
    run(
      `apply:${p.id}`,
      async () => {
        // A save still waiting would put the old settings back.
        await flushSaves(job.name);
        // One saved for another model, tier or type brings them, until the job has trained.
        const other =
          !job.job.startedAt &&
          !!p.model &&
          models.some((m) => m.id === p.model) &&
          (p.model !== job.job.preset ||
            p.tier !== job.job.tier ||
            (!!p.concept && p.concept !== job.job.concept));
        if (other && p.model)
          await api.setJobModel(job.name, {
            preset: p.model,
            tier: p.tier,
            concept: p.concept ?? job.job.concept,
            settings: p.settings,
          });
        else await api.setJobSettings(job.name, presetForJob(p.settings, job.job));
        await queryClient.invalidateQueries({ queryKey: ["training"] });
        onApplied();
      },
      `Applied “${p.name}”`,
    );

  const importFile = (file: File) =>
    run("import", async () => {
      let parsed: unknown;
      try {
        parsed = JSON.parse(await file.text());
      } catch {
        throw new Error(`${file.name} isn't a JSON file. Pick a preset exported from here.`);
      }
      const p = await api.importSettingsPreset(parsed);
      toast(`Imported “${p.name}”`, "success");
    });

  const exportPreset = (p: SettingsPreset) => {
    // A plain link download: the browser saves it, the desktop window asks where.
    const a = document.createElement("a");
    a.href = settingsPresetExportUrl(p.id);
    a.download = "";
    a.click();
  };

  const modelLabel = (id: string | null) => models.find((m) => m.id === id)?.label ?? id;

  return (
    <Dialog
      open={open}
      onOpenChange={(o) => !o && onClose()}
      title="Training presets"
      width={560}
      footer={
        <>
          <Button
            variant="ghost"
            icon="import"
            loading={busy === "import"}
            onClick={() => picker.current?.click()}
          >
            Import…
          </Button>
          <input
            ref={picker}
            type="file"
            accept=".json,application/json"
            hidden
            onChange={(e) => {
              const file = e.target.files?.[0];
              e.target.value = "";
              if (file) void importFile(file);
            }}
          />
          <span className="flex-1" />
          <Button variant="ghost" onClick={onClose}>
            Close
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        <form
          className="flex items-end gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (name.trim()) void save();
          }}
        >
          <TextField
            className="flex-1"
            value={name}
            maxLength={80}
            onChange={(e) => setName(e.target.value)}
            placeholder="Name for these settings"
            aria-label="Preset name"
          />
          <Button type="submit" icon="save" disabled={!name.trim()} loading={busy === "save"}>
            {same ? "Replace" : "Save"}
          </Button>
        </form>

        {presets.length ? (
          <ul className="flex max-h-80 flex-col overflow-y-auto rounded-lg border border-line">
            {presets.map((p) => (
              <li
                key={p.id}
                className="flex items-center gap-3 border-b border-line px-3 py-2 last:border-b-0"
              >
                <div className="flex min-w-0 flex-1 flex-col">
                  <span className="truncate text-sm text-fg">{p.name}</span>
                  <span className="truncate text-2xs text-fg-3">
                    {[modelLabel(p.model), `${p.settings.steps.toLocaleString()} steps`]
                      .filter(Boolean)
                      .join(" · ")}
                  </span>
                </div>
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={!!lock}
                  title={lock ?? undefined}
                  loading={busy === `apply:${p.id}`}
                  onClick={() => void apply(p)}
                >
                  Apply
                </Button>
                <IconButton
                  icon="export"
                  size="sm"
                  label={`Export ${p.name}`}
                  onClick={() => exportPreset(p)}
                />
                <IconButton
                  icon="trash"
                  size="sm"
                  label={`Delete ${p.name}`}
                  onClick={() =>
                    void run(
                      `delete:${p.id}`,
                      () => api.deleteSettingsPreset(p.id),
                      `Deleted “${p.name}”`,
                    )
                  }
                />
              </li>
            ))}
          </ul>
        ) : (
          <EmptyState
            icon="sliders"
            title="No presets yet"
            text="Save this job's settings, or import a preset."
          />
        )}
      </div>
    </Dialog>
  );
}
