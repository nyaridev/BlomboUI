/**
 * Reading a job's logs/log.txt for its Log view: the end of it, and what the trainer added
 * since. Every piece ends at a line break (\n, or \r: tqdm redraws its bar with one), so a
 * character is never cut in two (tqdm's █ is three bytes), and terminal colors are taken out.
 */
import fs from "node:fs/promises";
import type { TrainingLog } from "../../../shared/training.ts";
import { stripAnsi } from "../../lib/ansi.ts";

/** How much of the end the Log view starts with. */
export const LOG_TAIL = 256 * 1024;
/** At most this much new log goes out at once; more than that skips ahead. */
export const LOG_CHUNK = 64 * 1024;

const isBreak = (b: number | undefined) => b === 0x0a || b === 0x0d;

/** Bytes `from` to `to` of the file, up to their last line break; null without one. */
export async function readLogPiece(
  file: string,
  from: number,
  to: number,
): Promise<{ text: string; to: number } | null> {
  if (to <= from) return null;
  const handle = await fs.open(file, "r").catch(() => null);
  if (!handle) return null;
  try {
    const buf = Buffer.alloc(to - from);
    const { bytesRead } = await handle.read(buf, 0, buf.length, from);
    let end = bytesRead;
    while (end > 0 && !isBreak(buf[end - 1])) end--;
    if (end === 0) return null;
    return { text: stripAnsi(buf.subarray(0, end).toString("utf8")), to: from + end };
  } finally {
    await handle.close();
  }
}

/**
 * The end of the log up to byte `end` (by default its last line break), from its first full
 * line. `size` is where the text stops: the next piece starts there.
 */
export async function readLogTail(file: string, end?: number): Promise<TrainingLog> {
  const size =
    end ??
    (await fs.stat(file).then(
      (s) => s.size,
      () => 0,
    ));
  const start = Math.max(0, size - LOG_TAIL);
  const piece = await readLogPiece(file, start, size);
  if (!piece) return { text: "", size: start };
  const cut = start > 0 ? piece.text.indexOf("\n") + 1 : 0;
  return { text: piece.text.slice(cut), size: piece.to };
}
