/**
 * blombo_captions.py's own checks (`python blombo_captions.py`), run when Python is on the PATH:
 * the caption patch runs inside ai-toolkit's Python, so Node can only start it.
 */
import { spawnSync } from "node:child_process";
import path from "node:path";
import { describe, expect, it } from "vitest";

const python = ["python", "python3", "py"].find(
  (cmd) => spawnSync(cmd, ["--version"], { encoding: "utf8" }).status === 0,
);

describe("blombo_captions.py", () => {
  it.skipIf(!python)("passes its own checks", () => {
    const run = spawnSync(python ?? "", [path.join(import.meta.dirname, "blombo_captions.py")], {
      encoding: "utf8",
    });
    expect(run.stderr).toBe("");
    expect(run.stdout.trim()).toBe("blombo_captions: ok");
  });
});
