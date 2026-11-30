/**
 * The trainer patches' own checks (`python blombo_captions.py`, `python blombo_extra.py`), run
 * when Python is on the PATH: they run inside ai-toolkit's Python, so Node can only start them.
 */
import { spawnSync } from "node:child_process";
import path from "node:path";
import { describe, expect, it } from "vitest";

const python = ["python", "python3", "py"].find(
  (cmd) => spawnSync(cmd, ["--version"], { encoding: "utf8" }).status === 0,
);

describe.each(["blombo_captions", "blombo_extra"])("%s.py", (name) => {
  it.skipIf(!python)("passes its own checks", () => {
    const run = spawnSync(python ?? "", [path.join(import.meta.dirname, `${name}.py`)], {
      encoding: "utf8",
    });
    expect(run.stderr).toBe("");
    expect(run.stdout.trim()).toBe(`${name}: ok`);
  });
});
