/**
 * HTTP app: /api routes plus the built client in production. Routes stay thin; services
 * hold the logic. Errors become `{ error, code }` JSON with the right status.
 */
import fs from "node:fs";
import path from "node:path";
import { serveStatic } from "@hono/node-server/serve-static";
import { type Context, Hono } from "hono";
import type { ApiErrorBody } from "../shared/api.ts";
import type { Services } from "./context.ts";
import { localOnly } from "./lib/guard.ts";
import { HttpError } from "./lib/http.ts";
import { autocompleteRoutes } from "./routes/autocomplete.ts";
import { batchRoutes } from "./routes/batch.ts";
import { bridgeAdminRoutes, bridgeRoutes } from "./routes/bridge.ts";
import { civitaiRoutes } from "./routes/civitai.ts";
import { comfyRoutes } from "./routes/comfy.ts";
import { compareRoutes } from "./routes/compare.ts";
import { devRoutes } from "./routes/dev.ts";
import { downloadRoutes } from "./routes/downloads.ts";
import { fileInfoRoutes } from "./routes/fileinfo.ts";
import { galleryRoutes } from "./routes/gallery.ts";
import { globalRoutes } from "./routes/global.ts";
import { historyRoutes } from "./routes/history.ts";
import { jobRoutes } from "./routes/jobs.ts";
import { leftoverRoutes } from "./routes/leftovers.ts";
import { managerRoutes } from "./routes/manager.ts";
import { modelRoutes } from "./routes/models.ts";
import { profileRoutes } from "./routes/profiles.ts";
import { scopeRoutes } from "./routes/scopes.ts";
import { scriptRoutes } from "./routes/scripts.ts";
import { settingsRoutes } from "./routes/settings.ts";
import { stageRoutes } from "./routes/stages.ts";
import { systemRoutes } from "./routes/system.ts";
import { trainingRoutes } from "./routes/training.ts";
import { trashRoutes } from "./routes/trash.ts";
import { wildcardRoutes } from "./routes/wildcards.ts";
import { workflowRoutes } from "./routes/workflows.ts";

export function createApp(services: Services) {
  const { config, profiles, supervisor, workflows, queue, settings, gallery, models } = services;
  const app = new Hono();

  app.onError((error, c) => {
    if (error instanceof HttpError) {
      const body: ApiErrorBody = { error: error.message, code: error.code, details: error.details };
      return c.json(body, error.status);
    }
    console.error(error);
    const body: ApiErrorBody = { error: "Something went wrong on the server.", code: "internal" };
    return c.json(body, 500);
  });

  // Only Blombo's own pages may call the API (cross-site requests, DNS rebinding).
  app.use("/api/*", localOnly);

  const api = new Hono();
  api.route("/system", systemRoutes(config, profiles));
  api.route("/profiles", profileRoutes(profiles, services.installPresets, services.backup));
  api.route("/bridge", bridgeRoutes(services.bridge));
  api.route("/comfy/bridge", bridgeAdminRoutes(services.bridge));
  api.route(
    "/comfy",
    comfyRoutes(supervisor, services.installer, services.nodePacks, config.runtimeDir),
  );
  api.route(
    "/workflows",
    workflowRoutes(
      config,
      workflows,
      supervisor,
      services.layouts,
      services.bridge,
      services.workflowCheck,
      services.stages,
    ),
  );
  api.route("/scripts", scriptRoutes(services.scripts));
  api.route("/compare", compareRoutes(services.compare));
  api.route("/batch", batchRoutes(services.batch));
  api.route("/stages", stageRoutes(services.stages));
  api.route("/autocomplete", autocompleteRoutes(services.autocomplete));
  api.route("/jobs", jobRoutes(queue, services.scripts, services.longVideo));
  api.route(
    "/wildcards",
    wildcardRoutes(profiles, services.wildcardPictures, services.wildcardsRenamed, services.global),
  );
  api.route("/leftovers", leftoverRoutes(services.leftovers));
  api.route("/trash", trashRoutes(services.trash));
  api.route("/settings", settingsRoutes(profiles, settings));
  api.route(
    "/training",
    trainingRoutes({
      installer: services.trainer,
      hub: services.trainingHub,
      jobs: services.trainingJobs,
      parts: services.trainingParts,
      runner: services.training,
      runtimeDir: config.runtimeDir,
      fakeTrainer: config.fakeTrainer,
    }),
  );
  api.route(
    "/gallery",
    galleryRoutes(gallery, {
      history: services.history,
      autocomplete: services.autocomplete,
      imports: services.imports,
    }),
  );
  api.route(
    "/history",
    historyRoutes({
      history: services.history,
      queue,
      workflows,
      gallery,
      snippets: services.snippets,
    }),
  );
  api.route("/models", modelRoutes(models, services.lookup));
  api.route("/global", globalRoutes(services.global, models, profiles));
  api.route("/scopes", scopeRoutes(services.scopes));
  api.route("/civitai", civitaiRoutes(services.civitai));
  api.route("/downloads", downloadRoutes(services.downloads));
  api.route("/manager", managerRoutes(services.catalog));
  api.route("/fileinfo", fileInfoRoutes(gallery, models));
  if (config.dev) api.route("/dev", devRoutes(services.devInfo));
  api.all("*", (c) => c.json({ error: "Unknown API route.", code: "not_found" }, 404));
  app.route("/api", api);

  if (fs.existsSync(config.clientDist)) {
    const root = path.relative(process.cwd(), config.clientDist);
    app.use(
      "/assets/*",
      serveStatic({
        root,
        onFound: (_p, c) => c.header("cache-control", "public, max-age=31536000, immutable"),
      }),
    );
    // The page must be checked every time: a cached index.html keeps pointing at the old
    // (immutable) assets, so a rebuilt client wouldn't show until the browser's guess expires.
    const noCache = (c: Context) => c.header("cache-control", "no-cache");
    app.use(
      "*",
      serveStatic({
        root,
        onFound: (p, c) => {
          if (p.endsWith(".html")) noCache(c);
        },
      }),
    );
    const index = fs.readFileSync(path.join(config.clientDist, "index.html"), "utf8");
    app.get("*", (c) => {
      noCache(c);
      return c.html(index);
    });
  } else if (!config.dev) {
    app.get("*", (c) =>
      c.text("The web client is not built yet. Run `npm run build` or start-web.bat.", 503),
    );
  }

  return app;
}
