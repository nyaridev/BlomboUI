/**
 * The duplicate check in a dataset's panel (services/training/duplicates.ts). Find duplicates
 * starts it on the server; its progress (images read, then pairs compared) comes over the live bus
 * into `useDatasetDuplicates`, and Stop ends it. What it found shows as a notice above the images
 * and as the Duplicates view: each group (duplicateGroups.ts) as the picture to keep and every copy
 * or cut-out of it, large enough to judge, with Keep this, Compare and Remove. Remove all
 * duplicates and a group's Remove copies move the plain copies of the kept pictures to Removed
 * (removableCopies) after asking.
 */
import { Icon } from "@client/icons/Icon";
import { api } from "@client/lib/api";
import { cn } from "@client/lib/cn";
import { formatBytes } from "@client/lib/number";
import { qk, queryClient, useDatasetDuplicates } from "@client/lib/queries";
import { useSession } from "@client/lib/session";
import {
  Button,
  Dialog,
  IconButton,
  ImageCompareDialog,
  Notice,
  Panel,
  ProgressBar,
  toast,
} from "@client/ui";
import {
  type DatasetImage,
  DUPLICATE_PHASES,
  type DuplicateCheckState,
  type DuplicatePhase,
} from "@shared/training";
import { useState } from "react";
import { type DuplicateGroup, removableCopies } from "./duplicateGroups";

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
const PHASE_LABEL: Record<DuplicatePhase, string> = {
  reading: "Reading images",
  finding: "Finding candidates",
  comparing: "Comparing candidates",
};
const size = (i: DatasetImage) => (i.width && i.height ? `${i.width} × ${i.height}` : "");

/**
 * A dataset's duplicate check, and starting or stopping it. The live messages are the truth: a
 * start shows as running before it's sent (a reply could arrive after the check has finished), and
 * a stop answers once the check has stopped.
 */
export function useDuplicateCheck(name: string) {
  const profileId = useSession((s) => s.profileId);
  const query = useDatasetDuplicates(name);
  const key = qk.datasetDuplicates(profileId, name);
  const fail = (e: Error) => {
    toast(e.message, "error");
    void queryClient.invalidateQueries({ queryKey: key });
  };
  return {
    check: query.data ?? null,
    start: () => {
      queryClient.setQueryData<DuplicateCheckState>(key, (s) => ({
        running: true,
        phase: "reading",
        done: 0,
        total: 0,
        result: s?.result ?? null,
        error: null,
      }));
      void api.checkDatasetDuplicates(name).catch(fail);
    },
    stop: () =>
      void api
        .stopDatasetDuplicates(name)
        .then((s) => queryClient.setQueryData(key, s))
        .catch(fail),
  };
}

/** Under the panel's header: the check's progress, or what it found. */
export function DuplicateStatus({
  check,
  groups,
  images,
  showing,
  onStop,
  onShow,
  onRemoveAll,
}: {
  check: DuplicateCheckState | null;
  groups: DuplicateGroup[];
  images: DatasetImage[];
  /** The Duplicates view is on screen. */
  showing: boolean;
  onStop: () => void;
  onShow: () => void;
  onRemoveAll: () => void;
}) {
  if (!check) return null;
  if (check.running) {
    const now = DUPLICATE_PHASES.indexOf(check.phase);
    return (
      <Panel className="flex flex-col gap-2.5 p-3">
        <div className="flex items-center gap-3">
          <span className="flex-1 text-sm text-fg">Finding duplicates</span>
          <Button size="sm" variant="ghost" icon="stop" onClick={onStop}>
            Stop
          </Button>
        </div>
        {DUPLICATE_PHASES.map((phase, i) => {
          const value = i < now ? 1 : i > now ? 0 : check.total ? check.done / check.total : null;
          const count =
            i < now
              ? "Done"
              : i > now
                ? ""
                : check.total
                  ? `${check.done.toLocaleString()} of ${check.total.toLocaleString()}`
                  : "";
          return (
            <div key={phase} className={cn("flex flex-col gap-1", i > now && "opacity-50")}>
              <div className="flex items-center justify-between gap-3 text-xs">
                <span className="text-fg-2">{PHASE_LABEL[phase]}</span>
                <span className="text-fg-3 tabular">{count}</span>
              </div>
              <ProgressBar value={value} size="sm" label={PHASE_LABEL[phase]} />
            </div>
          );
        })}
      </Panel>
    );
  }
  if (check.error)
    return (
      <Notice tone="danger" title="The duplicate check stopped with an error">
        {check.error} Try Find duplicates again.
      </Notice>
    );
  const result = check.result;
  if (!result) return null;
  const checked = new Set(result.files);
  const added = images.filter((i) => !checked.has(i.file)).length;
  const since = `Checked in ${result.seconds < 0.1 ? "under 0.1" : result.seconds} s.${added ? ` ${plural(added, "image")} added since: Find duplicates again to include ${added === 1 ? "it" : "them"}.` : ""}`;
  if (!groups.length)
    return (
      <Notice
        tone="info"
        icon="check-circle"
        title={`No duplicates in ${plural(images.length - added, "image")}`}
      >
        {since}
      </Notice>
    );
  const copies = groups.reduce((n, g) => n + g.others.length, 0);
  const removable = removableCopies(groups).length;
  return (
    <Notice
      tone="warning"
      title={`${plural(copies, "duplicate")} of ${plural(groups.length, "picture")}`}
      actions={
        <div className="flex flex-wrap gap-2">
          {showing ? null : (
            <Button size="sm" variant="ghost" icon="duplicate" onClick={onShow}>
              Show them
            </Button>
          )}
          {removable ? (
            <Button size="sm" variant="ghost" icon="trash" onClick={onRemoveAll}>
              Remove all duplicates ({removable})
            </Button>
          ) : null}
        </div>
      }
    >
      Copies, mirror images and cut-outs train the same picture more than once. {since}
    </Notice>
  );
}

/** The Duplicates view: every group, its picture to keep first. */
export function DuplicatesView({
  groups,
  images,
  onOpen,
  onKeep,
  onRemove,
  onRemoveCopies,
}: {
  groups: DuplicateGroup[];
  images: DatasetImage[];
  onOpen: (file: string) => void;
  onKeep: (file: string) => void;
  onRemove: (image: DatasetImage) => void;
  onRemoveCopies: (group: DuplicateGroup) => void;
}) {
  const [comparing, setComparing] = useState<[DatasetImage, DatasetImage] | null>(null);
  const byFile = new Map(images.map((i) => [i.file, i]));
  return (
    <div className="scroll-quiet -mr-2 flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto pr-2">
      {groups.map((g) => {
        const keep = byFile.get(g.keep);
        if (!keep) return null;
        const removable = removableCopies([g]).length;
        return (
          <Panel
            key={g.keep}
            className="flex flex-col gap-3 p-3 [contain-intrinsic-size:auto_16rem] [content-visibility:auto]"
          >
            <div className="flex flex-wrap items-center gap-2">
              <span className="min-w-0 flex-1 truncate text-sm text-fg">
                <span className="font-mono">{g.keep}</span>
                <span className="text-fg-3"> and {plural(g.others.length, "duplicate")}</span>
              </span>
              {removable ? (
                <Button size="sm" variant="ghost" icon="trash" onClick={() => onRemoveCopies(g)}>
                  Remove copies ({removable})
                </Button>
              ) : null}
            </div>
            <ul className="grid grid-cols-[repeat(auto-fill,minmax(10rem,1fr))] gap-3 max-lg:grid-cols-[repeat(auto-fill,minmax(8rem,1fr))] max-lg:gap-2">
              <Tile
                image={keep}
                label="Keep"
                kept
                onOpen={() => onOpen(keep.file)}
                onRemove={() => onRemove(keep)}
              />
              {g.others.map((o) => {
                const image = byFile.get(o.file);
                return image ? (
                  <Tile
                    key={o.file}
                    image={image}
                    label={o.label}
                    alike={o.alike}
                    onOpen={() => onOpen(image.file)}
                    onKeep={() => onKeep(image.file)}
                    onCompare={() => setComparing([keep, image])}
                    onRemove={() => onRemove(image)}
                  />
                ) : null;
              })}
            </ul>
          </Panel>
        );
      })}
      {comparing ? (
        <ImageCompareDialog
          a={{ src: comparing[0].url, label: comparing[0].file }}
          b={{ src: comparing[1].url, label: comparing[1].file }}
          title="Compare duplicates"
          onClose={() => setComparing(null)}
        />
      ) : null}
    </div>
  );
}

function Tile({
  image,
  label,
  kept,
  alike,
  onOpen,
  onKeep,
  onCompare,
  onRemove,
}: {
  image: DatasetImage;
  label: string;
  kept?: boolean;
  alike?: number | null;
  onOpen: () => void;
  onKeep?: () => void;
  onCompare?: () => void;
  onRemove: () => void;
}) {
  const facts = [size(image), formatBytes(image.bytes)];
  if (alike !== undefined && alike !== null && alike < 1)
    facts.push(`${Math.round(alike * 100)}% alike`);
  return (
    <li
      className={cn(
        "flex min-w-0 flex-col gap-1.5 rounded-md p-1.5",
        kept ? "bg-accent/10 ring-1 ring-accent/50" : "bg-surface-2",
      )}
    >
      <button
        type="button"
        onClick={onOpen}
        aria-label={`Show ${image.file}`}
        className="relative aspect-square overflow-hidden rounded-sm bg-sunken focus-ring"
      >
        <img src={image.thumb} alt="" loading="lazy" className="size-full object-contain" />
        <span className="pointer-events-none absolute top-1.5 left-1.5 flex items-center gap-1 rounded-md bg-black/65 px-1.5 py-0.5 text-2xs text-white/90">
          {kept ? <Icon name="check" size={11} /> : null}
          {label}
        </span>
      </button>
      <span className="truncate px-0.5 font-mono text-xs text-fg" title={image.file}>
        {image.file}
      </span>
      <span className="truncate px-0.5 text-2xs text-fg-3 tabular">
        {facts.filter(Boolean).join(" · ")}
      </span>
      <div className="flex items-center gap-1">
        {onKeep ? (
          <Button size="sm" variant="ghost" onClick={onKeep}>
            Keep this
          </Button>
        ) : null}
        {onCompare ? (
          <IconButton
            icon="compare"
            size="sm"
            label="Compare with the one kept"
            onClick={onCompare}
          />
        ) : null}
        <IconButton
          icon="trash"
          size="sm"
          className="ml-auto"
          label={`Remove ${image.file} and its caption`}
          onClick={onRemove}
        />
      </div>
    </li>
  );
}

/** Asks before Remove all duplicates (or a group's Remove copies). */
export function RemoveCopiesDialog({
  copies,
  staying,
  busy,
  onClose,
  onConfirm,
}: {
  /** The copies that would go, or null when closed. */
  copies: { file: string; keep: string }[] | null;
  /** The other duplicates in those groups, which stay: cut-outs, and ones linked through another. */
  staying: number;
  /** Which choice is under way, or null. */
  busy: "move" | "delete" | null;
  onClose: () => void;
  /** `forever`: delete them for good, not into Removed. */
  onConfirm: (forever: boolean) => void;
}) {
  const n = copies?.length ?? 0;
  const keeps = new Set(copies?.map((c) => c.keep)).size;
  return (
    <Dialog
      open={copies !== null}
      onOpenChange={(o) => !o && busy === null && onClose()}
      title={`Remove ${plural(n, "duplicate")}?`}
      width={480}
      footer={
        <>
          <Button variant="ghost" disabled={busy !== null} onClick={onClose}>
            Cancel
          </Button>
          <Button
            variant="secondary"
            icon="trash"
            loading={busy === "move"}
            disabled={busy !== null}
            onClick={() => onConfirm(false)}
          >
            Move to Removed
          </Button>
          <Button
            variant="danger"
            icon="x"
            loading={busy === "delete"}
            disabled={busy !== null}
            onClick={() => onConfirm(true)}
          >
            Delete for good
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-2 text-sm text-fg-2">
        <p>
          The exact, resized and mirrored copies of {plural(keeps, "picture")} go with their
          captions: into Removed, where you can put them back, or deleted for good. Each picture
          marked Keep stays; one without a caption gets the caption of a copy that has one.
        </p>
        {staying ? (
          <p>
            {plural(staying, "other duplicate")} {staying === 1 ? "stays" : "stay"}: cut-outs (a
            close-up can be worth training on) and pictures alike only through another copy. Remove
            them one by one if you don't want them.
          </p>
        ) : null}
      </div>
    </Dialog>
  );
}
