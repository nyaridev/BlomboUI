/**
 * The Design Lab's ImageFramer: the Mask section's sample on a canvas of another shape, with the
 * three fits and a zoom, as Image to image shows them. Kept out of DesignLab.tsx, which is long.
 */
import { ImageFramer, Segmented, Slider, ZOOM_MAX } from "@client/ui";
import { CANVAS_FILL_CSS, SourceFrame, type SourceResize } from "@shared/workflow/frame";
import { useState } from "react";
import { SAMPLE } from "./MaskLab";

const CANVASES = { tall: { width: 832, height: 1216 }, wide: { width: 1216, height: 832 } };

export function FramerLab() {
  const [frame, setFrame] = useState(() => SourceFrame.parse({}));
  const [shape, setShape] = useState<keyof typeof CANVASES>("wide");
  return (
    <div className="flex max-w-xl flex-col gap-3">
      <ImageFramer
        src={SAMPLE}
        alt="Sample"
        image={{ width: 512, height: 640 }}
        canvas={CANVASES[shape]}
        frame={frame}
        onChange={setFrame}
        fill={CANVAS_FILL_CSS}
        maxHeight={260}
      />
      <div className="grid grid-cols-[auto_auto_1fr] items-end gap-3">
        <Segmented
          size="sm"
          label="Canvas"
          value={shape}
          onChange={setShape}
          options={[
            { value: "wide", label: "Wide" },
            { value: "tall", label: "Tall" },
          ]}
        />
        <Segmented<SourceResize>
          size="sm"
          label="Fit"
          value={frame.resize}
          onChange={(resize) => setFrame({ ...frame, resize })}
          options={[
            { value: "crop", label: "Crop" },
            { value: "fit", label: "Fit" },
            { value: "stretch", label: "Stretch" },
          ]}
        />
        <Slider
          label="Zoom"
          value={frame.zoom}
          onChange={(zoom) => setFrame({ ...frame, zoom })}
          min={1}
          max={ZOOM_MAX}
          step={0.05}
          unit="×"
        />
      </div>
    </div>
  );
}
