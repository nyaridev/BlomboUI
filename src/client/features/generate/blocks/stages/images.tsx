/**
 * Picking a stage image (ControlNet's units, the first pass's image to image) or video (Continue
 * a video): the gallery picker, the last finished output, and the buttons a stage panel shows for
 * them (`useImageSources`: icons beside a picture, a drop zone and two buttons without one).
 */

import { Grid } from "@client/features/gallery/Grid";
import {
  allOrigins,
  type GallerySort,
  galleryQuery,
  newSeed,
} from "@client/features/gallery/state";
import { FacetChip, OriginChip, RatingChip } from "@client/features/gallery/Toolbar";
import { api } from "@client/lib/api";
import { cn } from "@client/lib/cn";
import { useDebounced } from "@client/lib/hooks";
import { useLive } from "@client/lib/live";
import { useGalleryFacets, useGalleryImages } from "@client/lib/queries";
import {
  Button,
  Chip,
  Dialog,
  DropZone,
  EmptyState,
  IconButton,
  Select,
  Spinner,
  TextField,
  toast,
} from "@client/ui";
import { IMAGE_ORIGINS, type ImageOrigin, mediaOf } from "@shared/gallery";
import type { StageImage } from "@shared/workflow/stages";
import { type CSSProperties, type ReactNode, useCallback, useMemo, useRef, useState } from "react";

const IMAGE_ACCEPT = "image/png,image/jpeg,image/webp";
const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** The newest finished run's first saved picture (videos can't be a stage image), or null. */
export function useLastOutput() {
  return useLive((s) => {
    for (const j of s.queue.jobs)
      if (j.state === "done") {
        const pictures = j.images.filter((i) => mediaOf(i.filename) === "image");
        const img = pictures.find((i) => i.type === "output") ?? pictures[0];
        if (img) return img;
      }
    return null;
  });
}

/** The newest finished run's saved video or song, or null. */
export function useLastMedia(media: "video" | "audio") {
  return useLive((s) => {
    for (const j of s.queue.jobs)
      if (j.state === "done") {
        const file = j.images.find((i) => i.type === "output" && mediaOf(i.filename) === media);
        if (file) return file;
      }
    return null;
  });
}

export const useLastVideo = () => useLastMedia("video");

/**
 * Adding a stage image three ways: a file, the gallery, the last output. Put `picker` (the file
 * input and the gallery dialog) in the tree once, and show `ImageSourceIcons` or
 * `ImageSourceEmpty`.
 */
export function useImageSources(onImage: (image: StageImage) => void) {
  const [busy, setBusy] = useState(false);
  const [picking, setPicking] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const last = useLastOutput();
  const add = async (work: () => Promise<StageImage>) => {
    setBusy(true);
    try {
      onImage(await work());
    } catch (e) {
      toast(message(e), "error");
    } finally {
      setBusy(false);
    }
  };
  const picker: ReactNode = (
    <>
      <input
        ref={input}
        type="file"
        accept={IMAGE_ACCEPT}
        hidden
        onChange={(e) => {
          const f = e.target.files?.[0];
          e.target.value = "";
          if (f) void add(() => api.uploadStageImage(f, f.name));
        }}
      />
      <GalleryPicker
        open={picking}
        onOpenChange={setPicking}
        onPick={(id) => {
          setPicking(false);
          void add(() => api.stageImageFromGallery(id));
        }}
      />
    </>
  );
  return {
    busy,
    hasLast: Boolean(last),
    upload: (f: File) => void add(() => api.uploadStageImage(f, f.name)),
    fromLast: () => last && void add(() => api.stageImageFromOutput(last)),
    pick: () => setPicking(true),
    browse: () => input.current?.click(),
    picker,
  };
}
export type ImageSources = ReturnType<typeof useImageSources>;

/** Beside a picture: where else it can come from, as icons, and Remove. */
export function ImageSourceIcons({
  sources,
  onRemove,
  className,
}: {
  sources: ImageSources;
  onRemove: () => void;
  className?: string;
}) {
  return (
    <div className={cn("flex justify-end gap-0.5", className)}>
      <IconButton
        icon="gallery"
        label="Pick one from the gallery"
        size="sm"
        disabled={sources.busy}
        onClick={sources.pick}
      />
      <IconButton
        icon="image"
        label={sources.hasLast ? "Use the last output" : "No output yet"}
        size="sm"
        disabled={sources.busy || !sources.hasLast}
        onClick={sources.fromLast}
      />
      <IconButton
        icon="upload"
        label="Replace it with a file"
        size="sm"
        disabled={sources.busy}
        onClick={sources.browse}
      />
      <IconButton icon="x" label="Remove the image" size="sm" onClick={onRemove} />
    </div>
  );
}

/**
 * Without a picture: a drop zone (just its icon), From gallery and Last output. `box` sizes the
 * drop zone like the picture it stands in for, so adding one doesn't change the panel's height.
 */
export function ImageSourceEmpty({ sources, box }: { sources: ImageSources; box?: CSSProperties }) {
  return (
    <>
      <div className="mx-auto w-full" style={box}>
        <DropZone
          iconOnly
          busy={sources.busy}
          accept={IMAGE_ACCEPT}
          title="Drop an image or click to pick one"
          onFile={sources.upload}
          className={box ? "h-full" : undefined}
        />
      </div>
      <div className="grid grid-cols-2 gap-1.5">
        <Button size="sm" icon="gallery" disabled={sources.busy} onClick={sources.pick}>
          From gallery
        </Button>
        <Button
          size="sm"
          icon="image"
          disabled={sources.busy || !sources.hasLast}
          title={sources.hasLast ? undefined : "Generate something first"}
          onClick={sources.fromLast}
        >
          Last output
        </Button>
      </div>
    </>
  );
}

/**
 * Pick an image (or a video) from the gallery: the gallery's own justified grid, loading more as
 * it scrolls, with its search and filters (model, LoRA, rating, where it's from, favorites) and
 * sort. The filters live only while the picker is open.
 */
export function GalleryPicker({
  open,
  onOpenChange,
  onPick,
  media = "image",
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onPick: (id: number) => void;
  media?: "image" | "video" | "audio";
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange} title={PICK_TITLES[media].pick} width={1180}>
      {open ? <PickerBody media={media} onPick={onPick} /> : null}
    </Dialog>
  );
}

const PICK_TITLES = {
  image: { pick: "Pick an image", empty: "No images yet" },
  video: { pick: "Pick a video", empty: "No videos yet" },
  audio: { pick: "Pick a song", empty: "No songs yet" },
};

const noop = () => undefined;

function PickerBody({
  media,
  onPick,
}: {
  media: "image" | "video" | "audio";
  onPick: (id: number) => void;
}) {
  const [q, setQ] = useState("");
  const [model, setModel] = useState<string | null>(null);
  const [lora, setLora] = useState<string | null>(null);
  const [rating, setRating] = useState(0);
  const [origins, setOrigins] = useState<ImageOrigin[]>([...IMAGE_ORIGINS]);
  const [favorites, setFavorites] = useState(false);
  const [sort, setSort] = useState<GallerySort>("newest");
  const [seed] = useState(newSeed);
  const search = useDebounced(q, 250);
  const query = galleryQuery(
    {
      library: "all",
      favorites,
      since: null,
      model,
      lora,
      sort,
      seed,
      rating,
      tag: null,
      collection: null,
      origins,
    },
    search,
  );
  const images = useGalleryImages({ ...query, media });
  const facets = useGalleryFacets("all");
  const items = useMemo(() => images.data?.pages.flatMap((p) => p.items) ?? [], [images.data]);
  const total = images.data?.pages[0]?.total ?? 0;
  const { fetchNextPage } = images;
  const loadMore = useCallback(() => void fetchNextPage(), [fetchNextPage]);
  const filtered =
    Boolean(search.trim()) ||
    favorites ||
    Boolean(model || lora) ||
    rating > 0 ||
    !allOrigins(origins);
  return (
    <div className="flex h-[min(72vh,760px)] flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <TextField
          autoFocus
          icon="search"
          size="sm"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          onClear={() => setQ("")}
          placeholder="Search"
          aria-label="Search the gallery"
          className="w-56"
        />
        <FacetChip
          icon="models"
          label="Model"
          value={model}
          options={facets.data?.models}
          onChange={setModel}
        />
        <FacetChip
          icon="layers"
          label="LoRA"
          value={lora}
          options={facets.data?.loras}
          onChange={setLora}
        />
        <RatingChip value={rating} onChange={setRating} />
        <OriginChip value={origins} onChange={setOrigins} />
        <Chip size="sm" icon="heart" selected={favorites} onClick={() => setFavorites(!favorites)}>
          Favorites
        </Chip>
        <span className="ml-auto font-mono text-xs text-fg-3 tabular" aria-live="polite">
          {images.data ? total.toLocaleString() : ""}
        </span>
        <Select<GallerySort>
          size="sm"
          value={sort}
          onChange={setSort}
          label="Sort"
          className="w-[136px]"
          options={[
            { value: "newest", label: "Newest first", icon: "sort" },
            { value: "oldest", label: "Oldest first", icon: "sort" },
            { value: "rating", label: "Best rated", icon: "star" },
            { value: "random", label: "Shuffled", icon: "shuffle" },
          ]}
        />
      </div>
      {images.isLoading ? (
        <div className="grid flex-1 place-items-center">
          <Spinner />
        </div>
      ) : items.length === 0 ? (
        <EmptyState
          className="flex-1"
          icon="gallery"
          title={filtered ? "No matches" : PICK_TITLES[media].empty}
        />
      ) : (
        <div className="-mx-5 -mb-5 flex min-h-0 flex-1 flex-col">
          <Grid
            items={items}
            total={total}
            layout="justified"
            size={200}
            byDay={false}
            featured={[]}
            hasMore={Boolean(images.hasNextPage)}
            loadingMore={images.isFetchingNextPage}
            onLoadMore={loadMore}
            onOpen={onPick}
            onMenu={noop}
            onUseSettings={noop}
          />
        </div>
      )}
    </div>
  );
}
