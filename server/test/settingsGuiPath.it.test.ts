import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "@effect/vitest";
import { settingsConfigPathProblem } from "../src/settingsGui.ts";

describe("canonical settings config paths", () => {
  it("絶対パスの /./ や symlink の後の .. が同じ実体を指すときは一致とみなす", () => {
    const root = mkdtempSync(join(tmpdir(), "live-mindmap-settings-path-"));
    try {
      mkdirSync(join(root, "real", "inner"), { recursive: true });
      symlinkSync(join(root, "real", "inner"), join(root, "link"), "dir");
      writeFileSync(join(root, "real", "config.json"), "{}");
      expect(settingsConfigPathProblem(join(root, "real", ".", "config.json"), join(root, "real", "config.json"))).toBeUndefined();
      expect(settingsConfigPathProblem(`${root}/link/../config.json`, join(root, "real", "config.json"))).toBeUndefined();
      expect(settingsConfigPathProblem(`${root}/link/../missing.json`, join(root, "real", "missing.json"))).toBeUndefined();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
