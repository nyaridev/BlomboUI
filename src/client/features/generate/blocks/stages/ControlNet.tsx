/**
 * ControlNet: units that each guide the image with a control map. The map comes from an image
 * (uploaded, from the gallery, or the last output) through a comfyui_controlnet_aux
 * preprocessor, or is used as it is when it's already a map. Units chain before the base
 * sampler, so Hires fix follows them too (ADetailer redraws with the plain prompt).
 */
import { api, stageImageUrl } from "@client/lib/api";
import { cn } from "@client/lib/cn";
import { Button, Field, NumberField, Select, type SelectOption, Slider, toast } from "@client/ui";
import { comfyViewUrl } from "@shared/comfy";
import {
  ControlnetUnit,
  PREPROCESSOR_LABELS,
  preprocessorLabel,
  type StageImage,
} from "@shared/workflow/stages";
import { type ReactNode, useState } from "react";
import { useStage, useValues } from "../../state";
import { problemSummary, StageFrame, StageNotices, StagePanel, useStageStatus } from "./common";
import { ImageSourceEmpty, ImageSourceIcons, useImageSources } from "./images";
import { StageModelPick } from "./StageModelPick";
import { UnitBar, UnitHeader, useUnits } from "./units";

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

function preprocessorOptions(names: string[] | undefined, current: string): SelectOption<string>[] {
  // Without comfyui_controlnet_aux ComfyUI lists none: offer the common ones anyway, so picking
  // one makes the stage ask for the pack (with Install) instead of the menu only saying None.
  const installed = Boolean(names?.length);
  const list = installed && names ? names : Object.keys(PREPROCESSOR_LABELS);
  const known = list.filter((n) => n === "none" || n in PREPROCESSOR_LABELS);
  const others = list.filter((n) => n !== "none" && !(n in PREPROCESSOR_LABELS));
  const out: SelectOption<string>[] = [
    ...known.map((n) => ({
      value: n,
      label: preprocessorLabel(n),
      group:
        n === "none"
          ? undefined
          : installed
            ? "Common"
            : "Needs ControlNet Auxiliary Preprocessors",
    })),
    ...others.map((n) => ({ value: n, label: preprocessorLabel(n), group: "More" })),
  ];
  if (!list.includes(current))
    out.push({
      value: current,
      label: `${preprocessorLabel(current)} (missing)`,
      group: "Not found",
    });
  return out;
}

function ImageTile({
  label,
  wide,
  children,
}: {
  label: string;
  /** The only tile (the image is the map): wider than tall. */
  wide?: boolean;
  children: ReactNode;
}) {
  return (
    <div
      className={cn(
        "relative grid place-items-center overflow-hidden rounded-md border border-line bg-sunken",
        wide ? "aspect-[16/10]" : "aspect-[3/4]",
      )}
    >
      {children}
      <span className="absolute bottom-1.5 left-1.5 rounded-xs bg-black/55 px-1.5 py-0.5 text-[10px] text-white">
        {label}
      </span>
    </div>
  );
}

/**
 * The unit's image in a raised panel, like the first pass's: icons to change it, the picture
 * beside the map the preprocessor makes (one tile when it's already a map), and the
 * preprocessor's own settings (`children`).
 */
function ControlImage({
  image,
  preprocessor,
  resolution,
  onImage,
  children,
}: {
  image: StageImage | null;
  preprocessor: string;
  resolution: number;
  onImage: (image: StageImage | null) => void;
  children: ReactNode;
}) {
  const sources = useImageSources(onImage);
  const [map, setMap] = useState<{ key: string; url: string } | null>(null);
  const [mapping, setMapping] = useState(false);
  const mapKey = image ? `${image.file}:${preprocessor}:${resolution}` : "";
  const showMap = async () => {
    if (!image) return;
    setMapping(true);
    try {
      const ref = await api.previewMap(image.file, preprocessor, resolution);
      setMap({ key: mapKey, url: comfyViewUrl(ref) });
    } catch (e) {
      toast(message(e), "error");
    } finally {
      setMapping(false);
    }
  };
  const preprocess = preprocessor !== "none" && preprocessor !== "";
  return (
    <StagePanel>
      {image ? (
        <>
          <ImageSourceIcons
            sources={sources}
            onRemove={() => onImage(null)}
            className="-mt-1 -mr-1"
          />
          <div className={cn("grid gap-2", preprocess && "grid-cols-2")}>
            <ImageTile label={preprocess ? "Image" : "Map"} wide={!preprocess}>
              <img
                src={stageImageUrl(image.file)}
                alt={image.label}
                className="absolute inset-0 h-full w-full object-contain"
              />
            </ImageTile>
            {preprocess ? (
              <ImageTile label="Map">
                {map?.key === mapKey ? (
                  <img
                    src={map.url}
                    alt={`${preprocessorLabel(preprocessor)} map`}
                    className="absolute inset-0 h-full w-full object-contain"
                  />
                ) : (
                  <Button
                    size="sm"
                    variant="ghost"
                    icon="eye"
                    loading={mapping}
                    onClick={() => void showMap()}
                  >
                    Show map
                  </Button>
                )}
              </ImageTile>
            ) : null}
          </div>
          <span className="truncate font-mono text-2xs text-fg-3" title={image.label}>
            {image.label} · {image.width}×{image.height}
          </span>
        </>
      ) : (
        // As tall as the picture's tile will be.
        <ImageSourceEmpty sources={sources} box={{ aspectRatio: "16 / 10" }} />
      )}
      {sources.picker}
      {children}
    </StagePanel>
  );
}

export function ControlNetStage() {
  const [cn_, set] = useStage("controlnet");
  const status = useStageStatus("controlnet");
  const units = useUnits(
    cn_.units,
    (next) => set({ units: next }),
    (id, name, from) =>
      ControlnetUnit.parse({ ...(from ?? {}), id, name, enabled: true, image: null }),
  );
  const unit = units.active;
  if (!unit) return null;
  const on = cn_.units.filter((u) => u.enabled);
  const issue = problemSummary(status);
  // The model card says what's wrong with the model, and the drop zone that there's no image.
  const notices = status && {
    ...status,
    problems: status.problems.filter((p) => p.code !== "no_image" && p.modelKind !== "controlnet"),
  };
  return (
    <StageFrame
      title="ControlNet"
      icon="pose"
      subtitle={
        issue ??
        (on.length
          ? on
              .map((u) => `${u.name} · ${preprocessorLabel(u.preprocessor)} · ${u.strength}`)
              .join(", ")
          : "No units on")
      }
      enabled={cn_.enabled}
      onEnabledChange={(enabled) => set({ enabled })}
    >
      <div className="flex flex-col gap-3.5">
        <UnitBar
          units={cn_.units}
          active={unit}
          onActive={units.setActive}
          onAdd={units.add}
          onEnabled={units.setEnabled}
          status={status}
          group="controlnet"
        />
        <UnitHeader
          unit={unit}
          count={cn_.units.length}
          onChange={units.update}
          onRemove={units.remove}
        />
        <StageModelPick
          kind="controlnet"
          label="ControlNet model"
          value={unit.model}
          onChange={(model) => units.update({ model })}
          choices={status?.choices.model}
        />
        <StageNotices status={notices} unit={unit.id} />
        <ControlImage
          image={unit.image}
          preprocessor={unit.preprocessor}
          resolution={unit.resolution}
          onImage={(image) => units.update({ image })}
        >
          <div className="grid grid-cols-[1fr_auto] items-end gap-3">
            <Field label="Preprocessor">
              <Select
                value={unit.preprocessor}
                onChange={(preprocessor) => units.update({ preprocessor })}
                options={preprocessorOptions(status?.choices.preprocessor, unit.preprocessor)}
                className="w-full"
                label="Preprocessor"
              />
            </Field>
            {unit.preprocessor !== "none" ? (
              <Field label="Detail">
                <NumberField
                  value={unit.resolution}
                  onChange={(resolution) => units.update({ resolution })}
                  min={256}
                  max={2048}
                  step={64}
                  unit="px"
                  label="Map resolution"
                  className="w-[110px]"
                />
              </Field>
            ) : null}
          </div>
        </ControlImage>
        <Slider
          label="Strength"
          value={unit.strength}
          onChange={(strength) => units.update({ strength })}
          min={0}
          max={2}
          step={0.05}
          defaultValue={1}
        />
        <div className="grid grid-cols-2 gap-4">
          <Slider
            label="Start"
            value={unit.start}
            onChange={(start) => units.update({ start: Math.min(start, unit.end) })}
            min={0}
            max={1}
            step={0.05}
            format={(v) => `${Math.round(v * 100)}%`}
          />
          <Slider
            label="End"
            value={unit.end}
            onChange={(end) => units.update({ end: Math.max(end, unit.start) })}
            min={0}
            max={1}
            step={0.05}
            format={(v) => `${Math.round(v * 100)}%`}
          />
        </div>
      </div>
    </StageFrame>
  );
}

/** "Use as ControlNet image" from the gallery: into the first unit, and turn ControlNet on. */
export async function controlImageFromGallery(galleryId: number): Promise<boolean> {
  if (!useValues.getState().workflowId) {
    toast("Open Generate with a workflow first.", "warning");
    return false;
  }
  try {
    const image = await api.stageImageFromGallery(galleryId);
    const s = useValues.getState();
    const cn_ = s.stages.controlnet;
    const target = cn_.units.find((u) => !u.image) ?? cn_.units[0];
    if (!target) return false;
    s.setStage("controlnet", {
      ...cn_,
      enabled: true,
      units: cn_.units.map((u) => (u.id === target.id ? { ...u, image, enabled: true } : u)),
    });
    toast(`Set as the image of ControlNet ${target.name}`, "success");
    return true;
  } catch (e) {
    toast(message(e), "error");
    return false;
  }
}
