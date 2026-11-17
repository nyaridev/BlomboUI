/**
 * The workflows window, opened from the header's workflow button: a dialog in the middle of the
 * screen (like ComfyUI's workflow browser) with sections on the left, search and Import on top
 * and the profile's workflows as cards. The sidebar keeps the profile's own workflows apart from
 * the built-in ones to add, which are listed by category (image, video, character swap,
 * utilities: `PresetSummary.category`). A click switches to one; its ⋯ button or a right-click
 * has the preview (from the image Generate shows, from a file, clear), Edit in ComfyUI,
 * Duplicate, Export and Delete. A card shows its preview filling the picture, else its art.
 * Built-in presets the profile doesn't have are cards with Add; All shows them too, under their
 * categories, so narrow screens (no sidebar) still reach them. Adding one and deleting one each
 * ask first in a dialog over this one (Dialog nests, so its Escape closes only the question). ComfyUI workflows and .blombo files dropped anywhere on it are imported
 * (ADR-0003, ADR-0009).
 */
import { editInComfy, exportWorkflow } from "@client/features/generate/bridge";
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
  useWorkflows,
  useWorkflowThumb,
} from "@client/lib/queries";
import { useSession } from "@client/lib/session";
import { Art, Button, Dialog, type MenuEntry, openContextMenu, TextField, toast } from "@client/ui";
import type { PresetCategory, PresetSummary, WorkflowSummary } from "@shared/workflow/manifest";
import { type MouseEvent, useMemo, useState } from "react";

type Section = "all" | "gen" | "imp" | "util" | `add-${PresetCategory}`;

/** The built-in categories, in sidebar order. */
const CATEGORIES: Array<{ id: PresetCategory; label: string; icon: IconName }> = [
  { id: "image", label: "Image", icon: "image" },
  { id: "video", label: "Video", icon: "play" },
  { id: "swap", label: "Character swap", icon: "face-scan" },
  { id: "utility", label: "Utilities", icon: "stack" },
];

const GROUPS: Array<{
  id: "gen" | "imp" | "util";
  label: string;
  icon: IconName;
  match: (w: WorkflowSummary) => boolean;
}> = [
  {
    id: "gen",
    label: "Generate",
    icon: "generate",
    match: (w) => w.kind === "generate" && !w.tags.includes("imported"),
  },
  {
    id: "imp",
    label: "Imported",
    icon: "import",
    match: (w) => w.kind === "generate" && w.tags.includes("imported"),
  },
  { id: "util", label: "Utilities", icon: "stack", match: (w) => w.kind === "batch" },
];

function ago(iso: string): string {
  const mins = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 60_000));
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.round(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.round(hours / 24)}d ago`;
}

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
  const profileId = useSession((s) => s.profileId);
  const choose = useActiveChoice((s) => s.choose);
  const install = useInstallPreset();
  const duplicate = useDuplicateWorkflow();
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
  const q = query.trim().toLowerCase();
  const groups = useMemo(() => {
    if (q) {
      const list = all.filter((w) => `${w.name} ${w.family}`.toLowerCase().includes(q));
      return [{ id: "results", label: "", items: list }];
    }
    return GROUPS.filter((g) => section === "all" || section === g.id)
      .map((g) => ({
        id: g.id,
        label: section === "all" ? g.label : "",
        items: all.filter(g.match),
      }))
      .filter((g) => g.items.length);
  }, [all, q, section]);
  // Built-ins to add: one category's in its section, every category's under All.
  const builtin = q
    ? []
    : CATEGORIES.filter((c) => section === "all" || section === `add-${c.id}`)
        .map((c) => ({ ...c, items: available.filter((p) => p.category === c.id) }))
        .filter((c) => c.items.length || section !== "all");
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

  const counts: Record<string, number> = {
    all: all.length,
    ...Object.fromEntries(GROUPS.map((g) => [g.id, all.filter(g.match).length])),
    ...Object.fromEntries(
      CATEGORIES.map((c) => [`add-${c.id}`, available.filter((p) => p.category === c.id).length]),
    ),
  };
  const sidebar: Array<{
    title: string;
    items: Array<{ id: Section; label: string; icon: IconName }>;
  }> = [
    {
      title: "In this profile",
      items: [
        { id: "all", label: "All workflows", icon: "workflow" },
        ...GROUPS.map((g) => ({ id: g.id, label: g.label, icon: g.icon })),
      ],
    },
    {
      title: "Built-in to add",
      items: CATEGORIES.map((c) => ({ id: `add-${c.id}` as const, label: c.label, icon: c.icon })),
    },
  ];
  const adding = section.startsWith("add-");

  return (
    <div className="relative flex h-[min(72vh,680px)] min-h-0" {...dropProps}>
      <nav
        aria-label="Workflow sections"
        className="flex w-52 shrink-0 flex-col gap-3 border-r border-line bg-surface p-2 max-md:hidden"
      >
        {sidebar.map((group) => (
          <div key={group.title} className="flex flex-col gap-0.5">
            <h3 className="label-caps px-2.5 pt-1 pb-1.5 text-[10px]">{group.title}</h3>
            {group.items.map((s) => (
              <button
                key={s.id}
                type="button"
                aria-current={section === s.id && !q ? "true" : undefined}
                onClick={() => {
                  setSection(s.id);
                  setQuery("");
                }}
                className={cn(
                  "flex h-8 items-center gap-2.5 rounded-md px-2.5 text-left text-sm transition-colors focus-ring",
                  section === s.id && !q
                    ? "bg-field font-medium text-fg"
                    : "text-fg-2 hover:bg-field/60 hover:text-fg",
                )}
              >
                <Icon name={s.icon} size={15} className="shrink-0 text-fg-3" />
                <span className="flex-1 truncate">{s.label}</span>
                <span className="text-2xs text-fg-3 tabular">{counts[s.id]}</span>
              </button>
            ))}
          </div>
        ))}
      </nav>

      <div className="flex min-w-0 flex-1 flex-col">
        <div className="flex items-center gap-2 border-b border-line p-3">
          <TextField
            autoFocus
            icon="search"
            placeholder="Search workflows"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onClear={() => setQuery("")}
            onKeyDown={(e) => {
              const first = groups[0]?.items[0];
              if (e.key === "Enter" && first) select(first.id);
            }}
            className="flex-1"
          />
          <Button variant="secondary" icon="import" loading={busy} onClick={pickFile}>
            Import
          </Button>
        </div>

        <div className="scroll-quiet min-h-0 flex-1 overflow-auto p-3">
          {all.length === 0 && !q && !adding ? (
            <p className="px-3 py-6 text-center text-sm text-fg-3">
              No workflows in this profile yet. Add a built-in one, or drop a ComfyUI workflow here.
            </p>
          ) : null}
          {q && !groups[0]?.items.length ? (
            <p className="px-3 py-6 text-center text-sm text-fg-3">
              No workflow matches "{query.trim()}".
            </p>
          ) : null}
          {groups.map((g) => (
            <section key={g.id} className="mb-4 last:mb-0">
              {g.label ? <h3 className="label-caps px-0.5 pb-2 text-[10px]">{g.label}</h3> : null}
              <div className="grid grid-cols-[repeat(auto-fill,minmax(200px,1fr))] gap-3 max-md:grid-cols-2 max-md:gap-2">
                {g.items.map((w) => (
                  <WorkflowCard
                    key={w.id}
                    workflow={w}
                    active={w.id === current?.id}
                    onSelect={() => select(w.id)}
                    onMenu={(e) => menu(e, w)}
                  />
                ))}
              </div>
            </section>
          ))}
          {section === "all" && builtin.length ? (
            <h3 className="mt-6 mb-3 border-t border-line pt-4 text-sm font-semibold text-fg">
              Built-in to add
            </h3>
          ) : null}
          {builtin.map((c) => (
            <section key={c.id} className="mb-4 last:mb-0">
              {section === "all" ? (
                <h3 className="label-caps px-0.5 pb-2 text-[10px]">{c.label}</h3>
              ) : null}
              {c.items.length ? (
                <div className="grid grid-cols-[repeat(auto-fill,minmax(200px,1fr))] gap-3 max-md:grid-cols-2 max-md:gap-2">
                  {c.items.map((p) => (
                    <PresetCard
                      key={p.id}
                      preset={p}
                      onAdd={() => askFor({ type: "add", preset: p })}
                    />
                  ))}
                </div>
              ) : (
                <p className="px-3 py-6 text-center text-sm text-fg-3">
                  Every built-in {c.label.toLowerCase()} workflow is already in this profile.
                </p>
              )}
            </section>
          ))}
        </div>

        <div className="flex items-center gap-1.5 border-t border-line px-3 py-2 text-2xs text-fg-3">
          <Icon name="import" size={12} />
          Drop a ComfyUI .json, PNG, WebP or a .blombo file here to import it. Right-click a
          workflow for more.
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
        busy={install.isPending || remove.isPending}
        onAdd={add}
        onDelete={trash}
      />
    </div>
  );
}

type Ask = { type: "add"; preset: PresetSummary } | { type: "delete"; workflow: WorkflowSummary };

/** Add a built-in, or move a workflow to the trash: asked in the middle of the screen. */
function AskDialog({
  ask,
  open,
  onClose,
  busy,
  onAdd,
  onDelete,
}: {
  ask: Ask | null;
  open: boolean;
  onClose: () => void;
  busy: boolean;
  onAdd: (p: PresetSummary) => void;
  onDelete: (w: WorkflowSummary) => void;
}) {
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
          ) : ask ? (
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

/** A built-in preset the profile doesn't have yet, with Add. */
function PresetCard({ preset: p, onAdd }: { preset: PresetSummary; onAdd: () => void }) {
  return (
    <div className="flex flex-col overflow-hidden rounded-lg border border-dashed border-line-strong bg-surface">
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
  onSelect,
  onMenu,
}: {
  workflow: WorkflowSummary;
  active: boolean;
  onSelect: () => void;
  onMenu: (e: MouseEvent<HTMLElement>) => void;
}) {
  return (
    <div
      onContextMenu={onMenu}
      className={cn(
        "group relative flex flex-col overflow-hidden rounded-lg border bg-surface transition-[border-color,box-shadow]",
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
        {[w.preset && "preset", w.parentId && "copy", w.kind === "batch" && "batch"]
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
