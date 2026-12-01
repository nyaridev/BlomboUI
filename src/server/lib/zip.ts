/**
 * Reading a zip file without holding it in memory (fflate's Unzip over a read stream): profile
 * imports, and downloads that come as a zip.
 */
import { createReadStream } from "node:fs";
import { Unzip, UnzipInflate } from "fflate";

const CHUNK = 256 * 1024;

/** Where one entry of a zip goes while it's read: its chunks in order, then `end`. */
export interface EntrySink {
  write(chunk: Uint8Array): Promise<void> | void;
  end(): Promise<void> | void;
}

/**
 * Read a zip file in chunks and hand each entry to the sink `open` returns for it (null skips
 * the entry without inflating it). What one chunk inflates to is written before the next chunk
 * is read, so memory stays at a chunk's worth and the event loop never waits long.
 */
export async function readZip(
  file: string,
  open: (name: string) => EntrySink | null,
): Promise<void> {
  const writes: (() => Promise<void> | void)[] = [];
  let failed: unknown = null;
  const unzip = new Unzip((entry) => {
    const sink = open(entry.name);
    if (!sink) return;
    entry.ondata = (err, chunk, final) => {
      if (err) {
        failed ??= err;
        return;
      }
      if (chunk.byteLength) writes.push(() => sink.write(chunk));
      if (final) writes.push(() => sink.end());
    };
    entry.start();
  });
  unzip.register(UnzipInflate);
  const flush = async () => {
    if (failed) throw failed;
    for (let next = writes.shift(); next; next = writes.shift()) await next();
  };
  for await (const chunk of createReadStream(file, { highWaterMark: CHUNK })) {
    unzip.push(chunk as Uint8Array);
    await flush();
  }
  unzip.push(new Uint8Array(0), true);
  await flush();
}
