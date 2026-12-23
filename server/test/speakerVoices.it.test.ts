import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "@effect/vitest";
import { NodeServices } from "@effect/platform-node";
import { Effect } from "effect";
import { readSpeakerVoices, rememberSpeakerVoice, rememberSpeakerVoices, writeSpeakerVoices } from "../src/speakerVoices.ts";

const entry = (id: string, name: string, centroid: readonly number[]) => ({ id, name, centroid, updatedAt: "2026-12-15T00:00:00.000Z" });
const unit = (degrees: number) => {
  const radians = degrees * Math.PI / 180;
  return [Math.cos(radians), Math.sin(radians)];
};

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

      yield* rememberSpeakerVoice(path, "田中", [0.99, 0.01]);
      const updated = yield* readSpeakerVoices(path);
      expect(updated.speakers).toHaveLength(1);
      expect(updated.speakers[0]).toMatchObject({ name: "田中", centroid: [0.99, 0.01] });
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

  it.effect("近い同名の重複登録は、次の保存で複数見本の 1 件へまとまる", () => {
    const root = mkdtempSync(join(tmpdir(), "speaker-voices-test-"));
    return Effect.gen(function* () {
      const path = join(root, "speakers.json");
      yield* writeSpeakerVoices(path, {
        version: 1,
        speakers: [entry("a", "田中", [1, 0]), entry("b", "田中", unit(35))],
      });
      yield* rememberSpeakerVoices(path, [{ name: "佐藤", centroid: [0, 1] }]);

      const stored = JSON.parse(readFileSync(path, "utf8"));
      expect(stored.speakers).toHaveLength(2);
      expect(stored.speakers[0]).toMatchObject({ id: "a", name: "田中" });
      expect(stored.speakers[0].centroids).toHaveLength(2);
      expect(stored.speakers[1]).toMatchObject({ name: "佐藤" });
    }).pipe(
      Effect.ensuring(Effect.sync(() => rmSync(root, { recursive: true, force: true }))),
      Effect.provide(NodeServices.layer),
    );
  });

  it.effect("同じ登録に近い別名の声は、訂正の順序や照合先の重複によらず両方残す", () => {
    const root = mkdtempSync(join(tmpdir(), "speaker-voices-test-"));
    return Effect.gen(function* () {
      const path = join(root, "speakers.json");
      const a = { name: "田中", centroid: [1, 0], updateId: "a" };
      const b = { name: "鈴木", centroid: [0.99, 0.01] };
      for (const entries of [[a, b], [b, a], [a, { ...b, updateId: "a" }], [{ ...a, updateId: undefined }, b]]) {
        yield* writeSpeakerVoices(path, { version: 1, speakers: [entry("a", "旧名", [1, 0])] });
        yield* rememberSpeakerVoices(path, entries);
        const stored = yield* readSpeakerVoices(path);
        if (entries.some((voice) => "updateId" in voice && voice.updateId !== undefined)) {
          expect(stored.speakers).toMatchObject([{ id: "a", name: a.name }, { name: b.name }]);
        } else {
          expect(stored.speakers).toHaveLength(3);
          expect(stored.speakers).toContainEqual(expect.objectContaining({ id: "a", name: "旧名" }));
          expect(stored.speakers).toContainEqual(expect.objectContaining({ name: a.name }));
          expect(stored.speakers).toContainEqual(expect.objectContaining({ name: b.name }));
        }
      }
    }).pipe(
      Effect.ensuring(Effect.sync(() => rmSync(root, { recursive: true, force: true }))),
      Effect.provide(NodeServices.layer),
    );
  });

  it.effect("同じ会議で別名を付けた近い声は、一件にまとめず別々に保存する", () => {
    const root = mkdtempSync(join(tmpdir(), "speaker-voices-test-"));
    return Effect.gen(function* () {
      const path = join(root, "speakers.json");
      yield* rememberSpeakerVoices(path, [
        { name: "田中", centroid: [1, 0] },
        { name: "鈴木", centroid: [0.99, 0.01] },
      ]);

      const stored = yield* readSpeakerVoices(path);
      expect(stored.speakers).toHaveLength(2);
      expect(stored.speakers.map((voice) => voice.name)).toEqual(["田中", "鈴木"]);
    }).pipe(
      Effect.ensuring(Effect.sync(() => rmSync(root, { recursive: true, force: true }))),
      Effect.provide(NodeServices.layer),
    );
  });

  it.effect("同じ会議の新規登録と既存の別人の両方に近い声は、既存の登録を上書きせず別に保存する", () => {
    const root = mkdtempSync(join(tmpdir(), "speaker-voices-test-"));
    return Effect.gen(function* () {
      const path = join(root, "speakers.json");
      yield* writeSpeakerVoices(path, { version: 1, speakers: [entry("existing", "佐藤", [0.9659258262890683, -0.25881904510252074])] });
      yield* rememberSpeakerVoices(path, [
        { name: "田中", centroid: [0.9659258262890683, 0.25881904510252074] },
        { name: "鈴木", centroid: [1, 0] },
      ]);

      const stored = yield* readSpeakerVoices(path);
      expect(stored.speakers).toHaveLength(3);
      expect(stored.speakers).toContainEqual(expect.objectContaining({ id: "existing", name: "佐藤" }));
      expect(stored.speakers).toContainEqual(expect.objectContaining({ name: "田中" }));
      expect(stored.speakers).toContainEqual(expect.objectContaining({ name: "鈴木" }));
    }).pipe(
      Effect.ensuring(Effect.sync(() => rmSync(root, { recursive: true, force: true }))),
      Effect.provide(NodeServices.layer),
    );
  });

  it.effect("会議中に曖昧だった声を、訂正で一件に減った候補の別人へ重ねない", () => {
    const root = mkdtempSync(join(tmpdir(), "speaker-voices-test-"));
    return Effect.gen(function* () {
      const path = join(root, "speakers.json");
      yield* writeSpeakerVoices(path, {
        version: 1,
        speakers: [
          entry("alice", "Alice", [0.9659258262890683, 0.25881904510252074]),
          entry("bob", "Bob", [0.9659258262890683, -0.25881904510252074]),
        ],
      });
      yield* rememberSpeakerVoices(path, [
        { name: "Dave", centroid: [0, 1], updateId: "alice" },
        { name: "Carol", centroid: [1, 0] },
      ]);

      const stored = yield* readSpeakerVoices(path);
      expect(stored.speakers).toHaveLength(3);
      expect(stored.speakers).toContainEqual(expect.objectContaining({ id: "alice", name: "Dave" }));
      expect(stored.speakers).toContainEqual(expect.objectContaining({ id: "bob", name: "Bob", centroid: [0.9659258262890683, -0.25881904510252074] }));
      expect(stored.speakers).toContainEqual(expect.objectContaining({ name: "Carol" }));
    }).pipe(
      Effect.ensuring(Effect.sync(() => rmSync(root, { recursive: true, force: true }))),
      Effect.provide(NodeServices.layer),
    );
  });

  it.effect("近い別名があっても、同じ名前で付け直した声は既存の登録を更新する", () => {
    const root = mkdtempSync(join(tmpdir(), "speaker-voices-test-"));
    return Effect.gen(function* () {
      const path = join(root, "speakers.json");
      yield* writeSpeakerVoices(path, {
        version: 1,
        speakers: [
          entry("alice", "Alice", [0.9659258262890683, 0.25881904510252074]),
          entry("bob", "Bob", [0.9659258262890683, -0.25881904510252074]),
          entry("carol", "Carol", [1, 0]),
        ],
      });
      yield* rememberSpeakerVoices(path, [{ name: "Carol", centroid: [0.995, 0.005] }]);

      const stored = yield* readSpeakerVoices(path);
      expect(stored.speakers).toHaveLength(3);
      expect(stored.speakers).toContainEqual(expect.objectContaining({ id: "carol", name: "Carol", centroid: [0.995, 0.005] }));
    }).pipe(
      Effect.ensuring(Effect.sync(() => rmSync(root, { recursive: true, force: true }))),
      Effect.provide(NodeServices.layer),
    );
  });
  it.effect("競合した話者の照合は、同じ会議の訂正が終わったあとの名前で行う", () => {
    const root = mkdtempSync(join(tmpdir(), "speaker-voices-test-"));
    return Effect.gen(function* () {
      const path = join(root, "speakers.json");
      yield* writeSpeakerVoices(path, {
        version: 1,
        speakers: [entry("shared", "田中", [1, 0]), entry("suzuki", "鈴木", [0.99, 0.01])],
      });
      yield* rememberSpeakerVoices(path, [
        { name: "鈴木", centroid: [0.995, 0.005], requiredId: "shared", excludeIds: ["shared"] },
        { name: "佐藤", centroid: [0, 1], updateId: "suzuki" },
      ]);

      const stored = yield* readSpeakerVoices(path);
      expect(stored.speakers).toHaveLength(3);
      expect(stored.speakers).toContainEqual(expect.objectContaining({ id: "shared", name: "田中", centroid: [1, 0] }));
      expect(stored.speakers).toContainEqual(expect.objectContaining({ id: "suzuki", name: "佐藤", centroid: [0, 1] }));
      expect(stored.speakers).toContainEqual(expect.objectContaining({ name: "鈴木", centroid: [0.995, 0.005] }));
    }).pipe(
      Effect.ensuring(Effect.sync(() => rmSync(root, { recursive: true, force: true }))),
      Effect.provide(NodeServices.layer),
    );
  });
});
