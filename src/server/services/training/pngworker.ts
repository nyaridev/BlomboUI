/**
 * Auto rename's converter (TrainingDatasets.renumber), run as its own process. sharp works on
 * libuv's thread pool, which has four threads unless UV_THREADPOOL_SIZE is set before the process
 * starts (setting it from code is too late), so the server forks this with a wider pool instead of
 * sharing its own four.
 *
 * In: `{ jobs: [from, to][], parallel }`, each `from` written upright as a PNG at `to`.
 * Out: `{ failed }`, the first job (in order) that couldn't be converted, or null. After a failure
 * it starts no more jobs; it exits once every file it opened is closed.
 */
import sharp from "sharp";

/** One thread per image: the images already run side by side. */
sharp.concurrency(1);

interface Request {
  jobs: [string, string][];
  parallel: number;
}

process.once("message", async ({ jobs, parallel }: Request) => {
  const failed: number[] = [];
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(parallel, jobs.length) }, async () => {
      // Every job before a failed one has started, so the lowest failure is the first in order.
      while (next < jobs.length && !failed.length) {
        const i = next++;
        const [from, to] = jobs[i] as [string, string];
        try {
          // Level 1 with adaptive filtering: faster than sharp's default and smaller files.
          await sharp(from, { failOn: "none" })
            .rotate()
            .png({ compressionLevel: 1, adaptiveFiltering: true })
            .toFile(to);
        } catch {
          failed.push(i);
        }
      }
    }),
  );
  process.send?.({ failed: failed.length ? Math.min(...failed) : null }, () => process.exit(0));
});
