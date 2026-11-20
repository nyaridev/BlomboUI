/**
 * Generate layouts (ADR-0005). Built-in layouts ship in presets/layouts/<id>.json; the profile's
 * own are data/profiles/<id>/layouts/<layoutId>.json (added by imported workflows that carry one).
 * A workflow installed from a built-in preset always shows the preset's current layout, so it
 * matches the BlomboUI version whatever its own copy says. Any other workflow (a duplicate, a
 * ComfyUI import) shows the layout it links (manifest.layout). Without one, or when it's gone,
 * the built-in "default". There's no layout editing in the app: a duplicate's layout is changed
 * by editing these files.
 */
import fs from "node:fs/promises";
import path from "node:path";
import { LayoutDocument, LayoutId } from "../../shared/layout/schema.ts";
import { slugId } from "../../shared/settings.ts";
import { exists, writeJsonAtomic } from "../lib/fsx.ts";
import { HttpError } from "../lib/http.ts";
import type { ProfileService } from "./profiles.ts";

export const BUILTIN_DEFAULT = "default";

async function readDoc(file: string): Promise<LayoutDocument | null> {
  try {
    return LayoutDocument.parse(JSON.parse(await fs.readFile(file, "utf8")));
  } catch {
    return null;
  }
}

async function readDir(dir: string): Promise<LayoutDocument[]> {
  let names: string[] = [];
  try {
    names = (await fs.readdir(dir)).filter((n) => n.endsWith(".json")).sort();
  } catch {
    return [];
  }
  const docs = await Promise.all(names.map((n) => readDoc(path.join(dir, n))));
  return docs
    .filter((d): d is LayoutDocument => d !== null)
    .sort((a, b) =>
      a.id === BUILTIN_DEFAULT ? -1 : b.id === BUILTIN_DEFAULT ? 1 : a.name.localeCompare(b.name),
    );
}

export class LayoutService {
  private readonly presetsDir: string;
  private readonly profiles: ProfileService;
  private builtinCache: Promise<LayoutDocument[]> | null = null;

  constructor(opts: { presetsDir: string; profiles: ProfileService }) {
    this.presetsDir = opts.presetsDir;
    this.profiles = opts.profiles;
  }

  private profileId(): string {
    const id = this.profiles.active;
    if (!id) throw new HttpError(409, "Open a profile first.", "no_profile");
    return id;
  }

  private dir(profileId = this.profileId()): string {
    return path.join(this.profiles.dir(profileId), "layouts");
  }

  private file(id: string, profileId?: string): string {
    if (!LayoutId.safeParse(id).success) throw new HttpError(400, "Invalid layout id.", "bad_id");
    return path.join(this.dir(profileId), `${id}.json`);
  }

  builtins(): Promise<LayoutDocument[]> {
    this.builtinCache ??= readDir(path.join(this.presetsDir, "layouts"));
    return this.builtinCache;
  }

  /** A layout by id (built-in or the profile's), or null. */
  async find(id: string): Promise<LayoutDocument | null> {
    const builtin = (await this.builtins()).find((l) => l.id === id);
    if (builtin) return builtin;
    if (!LayoutId.safeParse(id).success) return null;
    return readDoc(this.file(id));
  }

  /**
   * The layout a built-in preset links now (null: the default), or undefined when there's no
   * such preset. An installed copy keeps the link it was installed with, which goes stale.
   */
  private async presetLayout(presetId: string): Promise<string | null | undefined> {
    if (!LayoutId.safeParse(presetId).success) return undefined;
    const file = path.join(this.presetsDir, "workflows", presetId, "workflow.json");
    try {
      const { layout } = JSON.parse(await fs.readFile(file, "utf8")) as { layout?: unknown };
      return typeof layout === "string" ? layout : null;
    } catch {
      return undefined;
    }
  }

  /**
   * What a workflow shows: a preset's current layout for a workflow installed from one (the copy's
   * own link is ignored), else the layout it links, else the built-in "default".
   */
  async resolve(workflow: {
    layout: string | null;
    preset: { id: string } | null;
  }): Promise<LayoutDocument> {
    const preset = workflow.preset ? await this.presetLayout(workflow.preset.id) : undefined;
    const pick = preset === undefined ? workflow.layout : preset;
    const doc =
      (pick ? await this.find(pick) : null) ??
      (await this.find(BUILTIN_DEFAULT)) ??
      (await this.builtins())[0];
    if (!doc)
      throw new HttpError(
        500,
        "BlomboUI's built-in layouts are missing. Reinstall its presets folder.",
        "no_layouts",
      );
    return doc;
  }

  private async freeId(name: string): Promise<string> {
    const builtinIds = new Set((await this.builtins()).map((l) => l.id));
    const base = slugId(name, "layout");
    let id = base;
    for (let n = 2; builtinIds.has(id) || (await exists(this.file(id))); n++) id = `${base}-${n}`;
    return id;
  }

  private async create(body: { name: string; doc: LayoutDocument }): Promise<LayoutDocument> {
    const id = await this.freeId(body.name);
    const doc = LayoutDocument.parse({ ...body.doc, id, name: body.name });
    await writeJsonAtomic(this.file(id), doc);
    return doc;
  }

  /**
   * A layout that came with an imported workflow: the same one already here is reused,
   * otherwise it's added (renamed when the name is taken). Returns the id to link.
   */
  async adopt(doc: LayoutDocument): Promise<string> {
    const same = (a: LayoutDocument, b: LayoutDocument) =>
      JSON.stringify(a.regions) === JSON.stringify(b.regions);
    if ((await this.builtins()).some((l) => l.id === doc.id)) return doc.id;
    const custom = await readDir(this.dir());
    const match = custom.find((l) => l.id === doc.id && same(l, doc));
    if (match) return match.id;
    const names = new Set(custom.map((l) => l.name.toLowerCase()));
    let name = doc.name;
    for (let n = 2; names.has(name.toLowerCase()); n++) name = `${doc.name.slice(0, 50)} (${n})`;
    return (await this.create({ name, doc })).id;
  }
}
