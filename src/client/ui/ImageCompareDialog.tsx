/**
 * Two picked images in a dialog, with the three ways to compare them (flip first: the eye
 * catches a difference in place) and a line on how the picked way works. Compare's results
 * and Training's samples open it.
 */
import { useState } from "react";
import { Dialog } from "./Dialog";
import { type CompareMode, type CompareSide, ImageCompare } from "./ImageCompare";
import { Segmented } from "./toggles";

const MODES: Array<{ value: CompareMode; label: string }> = [
  { value: "flip", label: "Flip" },
  { value: "slider", label: "Slider" },
  { value: "side", label: "Side by side" },
];

export function ImageCompareDialog({
  a,
  b,
  onClose,
  title = "Compare two images",
}: {
  a: CompareSide;
  b: CompareSide;
  onClose: () => void;
  title?: string;
}) {
  const [mode, setMode] = useState<CompareMode>("flip");
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()} title={title} width={1200}>
      <div className="flex flex-col gap-3">
        <Segmented
          size="sm"
          label="How to compare"
          options={MODES}
          value={mode}
          onChange={setMode}
        />
        <ImageCompare mode={mode} a={a} b={b} className="h-[62svh]" />
        <p className="text-xs text-fg-4">
          {mode === "flip"
            ? "Click the image (or press Space) to switch between them and see what changes."
            : mode === "slider"
              ? "Drag the line, or move it with ← →."
              : "A on the left, B on the right."}
        </p>
      </div>
    </Dialog>
  );
}
