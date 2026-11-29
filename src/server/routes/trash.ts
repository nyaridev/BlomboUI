import { Hono } from "hono";
import { TrashItemBody, type TrashItems, TrashSectionBody } from "../../shared/trash.ts";
import { readJson } from "../lib/http.ts";
import { IMMUTABLE, sendFile } from "../lib/send.ts";
import { openInFileManager } from "../services/system.ts";
import type { TrashService } from "../services/trash.ts";

/**
 * Settings → Trash: what the profile's trash holds, a section's items and their pictures, putting
 * an item back, opening a folder, and emptying for good.
 */
export function trashRoutes(trash: TrashService) {
  const r = new Hono();
  r.get("/", async (c) => c.json(await trash.report()));
  r.get("/items", async (c) => {
    const body: TrashItems = { items: await trash.items(c.req.query("section") ?? "") };
    return c.json(body);
  });
  /** A thumbnail; the address carries the picture's size and time. */
  r.get("/thumb", async (c) =>
    sendFile(await trash.thumbFile(c.req.query("section") ?? "", c.req.query("item") ?? ""), {
      cache: IMMUTABLE,
      type: "image/webp",
    }),
  );
  r.post("/restore", async (c) => {
    const { section, item } = await readJson(c, TrashItemBody);
    return c.json(await trash.restore(section, item));
  });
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
