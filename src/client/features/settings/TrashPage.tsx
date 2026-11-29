/**
 * Settings → Trash (shared/trash.ts): what the profile's trash holds, one row per kind of thing
 * Blombo moves there, with its file count and size. A row opens its folder in the file manager or
 * is emptied, which deletes its files for good after asking; Empty trash does every row. Gallery
 * images are put back in Gallery → Trash (Restore…); a dataset's removed images in its Removed
 * view; the rest by hand from the folder.
 */
import type { IconName } from "@client/icons/Icon";
import { Icon } from "@client/icons/Icon";
import { api } from "@client/lib/api";
import { formatBytes } from "@client/lib/number";
import { qk, useProfileTrash } from "@client/lib/queries";
import { useSession } from "@client/lib/session";
import { Button, Dialog, EmptyState, IconButton, Panel, Skeleton, toast } from "@client/ui";
import type { TrashSection } from "@shared/trash";
import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { useGalleryUi } from "../gallery/state";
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
const holds = (s: { files: number; bytes: number }) =>
  `${s.files.toLocaleString()} ${s.files === 1 ? "file" : "files"} · ${formatBytes(s.bytes)}`;

export function TrashPage() {
  const report = useProfileTrash();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const profileId = useSession((s) => s.profileId);
  const sections = report.data?.sections ?? [];
  const total = sections.reduce(
    (t, s) => ({ files: t.files + s.files, bytes: t.bytes + s.bytes }),
    { files: 0, bytes: 0 },
  );
  /** What Empty asks about: one section, or "all". */
  const [asking, setAsking] = useState<TrashSection | "all" | null>(null);
  const [emptying, setEmptying] = useState(false);

  const open = (section?: string) =>
    void api.openProfileTrash(section).catch((e: Error) => toast(e.message, "error"));

  const empty = async () => {
    if (!asking) return;
    setEmptying(true);
    try {
      const { deleted } = await api.emptyProfileTrash(asking === "all" ? undefined : asking.id);
      toast(
        `Deleted ${deleted.toLocaleString()} ${deleted === 1 ? "file" : "files"} for good.`,
        "success",
      );
    } catch (e) {
      toast((e as Error).message, "error");
    } finally {
      setEmptying(false);
      setAsking(null);
      await report.refetch();
      // Gallery → Trash and the datasets' Removed counts show what was in there.
      void qc.invalidateQueries({ queryKey: qk.galleryTrash(profileId) });
      void qc.invalidateQueries({ queryKey: qk.trainingDatasets(profileId) });
    }
  };

  const showGalleryTrash = () => {
    if (!profileId) return;
    useGalleryUi.getState().set({ view: "trash" });
    void navigate({ to: "/p/$profileId/$view", params: { profileId, view: "gallery" } });
  };

  const what = asking === "all" ? total : asking;
  return (
    <>
      <PageHeader title="Trash" />
      {report.isLoading ? (
        <div className="flex flex-col gap-2">
          <Skeleton className="h-12" />
          <Skeleton className="h-12" />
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
          <Panel className="flex flex-col divide-y divide-line">
            {sections.map((s) => {
              const kind = kindOf(s.id);
              return (
                <div key={s.id} className="flex items-center gap-3 px-4 py-3 max-lg:px-3">
                  <Icon name={kind.icon} size={16} className="shrink-0 text-fg-3" />
                  <span className="flex min-w-0 flex-1 flex-col">
                    <span className="truncate text-sm text-fg">{kind.label}</span>
                    <span className="text-xs text-fg-3 tabular">{holds(s)}</span>
                  </span>
                  {s.id === "gallery" ? (
                    <Button size="sm" variant="ghost" icon="restore" onClick={showGalleryTrash}>
                      Restore…
                    </Button>
                  ) : null}
                  <IconButton
                    icon="folder-open"
                    size="sm"
                    label={`Open the folder of ${kind.label}`}
                    onClick={() => open(s.id)}
                  />
                  <IconButton
                    icon="trash"
                    size="sm"
                    label={`Empty ${kind.label}`}
                    onClick={() => setAsking(s)}
                  />
                </div>
              );
            })}
          </Panel>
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
