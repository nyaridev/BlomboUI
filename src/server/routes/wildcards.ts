import path from "node:path";
import { Hono } from "hono";
import { SharedWildcardBody, type SharedWildcardResult } from "../../shared/global.ts";
import { type RenameChange, RenameRefsBody } from "../../shared/prompt/renames.ts";
import {
  CreateWildcardBody,
  MoveWildcardBody,
  RenameWildcardBody,
  SaveWildcardBody,
  WildcardFolderBody,
  type WildcardList,
  WildcardPath,
  WildcardPathBody,
} from "../../shared/wildcards.ts";
import { HttpError, readBody, readJson } from "../lib/http.ts";
import { IMMUTABLE, sendFile } from "../lib/send.ts";
import type { GlobalService } from "../services/global.ts";
import type { ProfileService } from "../services/profiles.ts";
import { openInFileManager, revealInFileManager } from "../services/system.ts";
import type { WildcardPictures } from "../services/wildcardpics.ts";
import { listWildcards, WildcardFolders, wildcardStats } from "../services/wildcards.ts";

/**
 * The wildcards folders: names, the tree, files, pictures, and sharing files with every profile
 * (ADR-0026). `renamed` hears every change to wildcard names (renames, moves, YAML keys renamed
 * in a save), so pictures and favorites follow.
 */
export function wildcardRoutes(
  profiles: ProfileService,
  pictures: WildcardPictures,
  renamed: (changes: RenameChange[]) => Promise<void>,
  global: GlobalService,
) {
  const r = new Hono();
  const name = (v: string | undefined) => {
    const n = (v ?? "").trim();
    if (!n || n.length > 400) throw new HttpError(400, "Say which wildcard.", "no_name");
    return n;
  };

  const files = async () => {
    const id = profiles.active;
    if (!id) throw new HttpError(409, "Open a profile first.", "no_profile");
    const profile = await profiles.get(id);
    const follow = (work: Promise<void>) =>
      work.catch((error) => console.error("[global] couldn't update the shared list:", error));
    return new WildcardFolders(
      profile.folders.wildcards,
      path.join(profiles.dir(id), "trash", "wildcards"),
      {
        shared: await global.wildcardRoots(profile.folders.wildcards.map((w) => w.path)),
        moved: (moves) => void follow(global.pathsMoved(moves)),
        removed: (paths) => void follow(global.pathsRemoved(paths)),
      },
    );
  };

  /** Names only (prompt autocomplete, pickers). */
  r.get("/", async (c) => {
    const f = await files();
    const own = f.folders.map((folder) => folder.path);
    const mine = await listWildcards(own);
    const have = new Set(mine);
    const fromElsewhere = (await listWildcards(f.roots.slice(own.length))).filter(
      (n) => !have.has(n),
    );
    return c.json<WildcardList>({
      root: f.folders[0]?.path ?? "",
      names: [...mine, ...fromElsewhere].sort((a, b) => a.localeCompare(b)),
      stats: await wildcardStats(f.roots),
      pictures: await pictures.urls(),
      shared: await listWildcards(await global.ownWildcardRoots(own)),
      global: fromElsewhere,
    });
  });

  /** Share the file that defines a wildcard with every profile (a YAML file: all of it). */
  r.post("/share", async (c) => {
    const { name } = await readJson(c, SharedWildcardBody);
    const profile = profiles.active;
    if (!profile) throw new HttpError(409, "Open a profile first.", "no_profile");
    const found = await (await files()).locate(name);
    if (!found.own)
      throw new HttpError(409, "It's shared from another profile already.", "not_own");
    const file = path.relative(found.root, found.abs).split(path.sep).join("/");
    await global.shareWildcard({ root: found.root, file, path: found.abs }, profile);
    return c.json<SharedWildcardResult>({ file, format: found.format });
  });

  r.post("/unshare", async (c) => {
    const { name } = await readJson(c, SharedWildcardBody);
    const found = await (await files()).locate(name);
    await global.unshareWildcard(found.abs);
    const file = path.relative(found.root, found.abs).split(path.sep).join("/");
    return c.json<SharedWildcardResult>({ file, format: found.format });
  });

  r.get("/tree", async (c) => c.json(await (await files()).tree()));

  /** Wildcard info: where it's defined, its entry count and the first few (?name=people/actors). */
  r.get("/info", async (c) => {
    const name = c.req.query("name")?.trim();
    if (!name) throw new HttpError(400, "Say which wildcard (?name=…).", "no_name");
    return c.json(await (await files()).info(name));
  });

  r.get("/file", async (c) => {
    const parsed = WildcardPath.safeParse(c.req.query("path") ?? "");
    if (!parsed.success) throw new HttpError(400, "Invalid wildcard path.", "bad_path");
    return c.json(await (await files()).read(parsed.data));
  });

  r.put("/file", async (c) => {
    const body = await readJson(c, SaveWildcardBody);
    const saved = await (await files()).save(body.path, body.text, body.baseMtime);
    if (body.renames.length) await renamed(body.renames);
    return c.json(saved);
  });

  r.post("/create", async (c) => {
    const body = await readJson(c, CreateWildcardBody);
    await (await files()).create(body.path, body.type);
    return c.json({ ok: true }, 201);
  });

  r.post("/move", async (c) => {
    const body = await readJson(c, MoveWildcardBody);
    const change = await (await files()).move(body.from, body.to);
    if (change) await renamed([change]);
    return c.json({ ok: true });
  });

  r.post("/trash", async (c) => {
    const body = await readJson(c, WildcardPathBody);
    await (await files()).remove(body.path);
    return c.json({ ok: true });
  });

  r.post("/reveal", async (c) => {
    const body = await readJson(c, WildcardPathBody);
    await revealInFileManager((await files()).abs(body.path));
    return c.json({ ok: true });
  });

  r.post("/rename", async (c) => {
    const body = await readJson(c, RenameWildcardBody);
    const change = await (await files()).rename(body.name, body.to, body.folder);
    await renamed([change]);
    return c.json(change);
  });

  /** The picture you set for a wildcard (its card shows it). */
  r.get("/picture", async (c) =>
    sendFile(await pictures.file(name(c.req.query("name"))), {
      cache: c.req.query("v") ? IMMUTABLE : "no-cache",
      type: "image/jpeg",
    }),
  );
  r.put("/picture", async (c) => {
    const target = name(c.req.query("name"));
    const bytes = await readBody(c, 64 * 1024 * 1024, "Pick an image under 64 MB.");
    if (bytes.byteLength === 0) throw new HttpError(400, "The image is empty.", "empty");
    await pictures.set(target, bytes);
    return c.json({ ok: true });
  });
  r.delete("/picture", async (c) => {
    await pictures.remove(name(c.req.query("name")));
    return c.json({ ok: true });
  });

  r.post("/rename-refs", async (c) => {
    const body = await readJson(c, RenameRefsBody);
    return c.json(await (await files()).renameRefs(body.changes));
  });

  r.post("/open-folder", async (c) => {
    const body = await readJson(c, WildcardFolderBody);
    await openInFileManager(await (await files()).folderPath(body.folder));
    return c.json({ ok: true });
  });

  return r;
}
