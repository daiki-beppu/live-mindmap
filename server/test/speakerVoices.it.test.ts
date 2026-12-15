import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "@effect/vitest";
import { NodeServices } from "@effect/platform-node";
import { Effect } from "effect";
import { readSpeakerVoices, rememberSpeakerVoice, writeSpeakerVoices } from "../src/speakerVoices.ts";

const entry = (id: string, name: string, centroid: readonly number[]) => ({ id, name, centroid, updatedAt: "2026-12-15T00:00:00.000Z" });

describe("話者の声の特徴のファイル", () => {
  it.effect("名前と centroid を原子的に保存し、600 で読み返せる", () => {
    const root = mkdtempSync(join(tmpdir(), "speaker-voices-test-"));
    return Effect.gen(function* () {
      const path = join(root, "new", "speakers.json");
      yield* rememberSpeakerVoice(path, "田中", [1, 0]);

      const stored = yield* readSpeakerVoices(path);
      expect(stored.speakers).toHaveLength(1);
      expect(stored.speakers[0]).toMatchObject({ name: "田中", centroid: [1, 0] });
      expect(statSync(path).mode & 0o777).toBe(0o600);
      expect(statSync(join(root, "new")).mode & 0o777).toBe(0o700);

      yield* rememberSpeakerVoice(path, "鈴木", [0.99, 0.01]);
      const renamed = yield* readSpeakerVoices(path);
      expect(renamed.speakers).toHaveLength(1);
      expect(renamed.speakers[0]).toMatchObject({ name: "鈴木", centroid: [0.99, 0.01] });
    }).pipe(
      Effect.ensuring(Effect.sync(() => rmSync(root, { recursive: true, force: true }))),
      Effect.provide(NodeServices.layer),
    );
  });

  it.effect("保存した JSON を読み返せ、途中のロックや一時ファイルを残さない", () => {
    const root = mkdtempSync(join(tmpdir(), "speaker-voices-test-"));
    return Effect.gen(function* () {
      const path = join(root, "speakers.json");
      chmodSync(root, 0o750);
      yield* writeSpeakerVoices(path, { version: 1, speakers: [entry("a", "田中", [1, 0])] });
      expect(statSync(root).mode & 0o777).toBe(0o750);
      expect(JSON.parse(readFileSync(path, "utf8"))).toEqual({ version: 1, speakers: [entry("a", "田中", [1, 0])] });
      expect(existsSync(`${path}.lock`)).toBe(false);
    }).pipe(
      Effect.ensuring(Effect.sync(() => rmSync(root, { recursive: true, force: true }))),
      Effect.provide(NodeServices.layer),
    );
  });
});
