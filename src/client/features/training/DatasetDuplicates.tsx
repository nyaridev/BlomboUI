/**
 * What the duplicate check found in a dataset (services/training/duplicates.ts), above its images:
 * each group (duplicateGroups.ts) as the picture to keep and every copy or cut-out of it, with
 * Compare (the two in ImageCompareDialog), a click to see one in the one-by-one view, and moving
 * any of them to the trash. The check runs on the server whenever the dataset's files change;
 * while it runs again, the last answer stays.
 */
import { IconButton, ImageCompareDialog, Notice, Spinner } from "@client/ui";
import type { DatasetImage } from "@shared/training";
import { useState } from "react";
import type { DuplicateGroup } from "./duplicateGroups";

const size = (i: DatasetImage) => (i.width && i.height ? `${i.width} × ${i.height}` : "");

export function DuplicatesNotice({
  groups,
  checking,
  images,
  onOpen,
  onRemove,
}: {
  groups: DuplicateGroup[];
  /** A check is running (the first, or again after a change). */
  checking: boolean;
  images: DatasetImage[];
  onOpen: (file: string) => void;
  onRemove: (image: DatasetImage) => void;
}) {
  const [open, setOpen] = useState(false);
  const [comparing, setComparing] = useState<[DatasetImage, DatasetImage] | null>(null);
  const byFile = new Map(images.map((i) => [i.file, i]));

  if (!groups.length)
    return checking ? (
      <span className="flex items-center gap-2 text-xs text-fg-3">
        <Spinner size={12} />
        Checking for duplicates…
      </span>
    ) : null;

  const copies = groups.reduce((n, g) => n + g.others.length, 0);
  return (
    <Notice
      tone="warning"
      title={`${copies} duplicate${copies === 1 ? "" : "s"} of ${groups.length} picture${groups.length === 1 ? "" : "s"}`}
      actions={
        <button
          type="button"
          onClick={() => setOpen(!open)}
          className="rounded-sm text-xs text-fg-2 underline-offset-2 hover:text-fg hover:underline focus-ring"
        >
          {open ? "Hide" : "Show them"}
        </button>
      }
    >
      {checking ? "Checking again… " : null}
      Copies, mirror images and cut-outs train the same picture more than once. Keep the best one.
      {open ? (
        <ul className="scroll-quiet mt-3 flex max-h-80 flex-col gap-2 overflow-y-auto">
          {groups.map((g) => {
            const keep = byFile.get(g.keep);
            if (!keep) return null;
            return (
              <li key={g.keep} className="flex flex-col gap-1.5 rounded-md bg-surface/60 p-1.5">
                <Row
                  image={keep}
                  label={`Largest · ${size(keep)}`}
                  onOpen={() => onOpen(keep.file)}
                  onRemove={() => onRemove(keep)}
                />
                {g.others.map((o) => {
                  const image = byFile.get(o.file);
                  return image ? (
                    <Row
                      key={o.file}
                      image={image}
                      label={`${o.label} · ${size(image)}`}
                      indent
                      onOpen={() => onOpen(image.file)}
                      onCompare={() => setComparing([keep, image])}
                      onRemove={() => onRemove(image)}
                    />
                  ) : null;
                })}
              </li>
            );
          })}
        </ul>
      ) : null}
      {comparing ? (
        <ImageCompareDialog
          a={{ src: comparing[0].url, label: comparing[0].file }}
          b={{ src: comparing[1].url, label: comparing[1].file }}
          title="Compare duplicates"
          onClose={() => setComparing(null)}
        />
      ) : null}
    </Notice>
  );
}

function Row({
  image,
  label,
  indent,
  onOpen,
  onCompare,
  onRemove,
}: {
  image: DatasetImage;
  label: string;
  indent?: boolean;
  onOpen: () => void;
  onCompare?: () => void;
  onRemove: () => void;
}) {
  return (
    <div className={indent ? "flex items-center gap-2.5 pl-6" : "flex items-center gap-2.5"}>
      <button
        type="button"
        onClick={onOpen}
        aria-label={`Show ${image.file}`}
        className="size-10 shrink-0 overflow-hidden rounded-sm bg-sunken focus-ring"
      >
        <img src={image.thumb} alt="" loading="lazy" className="size-full object-cover" />
      </button>
      <span className="flex min-w-0 flex-1 flex-col gap-0.5 text-xs">
        <span className="truncate font-mono text-fg">{image.file}</span>
        <span className="truncate text-fg-3 tabular">{label}</span>
      </span>
      {onCompare ? (
        <IconButton icon="compare" size="sm" label="Compare with the largest" onClick={onCompare} />
      ) : null}
      <IconButton
        icon="trash"
        size="sm"
        label={`Move ${image.file} and its caption to the trash`}
        onClick={onRemove}
      />
    </div>
  );
}
