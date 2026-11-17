/**
 * The workflows window, opened from the header's workflow button: a dialog in the middle of the
 * screen (like ComfyUI's workflow browser) with sections on the left, search and Import on top
 * and workflows as cards. The sidebar starts with your favorites (`settings.ui.favoriteWorkflows`,
 * a click switches to one), then the profile's own workflows (All, then one entry per group: the
 * category you gave a workflow, else its family, `workflowGroups.ts`), then the built-in ones to
 * add (All, and by kind: image, video, character swap, utilities: `PresetSummary.category`),
 * grouped by family. A click switches to a workflow; its ⋯ button or a right-click has the
 * favorite toggle, Category…, the preview (from the image Generate shows, from a file, clear),
 * Edit in ComfyUI, Duplicate, Export and Delete. A card shows its preview filling the picture,
 * else its art. Narrow screens (no sidebar) pick the section from a list instead. Adding one,
 * deleting one and naming a category each ask in a dialog over this one (Dialog nests, so its
 * Escape closes only the question). ComfyUI workflows and .blombo files dropped anywhere on it
 * are imported (ADR-0003, ADR-0009).
 */
import { editInComfy, exportWorkflow, showRunInComfy } from "@client/features/generate/bridge";
import { useImportFlow } from "@client/features/generate/importFlow";
import { useShownImage } from "@client/features/generate/preview";
import { useActiveChoice, useActiveWorkflow } from "@client/features/generate/workflow";
import { Icon, type IconName } from "@client/icons/Icon";
import { cn } from "@client/lib/cn";
import {
  useDeleteWorkflow,
  useDuplicateWorkflow,
  useInstallPreset,
  usePresets,
  useSettings,
  useUpdateSettings,
  useUpdateWorkflow,
  useWorkflows,
  useWorkflowThumb,
} from "@client/lib/queries";
import { useSession } from "@client/lib/session";
import {
  Art,
  Button,
  Chip,
  Dialog,
  type MenuEntry,
  openContextMenu,
  Select,
  type SelectOption,
  TextField,
  toast,
} from "@client/ui";
import type { PresetCategory, PresetSummary, WorkflowSummary } from "@shared/workflow/manifest";
import { type MouseEvent, type ReactNode, useMemo, useState } from "react";
import { favoritesOf, type Group, groupBy, groupOf, toggleFavorite } from "./workflowGroups";

type Section = "all" | `group:${string}` | "add-all" | `add-${PresetCategory}`;

/** The built-in kinds, in sidebar order. */
const CATEGORIES: Array<{ id: PresetCategory; label: string; icon: IconName }> = [
  { id: "image", label: "Image", icon: "image" },
  { id: "video", label: "Video", icon: "play" },
  { id: "swap", label: "Character swap", icon: "face-scan" },
  { id: "utility", label: "Utilities", icon: "stack" },
];

function ago(iso: string): string {
  const mins = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 60_000));
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.round(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.round(hours / 24)}d ago`;
}

const matches = (p: PresetSummary, q: string) =>
  `${p.name} ${p.family} ${p.description}`.toLowerCase().includes(q);

export function WorkflowBrowser({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange} title="Workflows" width={1080} bare>
      {open ? <Browser close={() => onOpenChange(false)} /> : null}
    </Dialog>
  );
}

function Browser({ close }: { close: () => void }) {
  const current = useActiveWorkflow().manifest;
  const workflows = useWorkflows();
  const presets = usePresets();
  const settings = useSettings();
  const updateSettings = useUpdateSettings();
  const profileId = useSession((s) => s.profileId);
  const choose = useActiveChoice((s) => s.choose);
  const install = useInstallPreset();
  const duplicate = useDuplicateWorkflow();
  const update = useUpdateWorkflow();
  const remove = useDeleteWorkflow();
  const thumb = useWorkflowThumb();
  const shownUrl = useShownImage((s) => s.url);
  const [section, setSection] = useState<Section>("all");
  const [query, setQuery] = useState("");
  // The question being asked (kept while its dialog closes, so the text doesn't blank out).
  const [ask, setAsk] = useState<Ask | null>(null);
  const [askOpen, setAskOpen] = useState(false);
  const askFor = (a: Ask) => {
    setAsk(a);
    setAskOpen(true);
  };
  const { pickFile, dropProps, dragging, busy } = useImportFlow(() => close());

  const all = workflows.data ?? [];
  const available = (presets.data ?? []).filter((p) => !p.installed);
  const favoriteIds = settings.data?.ui.favoriteWorkflows ?? [];
  const favorites = favoritesOf(favoriteIds, all);
  const groups = useMemo(() => groupBy(workflows.data ?? [], groupOf), [workflows.data]);
  const q = query.trim().toLowerCase();
  const adding = section.startsWith("add-");

  // Your workflows: every group under All, one group in its section, one list of matches.
  const yours: Group<WorkflowSummary>[] = q
    ? [
        {
          name: "",
          items: all.filter((w) =>
            `${w.name} ${w.family} ${w.category ?? ""}`.toLowerCase().includes(q),
          ),
        },
      ].filter((g) => g.items.length)
    : adding
      ? []
      : section === "all"
        ? groups
        : groups.filter((g) => section === `group:${g.name}`);
  // Built-ins to add, by kind and then family: all kinds, one kind, or the ones that match.
  const builtin = (
    q
      ? [{ id: "found", label: "Built-in to add", items: available.filter((p) => matches(p, q)) }]
      : CATEGORIES.filter((c) => section === "add-all" || section === `add-${c.id}`).map((c) => ({
          id: c.id,
          label: c.label,
          items: available.filter((p) => p.category === c.id),
        }))
  )
    .map((k) => ({ ...k, families: groupBy(k.items, (p) => p.family) }))
    .filter((k) => k.items.length || (!q && section !== "add-all"));

  const add = (p: PresetSummary) =>
    install.mutate(p.id, {
      onSuccess: (m) => {
        setAskOpen(false);
        toast(`Added "${m.name}"`, "success");
        select(m.id);
      },
      onError: (e) => toast(e.message, "error"),
    });
  const trash = (w: WorkflowSummary) =>
    remove.mutate(w.id, {
      onSuccess: () => {
        setAskOpen(false);
        toast(`Moved "${w.name}" to the profile's trash`, "info");
      },
      onError: (e) => toast(e.message, "error"),
    });
  const setCategory = (w: WorkflowSummary, category: string | null) =>
    update.mutate(
      { id: w.id, category },
      {
        onSuccess: () => {
          setAskOpen(false);
          toast(
            category ? `"${w.name}" is in ${category}` : `"${w.name}" is back under ${w.family}`,
            "success",
          );
        },
        onError: (e) => toast(e.message, "error"),
      },
    );
  const favorite = (w: WorkflowSummary) =>
    updateSettings.mutate(
      { ui: { favoriteWorkflows: toggleFavorite(favoriteIds, w.id, all) } },
      { onError: (e) => toast(e.message, "error") },
    );

  const select = (id: string) => {
    if (profileId) choose(profileId, id);
    close();
  };
  const setPreview = (w: WorkflowSummary, image: Blob | "remove") =>
    thumb.mutate(
      { id: w.id, image },
      {
        onSuccess: () =>
          toast(
            image === "remove"
              ? `Cleared the preview of "${w.name}"`
              : `New preview for "${w.name}"`,
            "success",
          ),
        onError: (err) => toast(err.message, "error"),
      },
    );
  const previewFromShown = async (w: WorkflowSummary) => {
    if (!shownUrl) return;
    try {
      const res = await fetch(shownUrl);
      if (!res.ok) throw new Error(String(res.status));
      setPreview(w, await res.blob());
    } catch {
      toast("Couldn't read the image Generate shows. Generate it again, or pick a file.", "error");
    }
  };
  const previewFromFile = (w: WorkflowSummary) => {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = "image/png,image/jpeg,image/webp";
    input.onchange = () => {
      const file = input.files?.[0];
      if (file) setPreview(w, file);
    };
    input.click();
  };
  const menu = (e: MouseEvent<HTMLElement>, w: WorkflowSummary) => {
    const items: MenuEntry[] = [
      { id: "use", label: "Use this workflow", icon: "check", onSelect: () => select(w.id) },
      {
        id: "favorite",
        label: favoriteIds.includes(w.id) ? "Remove from favorites" : "Add to favorites",
        icon: "star",
        onSelect: () => favorite(w),
      },
      {
        id: "category",
        label: "Category…",
        icon: "move-to-folder",
        hint: groupOf(w),
        onSelect: () => askFor({ type: "category", workflow: w }),
      },
      { type: "separator", id: "s0" },
      {
        id: "preview-shown",
        label: "Set preview from Generate",
        icon: "image",
        hint: shownUrl ? undefined : "Generate an image first",
        disabled: !shownUrl,
        onSelect: () => void previewFromShown(w),
      },
      {
        id: "preview-file",
        label: "Set preview from a file…",
        icon: "upload",
        onSelect: () => previewFromFile(w),
      },
      {
        id: "preview-clear",
        label: "Clear preview",
        icon: "x",
        disabled: !w.thumb,
        onSelect: () => setPreview(w, "remove"),
      },
      { type: "separator", id: "s1" },
      {
        id: "comfy",
        label: "Edit in ComfyUI",
        icon: "external",
        onSelect: () => {
          close();
          void editInComfy(w.id);
        },
      },
      {
        id: "comfy-run",
        label: "Show what runs in ComfyUI",
        icon: "eye",
        onSelect: () => {
          close();
          void showRunInComfy(w.id);
        },
      },
      {
        id: "dup",
        label: "Duplicate",
        icon: "duplicate",
        onSelect: () =>
          duplicate.mutate(
            { id: w.id },
            {
              onSuccess: (m) =>
                toast(`Duplicated as "${m.name}". Changes there stay in the copy.`, "success"),
              onError: (err) => toast(err.message, "error"),
            },
          ),
      },
      {
        id: "export",
        label: "Export as .blombo",
        icon: "export",
        onSelect: () => {
          exportWorkflow(w.id);
          toast(`Exporting "${w.name}" as a .blombo file`, "info");
        },
      },
      { type: "separator", id: "s2" },
      {
        id: "delete",
        label: "Delete…",
        icon: "trash",
        tone: "danger",
        onSelect: () => askFor({ type: "delete", workflow: w }),
      },
    ];
    openContextMenu(e, items);
  };

  const sidebar: Array<{
    title: string;
    items: Array<{ id: Section; label: string; icon: IconName; count: number }>;
  }> = [
    {
      title: "In this profile",
      items: [
        { id: "all", label: "All workflows", icon: "workflow", count: all.length },
        ...groups.map((g) => ({
          id: `group:${g.name}` as const,
          label: g.name,
          icon: "folder" as const,
          count: g.items.length,
        })),
      ],
    },
    {
      title: "Built-in to add",
      items: [
        { id: "add-all", label: "All built-in", icon: "plus", count: available.length },
        ...CATEGORIES.map((c) => ({
          id: `add-${c.id}` as const,
          label: c.label,
          icon: c.icon,
          count: available.filter((p) => p.category === c.id).length,
        })),
      ],
    },
  ];
  // Narrow screens have no sidebar: the same sections, and the favorites, in a list.
  const options: SelectOption<string>[] = [
    ...favorites.map((w) => ({
      value: `fav:${w.id}`,
      label: w.name,
      icon: "star" as const,
      group: "Favorites",
    })),
    ...sidebar.flatMap((g) =>
      g.items.map((s) => ({ value: s.id, label: s.label, icon: s.icon, group: g.title })),
    ),
  ];
  const go = (s: Section) => {
    setSection(s);
    setQuery("");
  };

  return (
    <div className="relative flex h-[min(72vh,680px)] min-h-0" {...dropProps}>
      <nav
        aria-label="Workflow sections"
        className="scroll-quiet flex w-56 shrink-0 flex-col gap-3 overflow-y-auto border-r border-line bg-surface p-2 max-md:hidden"
      >
        {favorites.length ? (
          <SidebarGroup title="Favorites">
            {favorites.map((w) => (
              <button
                key={w.id}
                type="button"
                title={`Use ${w.name}`}
                aria-current={w.id === current?.id ? "true" : undefined}
                onClick={() => select(w.id)}
                onContextMenu={(e) => menu(e, w)}
                className="flex h-8 items-center gap-2.5 rounded-md px-2.5 text-left text-sm text-fg-2 transition-colors hover:bg-field/60 hover:text-fg focus-ring"
              >
                <Icon name="star" size={15} className="shrink-0 text-fg-3" />
                <span className="flex-1 truncate">{w.name}</span>
                {w.id === current?.id ? (
                  <Icon name="check" size={13} className="shrink-0 text-accent-ink" />
                ) : null}
              </button>
            ))}
          </SidebarGroup>
        ) : null}
        {sidebar.map((group) => (
          <SidebarGroup key={group.title} title={group.title}>
            {group.items.map((s) => (
              <button
                key={s.id}
                type="button"
                aria-current={section === s.id && !q ? "true" : undefined}
                onClick={() => go(s.id)}
                className={cn(
                  "flex h-8 items-center gap-2.5 rounded-md px-2.5 text-left text-sm transition-colors focus-ring",
                  section === s.id && !q
                    ? "bg-field font-medium text-fg"
                    : "text-fg-2 hover:bg-field/60 hover:text-fg",
                )}
              >
                <Icon name={s.icon} size={15} className="shrink-0 text-fg-3" />
                <span className="flex-1 truncate">{s.label}</span>
                <span className="text-2xs text-fg-3 tabular">{s.count}</span>
              </button>
            ))}
          </SidebarGroup>
        ))}
      </nav>

      <div className="flex min-w-0 flex-1 flex-col">
        <div className="flex items-center gap-2 border-b border-line p-3 max-md:flex-wrap">
          <TextField
            autoFocus
            icon="search"
            placeholder="Search workflows"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onClear={() => setQuery("")}
            onKeyDown={(e) => {
              const first = yours[0]?.items[0];
              if (e.key === "Enter" && first) select(first.id);
            }}
            className="flex-1"
          />
          <Button variant="secondary" icon="import" loading={busy} onClick={pickFile}>
            Import
          </Button>
          <div className="w-full md:hidden">
            <Select
              label="Section"
              className="w-full"
              options={options}
              value={section}
              onChange={(v) => (v.startsWith("fav:") ? select(v.slice(4)) : go(v as Section))}
            />
          </div>
        </div>

        <div className="scroll-quiet min-h-0 flex-1 overflow-auto p-3">
          {all.length === 0 && !q && !adding ? (
            <p className="px-3 py-6 text-center text-sm text-fg-3">
              No workflows in this profile yet. Add a built-in one, or drop a ComfyUI workflow here.
            </p>
          ) : null}
          {q && !yours.length && !builtin.length ? (
            <p className="px-3 py-6 text-center text-sm text-fg-3">
              No workflow matches "{query.trim()}".
            </p>
          ) : null}
          {yours.length ? (
            <Packed
              groups={yours}
              titles={!q && section === "all"}
              render={(w) => (
                <WorkflowCard
                  workflow={w}
                  active={w.id === current?.id}
                  favorite={favoriteIds.includes(w.id)}
                  onSelect={() => select(w.id)}
                  onMenu={(e) => menu(e, w)}
                />
              )}
            />
          ) : null}
          {builtin.map((k) => (
            <section key={k.id} className="mb-6 last:mb-0">
              {q || section === "add-all" ? (
                <h3
                  className={cn(
                    "mb-3 text-sm font-semibold text-fg",
                    q && yours.length > 0 && "mt-6 border-t border-line pt-4",
                  )}
                >
                  {k.label}
                </h3>
              ) : null}
              <Packed
                groups={k.families}
                titles
                render={(p) => (
                  <PresetCard preset={p} onAdd={() => askFor({ type: "add", preset: p })} />
                )}
              />
              {k.items.length ? null : (
                <p className="px-3 py-6 text-center text-sm text-fg-3">
                  Every built-in {k.label.toLowerCase()} workflow is already in this profile.
                </p>
              )}
            </section>
          ))}
          {section === "add-all" && !q && !available.length ? (
            <p className="px-3 py-6 text-center text-sm text-fg-3">
              Every built-in workflow is already in this profile.
            </p>
          ) : null}
        </div>
      </div>

      {dragging ? (
        <div className="pointer-events-none absolute inset-2 grid place-items-center rounded-lg border-2 border-dashed border-accent bg-surface-3/90">
          <div className="flex flex-col items-center gap-2 text-center">
            <Icon name="import" size={28} className="text-accent-ink" />
            <span className="text-sm font-medium text-fg">Drop to import workflow</span>
            <span className="text-xs text-fg-3">
              API JSON, UI JSON, a ComfyUI PNG / WebP, or .blombo
            </span>
          </div>
        </div>
      ) : null}

      <AskDialog
        ask={ask}
        open={askOpen}
        onClose={() => setAskOpen(false)}
        busy={install.isPending || remove.isPending || update.isPending}
        groups={groups.map((g) => g.name)}
        onAdd={add}
        onDelete={trash}
        onCategory={setCategory}
      />
    </div>
  );
}

function SidebarGroup({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-0.5">
      <h3 className="label-caps px-2.5 pt-1 pb-1.5 text-[10px]">{title}</h3>
      {children}
    </div>
  );
}

/**
 * Groups packed side by side, each with its title over its own cards, so small groups (one
 * workflow of a family) share a row instead of taking one each.
 */
function Packed<T extends { id: string }>({
  groups,
  titles,
  render,
}: {
  groups: Group<T>[];
  titles: boolean;
  render: (item: T) => ReactNode;
}) {
  return (
    <div className="flex flex-wrap items-start gap-x-5 gap-y-5">
      {groups.map((g) => (
        <section key={g.name || "found"} className="flex max-w-full flex-col">
          {titles && g.name ? (
            <h4 className="label-caps truncate px-0.5 pb-2 text-[10px]">{g.name}</h4>
          ) : null}
          <div className="flex flex-wrap gap-3 max-md:gap-2">
            {g.items.map((item) => (
              <div key={item.id} className="flex w-[200px] max-md:w-[calc(50vw-28px)]">
                {render(item)}
              </div>
            ))}
          </div>
        </section>
      ))}
    </div>
  );
}

type Ask =
  | { type: "add"; preset: PresetSummary }
  | { type: "delete"; workflow: WorkflowSummary }
  | { type: "category"; workflow: WorkflowSummary };

/** Add a built-in, move a workflow to the trash or name its category: asked over the window. */
function AskDialog({
  ask,
  open,
  onClose,
  busy,
  groups,
  onAdd,
  onDelete,
  onCategory,
}: {
  ask: Ask | null;
  open: boolean;
  onClose: () => void;
  busy: boolean;
  groups: string[];
  onAdd: (p: PresetSummary) => void;
  onDelete: (w: WorkflowSummary) => void;
  onCategory: (w: WorkflowSummary, category: string | null) => void;
}) {
  if (ask?.type === "category")
    return (
      <CategoryDialog
        key={ask.workflow.id}
        workflow={ask.workflow}
        open={open}
        onClose={onClose}
        busy={busy}
        groups={groups}
        onSave={(category) => onCategory(ask.workflow, category)}
      />
    );
  const adding = ask?.type === "add";
  const name = ask ? (ask.type === "add" ? ask.preset.name : ask.workflow.name) : "";
  return (
    <Dialog
      open={open && ask !== null}
      onOpenChange={(o) => !o && onClose()}
      width={440}
      title={adding ? `Add "${name}"?` : `Delete "${name}"?`}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          {ask?.type === "add" ? (
            <Button variant="primary" icon="plus" loading={busy} onClick={() => onAdd(ask.preset)}>
              Add workflow
            </Button>
          ) : ask?.type === "delete" ? (
            <Button
              variant="danger"
              icon="trash"
              loading={busy}
              onClick={() => onDelete(ask.workflow)}
            >
              Move to trash
            </Button>
          ) : null}
        </>
      }
    >
      {ask?.type === "add" ? (
        <div className="flex flex-col gap-2 text-sm">
          <p className="text-fg-2">{ask.preset.description}</p>
          <p className="text-fg-3">It's copied into this profile, where you can change it.</p>
        </div>
      ) : (
        <p className="text-sm text-fg-2">It moves to this profile's trash folder.</p>
      )}
    </Dialog>
  );
}

/** Name the group a workflow is listed in: a new name, one in use, or back under its family. */
function CategoryDialog({
  workflow: w,
  open,
  onClose,
  busy,
  groups,
  onSave,
}: {
  workflow: WorkflowSummary;
  open: boolean;
  onClose: () => void;
  busy: boolean;
  groups: string[];
  onSave: (category: string | null) => void;
}) {
  const [name, setName] = useState(w.category ?? "");
  const value = name.trim().slice(0, 40);
  // Its own family's name means no category of its own.
  const save = () => onSave(value && value !== w.family ? value : null);
  return (
    <Dialog
      open={open}
      onOpenChange={(o) => !o && onClose()}
      width={460}
      title={`Category for "${w.name}"`}
      footer={
        <>
          {w.category ? (
            <Button variant="ghost" icon="undo" onClick={() => onSave(null)} className="mr-auto">
              Back under {w.family}
            </Button>
          ) : null}
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" icon="check" loading={busy} onClick={save}>
            Save
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3 text-sm">
        <p className="text-fg-3">
          The workflows window lists it under this name. Without one, it's under its family,{" "}
          {w.family}.
        </p>
        <TextField
          autoFocus
          aria-label="Category"
          placeholder={w.family}
          maxLength={40}
          value={name}
          onChange={(e) => setName(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") save();
          }}
        />
        {groups.length ? (
          <div className="flex flex-wrap gap-1.5">
            {groups.map((g) => (
              <Chip key={g} size="sm" selected={g === value} onClick={() => setName(g)}>
                {g}
              </Chip>
            ))}
          </div>
        ) : null}
      </div>
    </Dialog>
  );
}

/** A built-in preset the profile doesn't have yet, with Add. */
function PresetCard({ preset: p, onAdd }: { preset: PresetSummary; onAdd: () => void }) {
  return (
    <div className="flex w-full flex-col overflow-hidden rounded-lg border border-dashed border-line-strong bg-surface">
      <Art seed={p.id} className="grid aspect-[4/3] place-items-center">
        <span className="grid h-9 w-9 place-items-center rounded-md bg-black/60 text-white">
          <Icon name="plus" size={18} />
        </span>
      </Art>
      <div className="flex flex-1 flex-col gap-2 p-2.5">
        <div className="flex min-w-0 flex-col gap-0.5">
          <span className="truncate text-sm font-medium text-fg">{p.name}</span>
          <span className="line-clamp-2 text-2xs text-fg-3">{p.description}</span>
        </div>
        <Button
          size="sm"
          variant="secondary"
          icon="plus"
          className="mt-auto self-start"
          onClick={onAdd}
        >
          Add
        </Button>
      </div>
    </div>
  );
}

function WorkflowCard({
  workflow: w,
  active,
  favorite,
  onSelect,
  onMenu,
}: {
  workflow: WorkflowSummary;
  active: boolean;
  favorite: boolean;
  onSelect: () => void;
  onMenu: (e: MouseEvent<HTMLElement>) => void;
}) {
  return (
    <div
      onContextMenu={onMenu}
      className={cn(
        "group relative flex w-full flex-col overflow-hidden rounded-lg border bg-surface transition-[border-color,box-shadow]",
        active ? "border-transparent ring-2 ring-accent" : "border-line hover:border-line-strong",
      )}
    >
      <button
        type="button"
        onClick={onSelect}
        aria-current={active ? "true" : undefined}
        className="flex flex-col text-left focus-ring"
      >
        <WorkflowPicture workflow={w} className="aspect-[4/3] w-full" />
        <span className="flex min-w-0 flex-col gap-0.5 p-2.5">
          <span className="truncate text-sm font-medium text-fg">{w.name}</span>
          <span className="truncate text-2xs text-fg-3">
            {w.family} · edited {ago(w.updatedAt)}
          </span>
        </span>
      </button>
      {/* Dark chips: badges' tints don't read on a picture. */}
      <span className="pointer-events-none absolute top-2 left-2 flex gap-1 text-2xs leading-5 text-white">
        {active ? (
          <span className="flex items-center gap-1 rounded-xs bg-black/75 px-1.5 font-medium">
            <Icon name="check" size={11} />
            In use
          </span>
        ) : null}
        {favorite ? (
          <span className="flex items-center rounded-xs bg-black/75 px-1">
            <Icon name="star" size={11} />
            <span className="sr-only">Favorite</span>
          </span>
        ) : null}
        {[
          w.preset && "preset",
          w.parentId && "copy",
          w.tags.includes("imported") && "imported",
          w.kind === "batch" && "batch",
        ]
          .filter(Boolean)
          .map((t) => (
            <span key={String(t)} className="rounded-xs bg-black/75 px-1.5">
              {t}
            </span>
          ))}
      </span>
      <button
        type="button"
        aria-label={`More for ${w.name}`}
        onClick={onMenu}
        className="absolute top-1.5 right-1.5 grid h-7 w-7 place-items-center rounded-md bg-black/60 text-white/85 opacity-0 transition-opacity hover:text-white focus-ring group-focus-within:opacity-100 group-hover:opacity-100 pointer-coarse:opacity-100"
      >
        <Icon name="more-horizontal" size={15} />
      </button>
    </div>
  );
}

/** The workflow's preview, filling the box (its own shape, cropped to fit), else its art. */
export function WorkflowPicture({
  workflow,
  className,
}: {
  workflow: Pick<WorkflowSummary, "id" | "thumb"> | null;
  className?: string;
}) {
  return (
    <Art seed={workflow?.id ?? "none"} className={className}>
      {workflow?.thumb ? (
        <img
          src={workflow.thumb}
          alt=""
          draggable={false}
          className="absolute inset-0 h-full w-full object-cover"
        />
      ) : null}
    </Art>
  );
}
