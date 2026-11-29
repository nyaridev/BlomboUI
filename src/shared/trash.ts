/**
 * Settings → Trash: what the open profile's trash holds. Removing something in Blombo moves it to
 * `<profile>/trash/<kind>/…` (gallery, training, workflows, wildcards, model-pictures…); each of
 * those folders is one section here, with how much it holds. A section is opened in the file
 * manager or emptied, which deletes its files for good.
 *
 * An open section lists its items: what was removed together (a gallery image, a dataset's removed
 * image, a dataset, a training job, a workflow; for the other kinds, each folder or file in the
 * section), with a picture when it is or holds one. The five kinds named are put back from here;
 * the rest carry no record of where they were, so they go back by hand from the folder.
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

/** Trash thumbnails' longest side. */
export const TRASH_THUMB = 160;

export const TrashItem = z.object({
  /** Its place in the section ("mx2f-7d29", "_removed/steve/1795-r3ps"): names it for Restore. */
  id: z.string(),
  name: z.string(),
  /** What it is, or the dataset an image was removed from; empty when the name says it. */
  detail: z.string(),
  files: z.number().int(),
  bytes: z.number(),
  /** Its picture (a thumbnail), when it is one or holds one. */
  thumb: z.string().nullable(),
  /** Restore puts it back where it was. */
  restorable: z.boolean(),
});
export type TrashItem = z.infer<typeof TrashItem>;

export const TrashItems = z.object({ items: z.array(TrashItem) });
export type TrashItems = z.infer<typeof TrashItems>;

/** One item of a section, to put back. */
export const TrashItemBody = z.object({
  section: z.string().min(1).max(255),
  item: z.string().min(1).max(1000),
});
export type TrashItemBody = z.infer<typeof TrashItemBody>;

/** What came back, by the name it has now. */
export const RestoredTrash = z.object({ name: z.string() });
export type RestoredTrash = z.infer<typeof RestoredTrash>;
