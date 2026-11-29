/**
 * Settings → Trash (shared/trash.ts): what the profile's trash holds, one card per kind of thing
 * Blombo moves there, with its file count and size. A card opens its folder in the file manager
 * or is emptied, which deletes its files for good after asking; Empty trash does every card.
 * Clicking a card loads its items and then opens it on them (so it unfolds to its full height in
 * one move), in a list that only draws the rows on screen, each with its picture when it has one. Gallery images, a dataset's removed images,
 * datasets, training jobs and workflows have Restore, which puts one back where it was; the rest
 * go back by hand from the folder.
 */
import type { IconName } from "@client/icons/Icon";
import { Icon } from "@client/icons/Icon";
import { api } from "@client/lib/api";
import { formatBytes } from "@client/lib/number";
import { qk, useProfileTrash, useTrashItems } from "@client/lib/queries";
import { useSession } from "@client/lib/session";
import {
  Button,
  Collapsible,
  Dialog,
  EmptyState,
  IconButton,
  Notice,
  Skeleton,
  toast,
} from "@client/ui";
import type { TrashItem, TrashSection } from "@shared/trash";
import { useQueryClient } from "@tanstack/react-query";
import { useVirtualizer } from "@tanstack/react-virtual";
import { useRef, useState } from "react";
import { PageHeader } from "./common";

/** The trash's folders Blombo makes; any other shows under its own name. */
const KINDS: Record<string, { label: string; icon: IconName }> = {
  gallery: { label: "Gallery images", icon: "gallery" },
  training: { label: "Training jobs, datasets and removed images", icon: "activity" },
  workflows: { label: "Workflows", icon: "workflow" },
  wildcards: { label: "Wildcards", icon: "wildcards" },
  "wildcard-pictures": { label: "Wildcard pictures", icon: "wildcards" },
  "model-pictures": { label: "Model pictures", icon: "models" },
  leftovers: { label: "Leftovers", icon: "eraser" },
  batch: { label: "Batch results", icon: "stack" },
  compare: { label: "Comparisons", icon: "compare" },
  tags: { label: "Tag lists", icon: "tag" },
};
const kindOf = (id: string) => KINDS[id] ?? { label: id, icon: "folder" as const };
const count = (n: number) => `${n.toLocaleString()} ${n === 1 ? "file" : "files"}`;
const holds = (s: { files: number; bytes: number }) =>
  `${count(s.files)} · ${formatBytes(s.bytes)}`;

/** What shows what a section's restored items are, so those views read them again. */
const SHOWN_BY: Record<string, string[][]> = {
  gallery: [["gallery"]],
  training: [["training"], ["training-datasets"], ["dataset-groups"]],
  workflows: [["workflows"]],
};

const ROW = 52;

export function TrashPage() {
  const report = useProfileTrash();
  const qc = useQueryClient();
  const profileId = useSession((s) => s.profileId);
  const sections = report.data?.sections ?? [];
  const total = sections.reduce(
    (t, s) => ({ files: t.files + s.files, bytes: t.bytes + s.bytes }),
    { files: 0, bytes: 0 },
  );
  /** What Empty asks about: one section, or "all". */
  const [asking, setAsking] = useState<TrashSection | "all" | null>(null);
  const [emptying, setEmptying] = useState(false);

  /** The trash changed: the cards, the open ones' items, and the views that show what was in it. */
  const changed = (keys: string[][]) => {
    void qc.invalidateQueries({ queryKey: qk.profileTrash(profileId) });
    for (const queryKey of keys) void qc.invalidateQueries({ queryKey });
  };

  const open = (section?: string) =>
    void api.openProfileTrash(section).catch((e: Error) => toast(e.message, "error"));

  const empty = async () => {
    if (!asking) return;
    setEmptying(true);
    try {
      const { deleted } = await api.emptyProfileTrash(asking === "all" ? undefined : asking.id);
      toast(`Deleted ${count(deleted)} for good.`, "success");
    } catch (e) {
      toast((e as Error).message, "error");
    } finally {
      setEmptying(false);
      setAsking(null);
      // Gallery → Trash and the datasets' Removed counts show what was in there.
      changed([["gallery"], ["training-datasets"]]);
    }
  };

  const what = asking === "all" ? total : asking;
  return (
    <>
      <PageHeader title="Trash" />
      {report.isLoading ? (
        <div className="flex flex-col gap-2">
          <Skeleton className="h-11" />
          <Skeleton className="h-11" />
        </div>
      ) : report.error ? (
        <EmptyState
          icon="errors"
          tone="warning"
          title="Couldn't read the trash"
          text={report.error.message}
        />
      ) : sections.length === 0 ? (
        <EmptyState icon="trash" title="The trash is empty" />
      ) : (
        <div className="flex flex-col gap-3">
          <div className="flex flex-wrap items-center justify-between gap-3 px-1">
            <span className="text-sm text-fg-2 tabular">{holds(total)}</span>
            <div className="flex gap-2">
              <Button size="sm" icon="folder-open" onClick={() => open()}>
                Open folder
              </Button>
              <Button size="sm" variant="danger" icon="trash" onClick={() => setAsking("all")}>
                Empty trash
              </Button>
            </div>
          </div>
          {sections.map((s) => (
            <Section
              key={s.id}
              section={s}
              onOpenFolder={() => open(s.id)}
              onEmpty={() => setAsking(s)}
              onRestored={() => changed(SHOWN_BY[s.id] ?? [])}
            />
          ))}
        </div>
      )}
      <Dialog
        open={asking !== null}
        onOpenChange={(o) => !o && !emptying && setAsking(null)}
        title={
          asking === "all" || !asking ? "Empty the trash?" : `Empty ${kindOf(asking.id).label}?`
        }
        width={440}
        footer={
          <>
            <Button variant="ghost" disabled={emptying} onClick={() => setAsking(null)}>
              Cancel
            </Button>
            <Button variant="danger" icon="trash" loading={emptying} onClick={() => void empty()}>
              Delete for good
            </Button>
          </>
        }
      >
        <p className="text-sm text-fg-2 tabular">
          {what ? `${holds(what)} will be deleted for good.` : null}
        </p>
      </Dialog>
    </>
  );
}

/** One kind's card. A click asks for its items; it opens when they're here. */
function Section({
  section,
  onOpenFolder,
  onEmpty,
  onRestored,
}: {
  section: TrashSection;
  onOpenFolder: () => void;
  onEmpty: () => void;
  onRestored: () => void;
}) {
  const kind = kindOf(section.id);
  const [wanted, setWanted] = useState(false);
  const query = useTrashItems(section.id, wanted);
  return (
    <Collapsible
      title={kind.label}
      icon={kind.icon}
      subtitle={<span className="tabular">{holds(section)}</span>}
      // Opened on a loading row it would unfold to that, then jump to the list's height.
      open={wanted && !query.isLoading}
      onOpenChange={setWanted}
      actions={
        <>
          <IconButton
            icon="folder-open"
            size="sm"
            label={`Open the folder of ${kind.label}`}
            onClick={onOpenFolder}
          />
          <IconButton icon="trash" size="sm" label={`Empty ${kind.label}`} onClick={onEmpty} />
        </>
      }
    >
      <Items section={section.id} query={query} onRestored={onRestored} />
    </Collapsible>
  );
}

/** An open section's items: picture, name, size, and Restore for the kinds that have one. */
function Items({
  section,
  query,
  onRestored,
}: {
  section: string;
  query: ReturnType<typeof useTrashItems>;
  onRestored: () => void;
}) {
  const items = query.data?.items ?? [];
  const scroller = useRef<HTMLDivElement>(null);
  const virtual = useVirtualizer({
    count: items.length,
    getScrollElement: () => scroller.current,
    estimateSize: () => ROW,
    overscan: 8,
  });
  const [restoring, setRestoring] = useState<string | null>(null);

  const restore = async (item: TrashItem) => {
    setRestoring(item.id);
    try {
      const { name } = await api.restoreTrashItem(section, item.id);
      toast(`Put back ${name}.`, "success");
      onRestored();
    } catch (e) {
      toast((e as Error).message, "error");
    } finally {
      setRestoring(null);
    }
  };

  if (query.error)
    return (
      <Notice tone="danger" title="Couldn't list what's in here">
        {query.error.message}
      </Notice>
    );
  return (
    <div ref={scroller} className="scroll-quiet max-h-[26rem] overflow-y-auto">
      <div className="relative" style={{ height: virtual.getTotalSize() }}>
        {virtual.getVirtualItems().map((row) => {
          const item = items[row.index];
          if (!item) return null;
          const meta = [
            item.detail,
            item.files > 1 ? count(item.files) : "",
            formatBytes(item.bytes),
          ].filter(Boolean);
          return (
            <div
              key={item.id}
              className="absolute inset-x-0 flex items-center gap-3 pr-1"
              style={{ height: ROW, transform: `translateY(${row.start}px)` }}
            >
              {item.thumb ? (
                <img
                  src={item.thumb}
                  alt=""
                  loading="lazy"
                  draggable={false}
                  className="size-10 shrink-0 rounded-md bg-sunken object-cover"
                />
              ) : (
                <span className="grid size-10 shrink-0 place-items-center rounded-md bg-sunken text-fg-4">
                  <Icon name={item.files > 1 ? "folder" : "file"} size={16} />
                </span>
              )}
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="truncate text-sm text-fg" title={item.name}>
                  {item.name}
                </span>
                <span className="truncate text-xs text-fg-3 tabular">{meta.join(" · ")}</span>
              </span>
              {item.restorable ? (
                <Button
                  size="sm"
                  variant="ghost"
                  icon="restore"
                  loading={restoring === item.id}
                  disabled={restoring !== null}
                  onClick={() => void restore(item)}
                >
                  Restore
                </Button>
              ) : null}
            </div>
          );
        })}
      </div>
    </div>
  );
}
