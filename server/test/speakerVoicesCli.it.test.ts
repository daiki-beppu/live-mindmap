import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NodeHttpClient, NodeServices } from "@effect/platform-node";
import { describe, expect, it } from "@effect/vitest";
import { ConfigProvider, Effect, Layer } from "effect";
import { MapCapture } from "../src/capture.ts";
import { ReviewBuild } from "../src/review.ts";
import { unusedApple } from "./fixtures/appleIntelligence.ts";
import { fakeAudioMix } from "./fixtures/audioMix.ts";
import { runCliEntry } from "./fixtures/cliEntry.ts";
import { readyManagedDeps } from "./fixtures/readyManagedDeps.ts";
import { fakeScreenJpeg } from "./fixtures/screenJpeg.ts";

const temporaryDirectory = Effect.acquireRelease(
  Effect.tryPromise(() => mkdtemp(join(tmpdir(), "speaker-voices-cli-"))),
  (dir) => Effect.promise(() => rm(dir, { recursive: true, force: true })),
);

const cliLayer = (path: string) => Layer.mergeAll(
  NodeServices.layer,
  unusedApple,
  readyManagedDeps,
  NodeHttpClient.layerUndici,
  ConfigProvider.layer(ConfigProvider.fromEnvRecord({ LIVE_MINDMAP_SPEAKER_VOICES: path })),
  Layer.succeed(MapCapture, MapCapture.of({ capture: () => Effect.void })),
  Layer.succeed(ReviewBuild, ReviewBuild.of({ build: Effect.succeed("<!doctype html><html><body></body></html>") })),
  fakeAudioMix().layer,
  fakeScreenJpeg().layer,
);

const store = (speakers: ReadonlyArray<{ id: string; name: string; centroid: readonly number[] }>) => JSON.stringify({
  version: 1,
  speakers: speakers.map((voice) => ({ ...voice, updatedAt: "2026-12-15T00:00:00.000Z" })),
});

describe("cli speaker", () => {
  it.live("list は名前と id を出し、forget は名前で声の特徴を消す", () => Effect.gen(function* () {
    const root = yield* temporaryDirectory;
    const path = join(root, "speakers.json");
    yield* Effect.tryPromise(() => writeFile(path, store([
      { id: "11111111-1111-4111-8111-111111111111", name: "田中", centroid: [1, 0] },
      { id: "22222222-2222-4222-8222-222222222222", name: "鈴木", centroid: [0, 1] },
    ])));
    const layer = cliLayer(path);

    const listed = yield* runCliEntry(["speaker", "list"], layer);
    expect(listed.code).toBe(0);
    expect(listed.stdout).toContain("11111111");
    expect(listed.stdout).toContain("田中");
    expect(listed.stdout).not.toContain("1,0");

    const forgotten = yield* runCliEntry(["speaker", "forget", "田中"], layer);
    expect(forgotten.code).toBe(0);
    expect(forgotten.stdout).toContain("田中");

    const remaining = yield* runCliEntry(["speaker", "list"], layer);
    expect(remaining.stdout).not.toContain("田中");
    expect(remaining.stdout).toContain("鈴木");
  }).pipe(Effect.scoped));

  it.live("別人の名前と id の頭が一致しても誤って消さない", () => Effect.gen(function* () {
    const root = yield* temporaryDirectory;
    const path = join(root, "speakers.json");
    yield* Effect.tryPromise(() => writeFile(path, store([
      { id: "aaaaaaaa-1111", name: "田中", centroid: [1, 0] },
      { id: "bbbbbbbb-2222", name: "aaaaaaaa", centroid: [0, 1] },
    ])));
    const layer = cliLayer(path);
    const ambiguous = yield* runCliEntry(["speaker", "forget", "aaaaaaaa"], layer);
    expect(ambiguous.code).toBe(1);
    const listed = yield* runCliEntry(["speaker", "list"], layer);
    expect(listed.stdout).toContain("| aaaaaaaa- | 田中");
    expect(listed.stdout).toContain("| bbbbbbbb | aaaaaaaa");
    expect((yield* runCliEntry(["speaker", "forget", "aaaaaaaa-"], layer)).code).toBe(0);
  }).pipe(Effect.scoped));

  it.live("forget は名前または id の頭が複数に当たるときは消さず、無いときは失敗する", () => Effect.gen(function* () {
    const root = yield* temporaryDirectory;
    const path = join(root, "speakers.json");
    yield* Effect.tryPromise(() => writeFile(path, store([
      { id: "aaaaaaaa-1111-4111-8111-111111111111", name: "田中", centroid: [1, 0] },
      { id: "aaaaaaaa-2222-4222-8222-222222222222", name: "田中", centroid: [0, 1] },
    ])));
    const layer = cliLayer(path);

    const ambiguousName = yield* runCliEntry(["speaker", "forget", "田中"], layer);
    expect(ambiguousName.code).toBe(1);
    expect(ambiguousName.stderr).toContain("複数の話者");

    const ambiguous = yield* runCliEntry(["speaker", "forget", "aaaaaaaa"], layer);
    expect(ambiguous.code).toBe(1);
    expect(ambiguous.stderr).toContain("複数の話者");

    const missing = yield* runCliEntry(["speaker", "forget", "佐藤"], layer);
    expect(missing.code).toBe(1);
    expect(missing.stderr).toContain("残っている声の特徴にはありません");
  }).pipe(Effect.scoped));
});
