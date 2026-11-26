import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { LOG_TAIL, readLogPiece, readLogTail } from "./logfile.ts";

const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "blombo-log-"));
afterAll(() => fs.rm(tmp, { recursive: true, force: true }));

describe("job log", () => {
  it("cuts at the last line break, never inside a character", async () => {
    const file = path.join(tmp, "log.txt");
    // tqdm redraws with \r; █ is three bytes; the last bar isn't finished yet.
    await fs.writeFile(file, "Loading\n\x1b[32m 10%|█   |\r 20%|██  |\r 30%|██");
    const size = (await fs.stat(file)).size;
    const piece = await readLogPiece(file, 0, size);
    expect(piece?.text).toBe("Loading\n 10%|█   |\r 20%|██  |\r");
    expect(piece?.to).toBe(size - Buffer.byteLength(" 30%|██"));
    expect(await readLogPiece(file, piece?.to ?? 0, size)).toBeNull();
    expect(await readLogTail(file)).toEqual({ text: piece?.text, size: piece?.to });
    expect(await readLogTail(path.join(tmp, "missing.txt"))).toEqual({ text: "", size: 0 });
  });

  it("starts a long log's end at a full line", async () => {
    const file = path.join(tmp, "long.txt");
    const line = "step 12345 loss 0.0532 lr 0.0001\n";
    await fs.writeFile(file, line.repeat(Math.ceil((LOG_TAIL * 2) / line.length)));
    const tail = await readLogTail(file);
    expect(tail.text.startsWith("step")).toBe(true);
    expect(tail.text.length).toBeLessThanOrEqual(LOG_TAIL);
    expect(tail.size).toBe((await fs.stat(file)).size);
  });
});
