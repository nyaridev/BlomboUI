/**
 * Stars and the heart for a result in Generate's full-screen viewer, as the gallery's lightbox
 * shows them with its details hidden. They act on the result's gallery row (found by its ComfyUI
 * file), so they're the same marks the gallery shows. Keys while the viewer is open: F favorite,
 * 1–5 stars, 0 clears.
 */
import { useHotkey } from "@client/lib/hooks";
import { useFavorite, useOutputImage, useRateImages } from "@client/lib/queries";
import { IconButton, StarRating } from "@client/ui";
import type { ComfyFileRef } from "@shared/comfy";
import { useEffect } from "react";

const NOT_YET = "The gallery hasn't found this image yet";

export function ResultMarks({ file }: { file: ComfyFileRef }) {
  const image = useOutputImage(file).data ?? null;
  const favorite = useFavorite();
  const rate = useRateImages();
  const toggle = () => {
    if (image) favorite.mutate({ ids: [image.id], favorite: !image.favorite });
  };
  useHotkey("f", toggle);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
      if (!image || e.ctrlKey || e.metaKey || e.altKey || !/^[0-5]$/.test(e.key)) return;
      e.preventDefault();
      rate.mutate({ ids: [image.id], rating: Number(e.key) });
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [image, rate]);

  return (
    <span className="flex items-center gap-0.5" title={image ? undefined : NOT_YET}>
      <StarRating
        size="sm"
        value={image?.rating ?? 0}
        readOnly={!image}
        onChange={(rating) => image && rate.mutate({ ids: [image.id], rating })}
        className="mr-1"
      />
      <IconButton
        icon="heart"
        label={image?.favorite ? "Remove from favorites" : "Add to favorites"}
        shortcut="F"
        disabled={!image}
        onClick={toggle}
        className={
          image?.favorite ? "text-pink-ink [&_svg]:fill-current" : "text-fg-2 hover:text-fg"
        }
      />
    </span>
  );
}
