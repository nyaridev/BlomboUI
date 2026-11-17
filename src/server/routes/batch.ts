import { Hono } from "hono";
import { BATCH_SIDES, BATCH_THUMB_SIZES, StartBatchBody } from "../../shared/batch.ts";
import { HttpError, readBody, readJson } from "../lib/http.ts";
import { sendFile } from "../lib/send.ts";
import type { BatchService } from "../services/batch.ts";
import { revealInFileManager } from "../services/system.ts";

const MAX_UPLOAD = 200 * 1024 * 1024;

/** The batch runner: start, stop, the current state, and staging dropped files. */
export function batchRoutes(batch: BatchService) {
  const r = new Hono();

  r.get("/", (c) => c.json(batch.snapshot()));

  r.get("/check/:workflowId", async (c) => c.json(await batch.check(c.req.param("workflowId"))));

  r.post("/", async (c) => {
    const body = await readJson(c, StartBatchBody);
    return c.json(await batch.start(body), 201);
  });

  r.post("/cancel", async (c) => {
    await batch.cancel();
    return c.json(batch.snapshot());
  });

  r.post("/clear", (c) => {
    batch.clear();
    return c.json(batch.snapshot());
  });

  /** An item's input or result picture (?size= for a thumbnail that wide). */
  r.get("/:runId/items/:index/:side", async (c) => {
    const side = BATCH_SIDES.find((s) => s === c.req.param("side"));
    const index = Number(c.req.param("index"));
    const size = c.req.query("size") ? Number(c.req.query("size")) : null;
    if (!side || !Number.isInteger(index) || index < 0)
      throw new HttpError(400, "Ask for an item's input or output.", "bad_item");
    if (size !== null && !BATCH_THUMB_SIZES.some((s) => s === size))
      throw new HttpError(
        400,
        `Thumbnails come in ${BATCH_THUMB_SIZES.join(" or ")} px.`,
        "bad_size",
      );
    const file = await batch.itemFile(c.req.param("runId"), index, side, size);
    return sendFile(file, { range: c.req.header("range") ?? null });
  });

  r.post("/:runId/reveal", async (c) => {
    await revealInFileManager(batch.outputFolder(c.req.param("runId")));
    return c.json({ ok: true });
  });

  /** A dropped image (raw body, ?filename=): kept on the server so the batch can read it. */
  r.post("/files", async (c) => {
    const bytes = await readBody(c, MAX_UPLOAD, "That file is too large (200 MB at most).");
    if (bytes.byteLength === 0) throw new HttpError(400, "The file is empty.", "empty");
    return c.json(await batch.stage(bytes, c.req.query("filename") ?? "image.png"), 201);
  });

  return r;
}
