import { describe, expect, it } from "vitest";
import { logLines, trimLog } from "./logLines";

describe("log lines", () => {
  it("shows each tqdm bar's last drawing", () => {
    expect(logLines("Loading model\n 10%|█  |\r 20%|██ |\r\nDone\n")).toEqual([
      "Loading model",
      " 20%|██ |",
      "Done",
    ]);
    expect(logLines("a\nb\nc", 2)).toEqual(["b", "c"]);
    expect(logLines("")).toEqual([]);
  });

  it("keeps a long live log bounded at a full line", () => {
    const text = "line of the log\n".repeat(50_000);
    const kept = trimLog(text);
    expect(kept.length).toBeLessThan(text.length);
    expect(kept.startsWith("line of the log\n")).toBe(true);
    expect(trimLog("short\n")).toBe("short\n");
  });
});
