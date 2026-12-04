/**
 * The Training tab's dataset library (ADR-0023 §6), in its side column: New dataset, New group,
 * a search box, and the datasets (first image, image count, captioned count) in the user's
 * groups and order (shared/datasetgroups.ts: Blombo's own arrangement, in the profile; the
 * folders never move). Drag a dataset to reorder it or move it into another group; the list is
 * one run of group headers and datasets, so a dataset belongs to the header above it. Alt+arrows
 * do the same from the keyboard, and the right-click menu's Move to works on touch and while
 * searching (dragging is off then). A dataset's menu renames it (its folder; jobs still to copy it
 * in follow, started ones keep their copy). A group's menu renames, reorders, sorts or deletes it;
 * deleting a group only moves its datasets out of it.
 */
import { Icon } from "@client/icons/Icon";
import { api } from "@client/lib/api";
import { cn } from "@client/lib/cn";
import { qk, queryClient, useDatasetGroups } from "@client/lib/queries";
import { useSession } from "@client/lib/session";
import { DRAG_LIFT, moveItem, type Sortable, useSortableRow } from "@client/lib/sortable";
import {
  Button,
  Dialog,
  Field,
  IconButton,
  Menu,
  type MenuEntry,
  openContextMenu,
  TextField,
  toast,
} from "@client/ui";
import {
  arrangeDatasets,
  type DatasetGroup,
  type DatasetGroupsFile,
  type DatasetRow,
  groupsFromRows,
  moveDataset,
  NO_GROUPS,
  newGroupId,
  removeGroup,
  sortGroup,
  visibleRows,
} from "@shared/datasetgroups";
import { DatasetName, datasetCounts, type TrainingDataset } from "@shared/training";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  DeleteDatasetDialog,
  refreshDatasets,
  revealDataset,
  useDatasetBatch,
} from "./datasetActions";
import { GroupHeader } from "./GroupHeader";
import { useTrainingUi } from "./state";

export function DatasetList({
  datasets,
  picked,
  onPick,
}: {
  datasets: TrainingDataset[];
  picked: string | null;
  onPick: (name: string) => void;
}) {
  const profileId = useSession((s) => s.profileId);
  const stored = useDatasetGroups().data;
  const [query, setQuery] = useState("");
  const [creating, setCreating] = useState(false);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<TrainingDataset | null>(null);
  /** The group name dialog: a new group (null) or one being renamed. */
  const [naming, setNaming] = useState<{ group: DatasetGroup | null } | null>(null);
  const batch = useDatasetBatch();

  const arranged = useMemo(
    () => arrangeDatasets(stored ?? NO_GROUPS, datasets),
    [stored, datasets],
  );
  // While a drag runs, the order lives here; it's saved once, when the drag ends.
  const [dragOrder, setDragOrder] = useState<DatasetRow[] | null>(null);
  const rows = dragOrder ?? arranged;
  const searching = query.trim() !== "";
  // Until the saved groups are here, every change would save the list without them.
  const ready = stored !== undefined;
  const canDrag = ready && !searching;
  const collapsed = useTrainingUi((s) => s.collapsed);
  const toggleGroup = useTrainingUi((s) => s.toggleGroup);
  const folded = (g: DatasetGroup) => !!collapsed[`datasets:${g.id}`];
  const shown = visibleRows(rows, query);

  const save = (next: DatasetGroupsFile) => {
    if (!ready) return;
    queryClient.setQueryData(qk.datasetGroups(profileId), next);
    api.saveDatasetGroups(next).catch((e: Error) => {
      toast(e.message, "error");
      void queryClient.invalidateQueries({ queryKey: qk.datasetGroups(profileId) });
    });
  };
  const file = () => groupsFromRows(rows);

  const byKeys = useRef(false);
  const sortable = useSortableRow(rows.length, (from, to) => {
    const next = moveItem(rows, from, to);
    if (byKeys.current) save(groupsFromRows(next));
    else setDragOrder(next);
  });
  const items = rows.map((_, i): Sortable => {
    const item = sortable(i);
    return {
      ...item,
      onKeyDown: (e) => {
        byKeys.current = true;
        item.onKeyDown(e);
        byKeys.current = false;
      },
    };
  });
  const dragging = items.some((s) => s.dragging);
  // A folded group hides its datasets (not while searching); a row being dragged stays.
  const hidden = rows.map(() => false);
  if (!searching) {
    let fold = false;
    for (const [i, r] of rows.entries()) {
      if (r.kind === "group") fold = folded(r.group);
      else hidden[i] = fold && !items[i]?.dragging;
    }
  }
  const wasDragging = useRef(false);
  useEffect(() => {
    if (wasDragging.current && !dragging && dragOrder) {
      const next = groupsFromRows(dragOrder);
      // Escape puts it back: nothing to save.
      if (JSON.stringify(next) !== JSON.stringify(groupsFromRows(arranged))) save(next);
      setDragOrder(null);
    }
    wasDragging.current = dragging;
  });

  const groups = rows.flatMap((r) => (r.kind === "group" ? [r.group] : []));
  const groupOf = (index: number): DatasetGroup | null => {
    for (let i = index - 1; i >= 0; i--) {
      const r = rows[i];
      if (r?.kind === "group") return r.group;
    }
    return null;
  };

  const datasetMenu = (d: TrainingDataset, index: number): MenuEntry[] => {
    const current = groupOf(index);
    const targets: { id: string | null; name: string }[] = [
      ...(current ? [{ id: null, name: "No group" }] : []),
      ...groups.filter((g) => g.id !== current?.id),
    ];
    const move: MenuEntry[] = targets.length
      ? [
          { type: "separator", id: "move-sep" },
          { type: "label", id: "move-label", label: "Move to" },
          ...targets.map(
            (g): MenuEntry => ({
              id: `move-${g.id ?? "none"}`,
              label: g.name,
              icon: g.id ? "folder" : "x",
              onSelect: () => save(moveDataset(file(), d.name, g.id)),
            }),
          ),
        ]
      : [];
    return [
      {
        id: "caption",
        label: "Auto caption",
        icon: "text",
        disabled: !d.images,
        onSelect: () => void batch(d.name, "caption"),
      },
      {
        id: "rename",
        label: "Rename…",
        icon: "edit",
        onSelect: () => setRenaming(d.name),
      },
      {
        id: "reveal",
        label: "Open folder",
        icon: "folder-open",
        onSelect: () => revealDataset(d.name),
      },
      ...move,
      { type: "separator", id: "sep" },
      {
        id: "delete",
        label: "Delete…",
        icon: "trash",
        tone: "danger",
        onSelect: () => setDeleting(d),
      },
    ];
  };

  const groupMenu = (g: DatasetGroup): MenuEntry[] => {
    const at = groups.findIndex((x) => x.id === g.id);
    const shift = (step: number) => {
      const f = file();
      save({ ...f, groups: moveItem(f.groups, at, at + step) });
    };
    return [
      { id: "rename", label: "Rename…", icon: "edit", onSelect: () => setNaming({ group: g }) },
      {
        id: "up",
        label: "Move up",
        icon: "arrow-up",
        disabled: at === 0,
        onSelect: () => shift(-1),
      },
      {
        id: "down",
        label: "Move down",
        icon: "arrow-down",
        disabled: at === groups.length - 1,
        onSelect: () => shift(1),
      },
      {
        id: "sort",
        label: "Sort by name",
        icon: "sort-asc",
        disabled: g.datasets.length < 2,
        onSelect: () => save(sortGroup(file(), g.id)),
      },
      { type: "separator", id: "sep" },
      {
        id: "delete",
        label: "Delete group",
        icon: "trash",
        tone: "danger",
        hint: <span className="text-2xs text-fg-4">datasets stay</span>,
        onSelect: () => save(removeGroup(file(), g.id)),
      },
    ];
  };

  const nameGroup = (name: string) => {
    const f = file();
    const editing = naming?.group;
    save(
      editing
        ? { ...f, groups: f.groups.map((g) => (g.id === editing.id ? { ...g, name } : g)) }
        : { ...f, groups: [...f.groups, { id: newGroupId(), name, datasets: [] }] },
    );
  };

  return (
    <>
      <div className="flex shrink-0 gap-2">
        <Button variant="primary" icon="plus" className="flex-1" onClick={() => setCreating(true)}>
          New dataset
        </Button>
        <IconButton
          icon="folder-plus"
          variant="secondary"
          label="New group"
          disabled={!ready}
          onClick={() => setNaming({ group: null })}
        />
      </div>
      {datasets.length || groups.length ? (
        <TextField
          icon="search"
          size="sm"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onClear={() => setQuery("")}
          placeholder="Search datasets"
          aria-label="Search datasets"
          className="shrink-0"
        />
      ) : null}
      {/* Room around the rows, so a focused or dragged row's outline isn't cut off by the scrolling. */}
      <ul className="scroll-quiet -m-1 flex min-h-0 flex-col gap-1.5 overflow-x-hidden overflow-y-auto p-1">
        {rows.map((r, i) => {
          if (!shown[i] || hidden[i]) return null;
          const item = items[i] as Sortable;
          if (r.kind === "group") {
            const next = rows.slice(i + 1).findIndex((x) => x.kind === "group");
            const inside = rows
              .slice(i + 1, next < 0 ? undefined : i + 1 + next)
              .filter((x) => x.kind === "dataset" && x.dataset).length;
            const menu = groupMenu(r.group);
            return (
              <li
                key={`group-${r.group.id}`}
                ref={item.ref}
                onContextMenu={(e) => openContextMenu(e, menu)}
                className="group/header pt-2"
              >
                <GroupHeader
                  name={r.group.name}
                  open={searching || !folded(r.group)}
                  onToggle={() => toggleGroup(`datasets:${r.group.id}`)}
                  actions={
                    <Menu
                      trigger={
                        <IconButton
                          icon="more-horizontal"
                          size="sm"
                          label={`More for ${r.group.name}`}
                          className="opacity-0 group-hover/header:opacity-100 focus-visible:opacity-100 pointer-coarse:opacity-100"
                        />
                      }
                      items={menu}
                    />
                  }
                />
                {/* An empty group's slot, only during a drag: a dataset dragged onto it goes in. */}
                {dragging && !inside && !searching && !folded(r.group) ? (
                  <div className="mx-2 mt-0.5 mb-1 h-6 rounded-md border border-dashed border-line" />
                ) : null}
              </li>
            );
          }
          const d = r.dataset as TrainingDataset;
          return (
            <li
              key={d.name}
              ref={item.ref}
              // On the row itself, so touch scrolls the list instead (the hook's rule for tiles).
              onPointerDown={canDrag ? item.handle.onPointerDown : undefined}
              onContextMenu={(e) => openContextMenu(e, datasetMenu(d, i))}
              className={cn("relative rounded-md", item.dragging && `bg-surface-2 ${DRAG_LIFT}`)}
            >
              <button
                type="button"
                onClick={() => onPick(d.name)}
                onKeyDown={canDrag ? item.onKeyDown : undefined}
                aria-current={d.name === picked ? "true" : undefined}
                className={cn(
                  "focus-ring flex w-full items-center gap-2.5 rounded-md px-2 py-2.5 text-left",
                  d.name === picked ? "bg-field" : "hover:bg-field/60",
                )}
              >
                {d.cover ? (
                  <img
                    src={d.cover}
                    alt=""
                    loading="lazy"
                    draggable={false}
                    className="size-10 shrink-0 rounded-sm bg-sunken object-cover"
                  />
                ) : (
                  <span className="grid size-10 shrink-0 place-items-center rounded-sm border border-dashed border-line text-fg-4">
                    <Icon name="image" size={16} />
                  </span>
                )}
                <span className="flex min-w-0 flex-1 flex-col gap-1">
                  <span className="truncate font-mono text-sm text-fg">{d.name}</span>
                  <span className="text-2xs text-fg-3 tabular">{datasetCounts(d)}</span>
                </span>
              </button>
            </li>
          );
        })}
        {searching && !shown.some(Boolean) ? (
          <li className="px-2 py-6 text-center text-xs text-fg-3">
            No dataset or group matches "{query.trim()}".
          </li>
        ) : null}
      </ul>
      {creating || renaming ? (
        <DatasetNameDialog
          taken={datasets.map((d) => d.name)}
          renaming={renaming}
          onClose={() => {
            setCreating(false);
            setRenaming(null);
          }}
          onDone={(name) => {
            if (renaming) useTrainingUi.getState().renamedDataset(renaming, name);
            else onPick(name);
          }}
        />
      ) : null}
      {deleting ? (
        <DeleteDatasetDialog
          open
          name={deleting.name}
          images={deleting.images}
          onClose={() => setDeleting(null)}
        />
      ) : null}
      {naming ? (
        <GroupNameDialog
          initial={naming.group?.name ?? ""}
          renaming={!!naming.group}
          onSubmit={nameGroup}
          onClose={() => setNaming(null)}
        />
      ) : null}
    </>
  );
}

function GroupNameDialog({
  initial,
  renaming,
  onSubmit,
  onClose,
}: {
  initial: string;
  renaming: boolean;
  onSubmit: (name: string) => void;
  onClose: () => void;
}) {
  const [name, setName] = useState(initial);
  const clean = name.trim();
  const ok = clean !== "" && clean !== initial;
  const submit = () => {
    if (!ok) return;
    onSubmit(clean);
    onClose();
  };
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={renaming ? "Rename group" : "New group"}
      width={400}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button
            variant="primary"
            icon={renaming ? "edit" : "folder-plus"}
            disabled={!ok}
            onClick={submit}
          >
            {renaming ? "Rename" : "Create group"}
          </Button>
        </>
      }
    >
      <Field label="Name">
        {(id) => (
          <TextField
            id={id}
            value={name}
            maxLength={60}
            onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && submit()}
            placeholder="Characters"
            autoFocus
          />
        )}
      </Field>
    </Dialog>
  );
}

/** A new dataset's name, or a new name for `renaming` (jobs still to copy it in follow). */
function DatasetNameDialog({
  taken,
  renaming,
  onClose,
  onDone,
}: {
  taken: string[];
  renaming: string | null;
  onClose: () => void;
  onDone: (name: string) => void;
}) {
  const profileId = useSession((s) => s.profileId);
  const [name, setName] = useState(renaming ?? "");
  const [saving, setSaving] = useState(false);
  // A space typed after a word is a "_" a name can't end with yet: it's dropped, not an error.
  const clean = name.replace(/_+$/, "");
  const parsed = DatasetName.safeParse(clean);
  const error =
    clean && !parsed.success
      ? parsed.error.issues[0]?.message
      : clean !== renaming && taken.includes(clean)
        ? "There's already a dataset with that name"
        : undefined;
  const unchanged = renaming !== null && clean === renaming;
  const create = async () => {
    if (!parsed.success || error || unchanged) return;
    setSaving(true);
    try {
      if (renaming) await api.renameTrainingDataset(renaming, clean);
      else await api.createTrainingDataset(clean);
    } catch (e) {
      toast((e as Error).message, "error");
      setSaving(false);
      return;
    }
    // Closed before the list knows the name, so it never reads as taken here.
    onClose();
    if (renaming) {
      // The list knows the new name before the picked dataset follows, so it isn't picked away.
      queryClient.setQueryData<TrainingDataset[]>(qk.trainingDatasets(profileId), (list) =>
        list?.map((d) => (d.name === renaming ? { ...d, name: clean } : d)),
      );
      onDone(clean);
      await refreshDatasets();
    } else {
      await queryClient.invalidateQueries({ queryKey: qk.trainingDatasets(profileId) });
      onDone(clean);
    }
  };
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={renaming ? `Rename ${renaming}` : "New dataset"}
      width={460}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button
            variant="primary"
            icon={renaming ? "edit" : "plus"}
            loading={saving}
            disabled={!parsed.success || !!error || unchanged}
            onClick={() => void create()}
          >
            {renaming ? "Rename" : "Create dataset"}
          </Button>
        </>
      }
    >
      <Field label="Name" error={error}>
        {(id) => (
          <TextField
            id={id}
            value={name}
            onChange={(e) =>
              setName(e.target.value.toLowerCase().replace(/\s+/g, "_").replace(/_{2,}/g, "_"))
            }
            onKeyDown={(e) => e.key === "Enter" && void create()}
            placeholder="my_dataset"
            mono
            autoFocus
            invalid={!!error}
          />
        )}
      </Field>
      {renaming ? (
        <p className="mt-2 text-xs text-fg-3">
          Its folder is renamed. Jobs that haven't started yet follow the new name; started jobs
          keep their own copy.
        </p>
      ) : null}
    </Dialog>
  );
}
