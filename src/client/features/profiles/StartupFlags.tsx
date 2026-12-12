/**
 * The profile's ComfyUI startup flags (profile wizard and Settings → ComfyUI): Blombo's default
 * flags, each one that can be turned off (why each is there on hover), the profile's own flags, and
 * the command line they make (model and output folders left out).
 * The own flags are saved when the field loses focus or on Enter.
 */
import { Icon } from "@client/icons/Icon";
import { Switch, TextField, Tooltip } from "@client/ui";
import {
  type ComfyLaunch,
  comfyArgs,
  DEFAULT_FLAGS,
  flagName,
  lockedFlagIn,
  splitArgs,
  type VramFlag,
} from "@shared/speed";
import { useEffect, useState } from "react";

export function StartupFlags({
  launch,
  onChange,
  known,
  vram,
  disabled,
}: {
  launch: ComfyLaunch;
  onChange: (launch: ComfyLaunch) => void;
  /** The flags this ComfyUI takes (`SpeedInfo.flags`), to flag a typo; null when unknown. */
  known?: string[] | null;
  /** How this ComfyUI keeps VRAM free, for the command line shown. */
  vram?: VramFlag;
  disabled?: boolean;
}) {
  const [draft, setDraft] = useState(launch.extraArgs);
  useEffect(() => setDraft(launch.extraArgs), [launch.extraArgs]);
  const locked = lockedFlagIn(draft);
  const named = splitArgs(draft).map(flagName);
  const unknown = known ? named.filter((f): f is string => !!f && !known.includes(f)) : [];
  const commit = () => {
    const extraArgs = draft.trim();
    if (!locked && extraArgs !== launch.extraArgs) onChange({ ...launch, extraArgs });
  };
  const toggle = (flag: string, on: boolean) =>
    onChange({
      ...launch,
      off: on ? launch.off.filter((f) => f !== flag) : [...launch.off, flag],
    });
  const preview = comfyArgs(
    { ...launch, extraArgs: locked ? "" : draft },
    { fixed: [["main.py"], ["--listen", "127.0.0.1"], ["--port", "…"]], vram },
  ).join(" ");

  return (
    <div className="flex max-w-[560px] flex-col gap-3">
      <div className="flex flex-wrap gap-x-5 gap-y-2">
        {DEFAULT_FLAGS.map((d) => {
          const on = !launch.off.includes(d.flag);
          // A flag of the profile's own with the same name replaces it.
          const used = on && !named.includes(d.flag);
          return (
            <Tooltip key={d.flag} content={d.why}>
              <span className="flex items-center gap-2">
                <Switch
                  checked={on}
                  onCheckedChange={(next) => toggle(d.flag, next)}
                  disabled={disabled}
                  label={d.flag}
                />
                <code className={used ? "text-xs text-fg" : "text-xs text-fg-3 line-through"}>
                  {[d.flag, ...d.values].join(" ")}
                </code>
              </span>
            </Tooltip>
          );
        })}
      </div>
      <TextField
        mono
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === "Enter") commit();
        }}
        invalid={!!locked}
        disabled={disabled}
        placeholder="--lowvram --fast"
        aria-label="Your own startup flags"
      />
      {locked ? (
        <span className="flex items-center gap-1.5 text-xs text-danger">
          <Icon name="errors" size={13} className="shrink-0" />
          Blombo sets {locked} itself: take it out to save.
        </span>
      ) : unknown.length ? (
        <span className="flex items-center gap-1.5 text-xs text-orange-ink">
          <Icon name="info" size={13} className="shrink-0" />
          This ComfyUI doesn't know {unknown.join(", ")}, so it won't start with{" "}
          {unknown.length > 1 ? "them" : "it"}.
        </span>
      ) : null}
      <code className="text-xs break-all text-fg-3">{preview}</code>
    </div>
  );
}
