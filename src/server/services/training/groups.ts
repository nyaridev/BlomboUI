/**
 * The dataset list's groups and order (ADR-0023 §6), in the profile's dataset-groups.json: only
 * Blombo's arrangement, never the dataset folders themselves (shared/datasetgroups.ts).
 */
import fs from "node:fs/promises";
import path from "node:path";
import {
  cleanGroups,
  type DatasetGroupsFile,
  DatasetGroupsFile as FileSchema,
  forgetDataset,
  renameInGroups,
} from "../../../shared/datasetgroups.ts";
import { salvage } from "../../../shared/salvage.ts";
import { writeJsonAtomic } from "../../lib/fsx.ts";
import { HttpError } from "../../lib/http.ts";
import type { ProfileService } from "../profiles.ts";

export const GROUPS_FILE = "dataset-groups.json";

export class DatasetGroups {
  private readonly profiles: ProfileService;
  /** Changes run one at a time, so a save and a delete never write over each other. */
  private chain: Promise<unknown> = Promise.resolve();

  constructor(opts: { profiles: ProfileService }) {
    this.profiles = opts.profiles;
  }

  private file(): string {
    const id = this.profiles.active;
    if (!id) throw new HttpError(409, "Open a profile first.", "no_profile");
    return path.join(this.profiles.dir(id), GROUPS_FILE);
  }

  async get(): Promise<DatasetGroupsFile> {
    let text: string;
    try {
      text = await fs.readFile(this.file(), "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return FileSchema.parse({});
      throw error;
    }
    try {
      // It's hand-editable: keep every group and name that's still valid.
      return cleanGroups(salvage(FileSchema, JSON.parse(text)).data);
    } catch {
      throw new HttpError(
        500,
        `${GROUPS_FILE} couldn't be read. Fix or move it in the profile folder.`,
        "bad_dataset_groups",
      );
    }
  }

  private change(fn: (current: DatasetGroupsFile) => DatasetGroupsFile) {
    const run = this.chain
      .catch(() => undefined)
      .then(async () => {
        const next = cleanGroups(fn(await this.get()));
        await writeJsonAtomic(this.file(), next);
        return next;
      });
    this.chain = run;
    return run;
  }

  /** The whole arrangement, as the list sends it after a change. */
  save(file: DatasetGroupsFile): Promise<DatasetGroupsFile> {
    return this.change(() => file);
  }

  /** A deleted dataset leaves its group, so a new one of the same name starts ungrouped. */
  async forget(name: string): Promise<void> {
    if (await this.listed(name)) await this.change((c) => forgetDataset(c, name));
  }

  /** A renamed dataset keeps its place. */
  async rename(from: string, to: string): Promise<void> {
    if (await this.listed(from)) await this.change((c) => renameInGroups(c, from, to));
  }

  /** Only when it's listed: no file is made for nothing, and a damaged one never blocks a change. */
  private async listed(name: string): Promise<boolean> {
    const cur = await this.get().catch(() => null);
    const k = name.toLowerCase();
    return [cur?.ungrouped ?? [], ...(cur?.groups ?? []).map((g) => g.datasets)].some((names) =>
      names.some((n) => n.toLowerCase() === k),
    );
  }
}
