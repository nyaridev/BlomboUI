import { Hono } from "hono";
import { SharedModelBody } from "../../shared/global.ts";
import { HttpError, readJson } from "../lib/http.ts";
import type { GlobalService } from "../services/global.ts";
import type { ModelService } from "../services/models.ts";
import type { ProfileService } from "../services/profiles.ts";

/** Global (ADR-0026): share the active profile's models with every profile, or stop sharing. */
export function globalRoutes(
  global: GlobalService,
  models: ModelService,
  profiles: ProfileService,
) {
  const r = new Hono();

  r.post("/models/share", async (c) => {
    const { id } = await readJson(c, SharedModelBody);
    const profile = profiles.active;
    if (!profile) throw new HttpError(409, "Open a profile first.", "no_profile");
    await global.shareModel(await models.shareInfo(id), profile);
    return c.json({ ok: true });
  });

  r.post("/models/unshare", async (c) => {
    const { id } = await readJson(c, SharedModelBody);
    await global.unshareModel(await models.filePath(id));
    return c.json({ ok: true });
  });

  return r;
}
