/**
 * The files a drop holds, with dropped folders walked: each file comes with its path inside the
 * drop ("steve/a.png"), so a caption can pair with the image in its own folder.
 *
 * Entries are taken from the DataTransfer before the first await, because the browser empties
 * it once the drop event is over: call `filesFromDrop` inside the handler, before awaiting
 * anything. A folder's reader answers in batches (Chrome: at most 100 a call), so it's read
 * until it answers with none.
 */
export interface DroppedFile {
  file: File;
  /** Its path inside the drop, "/"-separated: "a.png", or "steve/a.png" from a dropped folder. */
  path: string;
}

/** The parts of the File and Directory Entries API used here, so tests can stand in for them. */
export interface DropEntry {
  isFile: boolean;
  isDirectory: boolean;
  fullPath: string;
  file?(ok: (file: File) => void, fail: (error: unknown) => void): void;
  createReader?(): {
    readEntries(ok: (entries: DropEntry[]) => void, fail: (error: unknown) => void): void;
  };
}

export function filesFromDrop(data: DataTransfer): Promise<DroppedFile[]> {
  const entries = Array.from(data.items).flatMap((item) => {
    const entry = item.kind === "file" ? item.webkitGetAsEntry() : null;
    return entry ? [entry as unknown as DropEntry] : [];
  });
  // Without the entries API: the plain list (files only).
  if (!entries.length)
    return Promise.resolve(Array.from(data.files).map((file) => ({ file, path: file.name })));
  return filesFromEntries(entries);
}

/** A file input's files (a picked folder's carry `webkitRelativePath`). */
export function filesFromInput(list: FileList | null): DroppedFile[] {
  return Array.from(list ?? []).map((file) => ({
    file,
    path: file.webkitRelativePath || file.name,
  }));
}

export async function filesFromEntries(entries: DropEntry[]): Promise<DroppedFile[]> {
  const out: DroppedFile[] = [];
  const walk = async (entry: DropEntry): Promise<void> => {
    if (entry.isFile && entry.file) {
      const read = entry.file.bind(entry);
      const file = await new Promise<File>((ok, fail) => read(ok, fail));
      out.push({ file, path: entry.fullPath.replace(/^\/+/, "") });
    } else if (entry.isDirectory && entry.createReader) {
      const reader = entry.createReader();
      for (;;) {
        const batch = await new Promise<DropEntry[]>((ok, fail) => reader.readEntries(ok, fail));
        if (!batch.length) break;
        for (const child of batch) await walk(child);
      }
    }
  };
  for (const entry of entries) await walk(entry);
  return out;
}
