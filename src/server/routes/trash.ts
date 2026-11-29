import { Hono } from "hono";
import { TrashSectionBody } from "../../shared/trash.ts";
import { readJson } from "../lib/http.ts";
import { openInFileManager } from "../services/system.ts";
import type { TrashService } from "../services/trash.ts";

/** Settings → Trash: what the profile's trash holds, opening it, and emptying it for good. */
export function trashRoutes(trash: TrashService) {
  const r = new Hono();
  r.get("/", async (c) => c.json(await trash.report()));
  r.post("/open", async (c) => {
    const { section } = await readJson(c, TrashSectionBody);
    await openInFileManager(await trash.folder(section));
    return c.json({ ok: true });
  });
  r.post("/empty", async (c) => {
    const { section } = await readJson(c, TrashSectionBody);
    return c.json(await trash.empty(section));
  });
  return r;
}
