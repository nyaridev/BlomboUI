/**
 * Settings → Trash: what the open profile's trash holds. Removing something in Blombo moves it to
 * `<profile>/trash/<kind>/…` (gallery, training, workflows, wildcards, model-pictures…); each of
 * those folders is one section here, with how much it holds. A section is opened in the file
 * manager or emptied, which deletes its files for good. Putting things back stays where each kind
 * has it (Gallery → Trash, a dataset's Removed view), or by hand from the folder.
 */
import { z } from "zod";

export const TrashSection = z.object({
  /** Its folder's name in the trash ("gallery", "training", "workflows"…). */
  id: z.string(),
  files: z.number().int(),
  bytes: z.number(),
});
export type TrashSection = z.infer<typeof TrashSection>;

/** The sections that hold files, by name. */
export const TrashReport = z.object({ sections: z.array(TrashSection) });
export type TrashReport = z.infer<typeof TrashReport>;

/** The section to open or empty; the whole trash without one. */
export const TrashSectionBody = z.object({ section: z.string().min(1).max(255).optional() });
export type TrashSectionBody = z.infer<typeof TrashSectionBody>;

/** How many files an Empty deleted. */
export const EmptiedTrash = z.object({ deleted: z.number().int() });
export type EmptiedTrash = z.infer<typeof EmptiedTrash>;
