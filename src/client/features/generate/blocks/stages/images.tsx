/**
 * Picking a stage image (ControlNet's units, the first pass's image to image) or video (Continue
 * a video): the gallery picker and the last finished output.
 */

import { Grid } from "@client/features/gallery/Grid";
import {
  allOrigins,
  type GallerySort,
  galleryQuery,
  newSeed,
} from "@client/features/gallery/state";
import { FacetChip, OriginChip, RatingChip } from "@client/features/gallery/Toolbar";
import { useDebounced } from "@client/lib/hooks";
import { useLive } from "@client/lib/live";
import { useGalleryFacets, useGalleryImages } from "@client/lib/queries";
import { Chip, Dialog, EmptyState, Select, Spinner, TextField } from "@client/ui";
import { IMAGE_ORIGINS, type ImageOrigin, mediaOf } from "@shared/gallery";
import { useCallback, useMemo, useState } from "react";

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

/** The newest finished run's saved video, or null. */
export function useLastVideo() {
  return useLive((s) => {
    for (const j of s.queue.jobs)
      if (j.state === "done") {
        const video = j.images.find((i) => i.type === "output" && mediaOf(i.filename) === "video");
        if (video) return video;
      }
    return null;
  });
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
  media?: "image" | "video";
}) {
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={media === "video" ? "Pick a video" : "Pick an image"}
      width={1180}
    >
      {open ? <PickerBody media={media} onPick={onPick} /> : null}
    </Dialog>
  );
}

const noop = () => undefined;

function PickerBody({ media, onPick }: { media: "image" | "video"; onPick: (id: number) => void }) {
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
          title={filtered ? "No matches" : media === "video" ? "No videos yet" : "No images yet"}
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
