import path from "node:path";
import { Hono } from "hono";
import { TrainerInstallBody, type TrainerStatus } from "../../shared/training.ts";
import { readJson } from "../lib/http.ts";
import { revealInFileManager } from "../services/system.ts";
import {
  AITK_PIN,
  installFolderName,
  listTrainerInstalls,
  trainersRoot,
} from "../services/training/aitk.ts";
import type { TrainerInstaller } from "../services/training/installer.ts";

/** LoRA training (ADR-0023). For now: the trainer's installs and installing the pinned one. */
export function trainingRoutes(installer: TrainerInstaller, runtimeDir: string) {
  const r = new Hono();

  r.get("/trainer", async (c) => {
    const body: TrainerStatus = {
      pin: { version: AITK_PIN.version, commit: AITK_PIN.commit, folder: installFolderName() },
      installs: await listTrainerInstalls(runtimeDir),
      install: installer.state(),
    };
    return c.json(body);
  });

  r.post("/trainer/install", async (c) => {
    await installer.start(await readJson(c, TrainerInstallBody));
    return c.json(installer.state(), 202);
  });

  r.post("/trainer/install/cancel", (c) => {
    installer.cancel();
    return c.json(installer.state());
  });

  /** Show the installs in Explorer (older ones are the user's to remove). */
  r.post("/trainer/reveal", async (c) => {
    const [newest] = await listTrainerInstalls(runtimeDir);
    await revealInFileManager(
      newest ? path.join(trainersRoot(runtimeDir), newest.folder) : trainersRoot(runtimeDir),
    );
    return c.json({ ok: true });
  });

  return r;
}
