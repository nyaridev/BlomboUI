/**
 * A stage's model as a card instead of a dropdown (a ControlNet unit's model): its picture and
 * name, and a click opens the pickers' model gallery for that kind, where one pick sets it and
 * closes; the x clears it (a run then stops and says to pick one). With nothing downloaded, or a
 * picked file ComfyUI doesn't list, the card says so and offers Find in Manager (in place of the
 * stage notice).
 */
import { Icon } from "@client/icons/Icon";
import { cn } from "@client/lib/cn";
import { useGoToView } from "@client/lib/hooks";
import { Button, Dialog, FallbackFace, IconButton } from "@client/ui";
import type { ModelKind } from "@shared/constants";
import { useState } from "react";
import { useModelsNav } from "../../../models/nav";
import { useModelThumb } from "../../../models/thumbs";
import { modelDisplayName } from "../../labels";
import { ModelGrid } from "../../ModelGrid";
import { MANAGER_CATEGORY } from "./common";

export function StageModelPick({
  kind,
  label,
  value,
  onChange,
  choices,
}: {
  kind: ModelKind;
  /** What it is ("ControlNet model"): the card's label and the gallery's title. */
  label: string;
  value: string;
  onChange: (value: string) => void;
  /** ComfyUI's files of this kind; undefined until the stage check answers. */
  choices: string[] | undefined;
}) {
  const [open, setOpen] = useState(false);
  const goTo = useGoToView();
  const thumb = useModelThumb(kind, value);
  const missing = Boolean(value) && choices !== undefined && !choices.includes(value);
  const none = !value && choices !== undefined && choices.length === 0;
  const problem = missing ? "ComfyUI doesn't have it" : none ? "None downloaded yet" : null;
  // Under the name: the file (folders and extension), or how many there are to pick from.
  const detail = value
    ? value.replace(/\\/g, "/")
    : choices?.length
      ? `${choices.length} downloaded`
      : null;
  return (
    <div
      className={cn(
        "flex items-center gap-2 rounded-lg border bg-surface-2 p-2 pr-2.5 transition-colors",
        value ? "border-line" : "border-dashed border-line-strong hover:border-fg-4",
      )}
    >
      <button
        type="button"
        onClick={() => setOpen(true)}
        aria-label={value ? `${label}: ${modelDisplayName(value)}. Change it` : `Pick a ${label}`}
        className="group flex min-w-0 flex-1 items-center gap-3 rounded-md text-left focus-ring"
      >
        <span
          className={cn(
            "relative grid aspect-[2/3] w-14 shrink-0 place-items-center overflow-hidden rounded-md border transition-colors",
            value
              ? "border-line bg-sunken group-hover:border-line-strong"
              : "border-line bg-field text-fg-3 group-hover:text-fg-2",
          )}
        >
          {!value ? (
            <Icon name="plus" size={18} />
          ) : thumb ? (
            <img src={thumb} alt="" className="absolute inset-0 h-full w-full object-cover" />
          ) : (
            <FallbackFace kind={kind} className="absolute inset-0" />
          )}
        </span>
        <span className="flex min-w-0 flex-col gap-1">
          <span className="label-caps">{label}</span>
          <span
            className={cn(
              "truncate text-sm font-medium",
              value ? "text-fg" : "text-fg-2 group-hover:text-fg",
            )}
          >
            {value ? modelDisplayName(value) : `Pick a ${label}`}
          </span>
          {problem ? (
            <span className="truncate text-2xs text-danger">{problem}</span>
          ) : detail ? (
            <span className="truncate font-mono text-2xs text-fg-3" title={detail}>
              {detail}
            </span>
          ) : null}
        </span>
      </button>
      {problem ? (
        <Button
          size="sm"
          icon="store"
          onClick={() => {
            useModelsNav.getState().showManager(MANAGER_CATEGORY[kind]);
            goTo("models");
          }}
        >
          Find in Manager
        </Button>
      ) : value ? (
        <Button size="sm" variant="ghost" onClick={() => setOpen(true)}>
          Change
        </Button>
      ) : null}
      {value ? (
        <IconButton icon="x" label={`Remove the ${label}`} size="sm" onClick={() => onChange("")} />
      ) : null}
      <Dialog open={open} onOpenChange={setOpen} title={label} width={1240}>
        {open ? (
          <ModelGrid
            tab="other"
            picks={{
              kind,
              value: value ? [value] : [],
              // One model: a new pick replaces it and closes; picking it again clears it.
              onChange: (next) => {
                const added = next.find((n) => n !== value);
                onChange(added ?? "");
                if (added) setOpen(false);
              },
            }}
            className="h-[min(68svh,760px)] min-h-[360px]"
          />
        ) : null}
      </Dialog>
    </div>
  );
}
