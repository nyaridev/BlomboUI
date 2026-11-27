/**
 * The Design Lab's CropBox: the Mask section's sample with a crop box, free or at a ratio, against
 * a smallest side (red under it), and the read-only look a saved crop has in the one-by-one view.
 * Kept out of DesignLab.tsx, which is long.
 */
import { CropBox, NumberField, type Rect, Segmented } from "@client/ui";
import { useState } from "react";
import { SAMPLE } from "./MaskLab";

const SIZE = { width: 512, height: 640 };

export function CropLab() {
  const [rect, setRect] = useState<Rect>({ x: 56, y: 80, w: 400, h: 400 });
  const [ratio, setRatio] = useState<"free" | "square">("free");
  const [min, setMin] = useState({ width: 384, height: 448 });
  return (
    <div className="flex max-w-xl flex-col gap-3">
      <div className="grid h-72 grid-cols-[2fr_1fr] gap-3">
        <CropBox
          src={SAMPLE}
          alt="Sample"
          size={SIZE}
          value={rect}
          onChange={setRect}
          ratio={ratio === "square" ? 1 : null}
          min={min}
          className="rounded-md bg-sunken p-2"
        />
        <CropBox
          readOnly
          src={SAMPLE}
          alt="Sample"
          size={SIZE}
          value={rect}
          className="rounded-md bg-sunken"
        />
      </div>
      <div className="flex flex-wrap items-end gap-3">
        <Segmented
          size="sm"
          label="Shape"
          value={ratio}
          onChange={setRatio}
          options={[
            { value: "free", label: "Free" },
            { value: "square", label: "1:1" },
          ]}
        />
        <NumberField
          size="sm"
          label="Smallest width"
          value={min.width}
          onChange={(width) => setMin({ ...min, width })}
          min={16}
          max={512}
          className="w-28"
        />
        <NumberField
          size="sm"
          label="Smallest height"
          value={min.height}
          onChange={(height) => setMin({ ...min, height })}
          min={16}
          max={640}
          className="w-28"
        />
      </div>
    </div>
  );
}
