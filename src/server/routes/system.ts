import path from "node:path";
import { Hono } from "hono";
import type { SystemInfo } from "../../shared/api.ts";
import { APP_NAME } from "../../shared/constants.ts";
import { CheckPathBody, PickFolderBody, PickImagesBody } from "../../shared/profile.ts";
import type { ServerConfig } from "../config.ts";
import { exists } from "../lib/fsx.ts";
import { HttpError, readJson } from "../lib/http.ts";
import type { ProfileService } from "../services/profiles.ts";
import {
  checkPath,
  openInFileManager,
  pickFolder,
  pickImages,
  readClock,
  revealInFileManager,
} from "../services/system.ts";

export function systemRoutes(config: ServerConfig, profiles: ProfileService) {
  const r = new Hono();

  r.get("/", async (c) => {
    const info: SystemInfo = {
      app: APP_NAME,
      version: config.version,
      dev: config.dev,
      platform: process.platform,
      dataDir: config.dataDir,
      activeProfileId: profiles.active,
      // Read each time, so a change in Windows' settings shows on the next load.
      clock: await readClock(),
    };
    return c.json(info);
  });

  /** Show the open profile's folder in Explorer (Settings → About). */
  r.post("/reveal-profile", async (c) => {
    if (!profiles.active) throw new HttpError(409, "Open a profile first.", "no_profile");
    await revealInFileManager(profiles.dir(profiles.active));
    return c.json({ ok: true });
  });

  /** Open the open profile's trash in Explorer (the avatar menu). Nothing is made for an empty one. */
  r.post("/open-trash", async (c) => {
    if (!profiles.active) throw new HttpError(409, "Open a profile first.", "no_profile");
    const trash = path.join(profiles.dir(profiles.active), "trash");
    if (!(await exists(trash)))
      throw new HttpError(404, "This profile's trash is empty.", "no_trash");
    await openInFileManager(trash);
    return c.json({ ok: true });
  });

  r.post("/check-path", async (c) => {
    const { path } = await readJson(c, CheckPathBody);
    return c.json(await checkPath(path));
  });

  r.post("/pick-folder", async (c) => {
    const body = await readJson(c, PickFolderBody);
    return c.json({ path: await pickFolder(body.title, body.initial) });
  });

  r.post("/pick-images", async (c) => {
    const body = await readJson(c, PickImagesBody);
    return c.json({ paths: await pickImages(body.title) });
  });

  return r;
}
