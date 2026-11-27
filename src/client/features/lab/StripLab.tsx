/**
 * The Design Lab's ImageStrip: thirty tiles from the sample pictures, the picked one framed, side
 * buttons that stop at either end (and a strip that wraps around), the mouse wheel scrolling it.
 * Kept out of DesignLab.tsx, which is long.
 */
import { type CarouselImage, ImageStrip } from "@client/ui";
import { useState } from "react";

export function StripLab({ samples }: { samples: CarouselImage[] }) {
  const [index, setIndex] = useState(3);
  const [looped, setLooped] = useState(0);
  if (!samples.length) return null;
  const pick = (i: number) => samples[i % samples.length] as CarouselImage;
  const tile = (i: number) => (
    <img src={pick(i).thumb} alt="" className="absolute inset-0 h-full w-full object-cover" />
  );
  return (
    <div className="flex w-full max-w-md flex-col gap-3">
      <ImageStrip
        count={30}
        index={index}
        onIndex={setIndex}
        tileLabel={(i) => `Sample ${i + 1}`}
        renderTile={tile}
      />
      <ImageStrip
        count={4}
        index={looped}
        onIndex={setLooped}
        wrap
        tile={{ width: 44, height: 56 }}
        tileLabel={(i) => `Sample ${i + 1}`}
        renderTile={tile}
      />
    </div>
  );
}
