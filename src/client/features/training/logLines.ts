/** Turning a training log into the lines its Log view shows. */

/** The Log view shows at most this many of the last lines. */
export const MAX_LINES = 2000;
/** Live text kept in the view: past the high mark, only the low mark's worth is kept. */
const KEEP_HIGH = 512 * 1024;
const KEEP_LOW = 256 * 1024;

/**
 * The log's lines as a terminal would show them: tqdm redraws its progress bar with \r, so a
 * line shows its last drawing only. At most the last `max` lines.
 */
export function logLines(text: string, max = MAX_LINES): string[] {
  const lines = text.split("\n");
  if (lines.at(-1) === "") lines.pop();
  return lines.slice(-max).map((line) => {
    const drawings = line.split("\r").filter((d) => d.trim());
    return drawings.at(-1) ?? "";
  });
}

/** Keep a growing log text bounded, cut at a full line. */
export function trimLog(text: string): string {
  if (text.length <= KEEP_HIGH) return text;
  const tail = text.slice(-KEEP_LOW);
  return tail.slice(tail.indexOf("\n") + 1);
}
