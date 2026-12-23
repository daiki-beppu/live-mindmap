import { TestUpdaterLayer } from "./fixtures/sessionLayers.ts";
import { readFileSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "@effect/vitest";
import { Cause, ConfigProvider, Effect, Exit, Layer } from "effect";
import { DiffUpdater, type InferredSpeakerName, type SpeakerNamesFrame } from "../src/core/index.ts";
import { localUpdaterLayer, type LocalModel } from "../src/localDiffUpdater.ts";
import { defaultClaude } from "../src/modelSelection.ts";
import { SessionSinks } from "../src/sessionSinks.ts";
import { fakeExportServices } from "./fixtures/exportServices.ts";
import { trackedFileSystem } from "./fixtures/trackedFileSystem.ts";

const fileIo = trackedFileSystem();
const { settle, settleUntil } = fileIo;
const sinksLayer = (updaterLayer: Layer.Layer<DiffUpdater>) =>
  Layer.merge(SessionSinks.layer, Layer.succeed(TestUpdaterLayer, updaterLayer)).pipe(Layer.provide(fakeExportServices({ fileSystem: fileIo.layer })));

const segment = (slot: number, start: number, end: number) => ({ type: "speaker", track: "相手", start, end, slot, final: true }) as const;
const centroidAt = (slot: number, centroid: readonly number[]) => ({ type: "speaker-centroid", track: "相手", slot, centroid: [...centroid] }) as const;
// voiceEvidenceA・voiceEvidenceB は cos 0.82、voiceEvidenceQuery はどちらとも cos 0.88。
const voiceEvidenceA = [1, 0, 0, 0];
const voiceEvidenceB = [0.82, 0.5723635208501675, 0, 0];
const voiceEvidenceQuery = [0.88, 0.2767471968945865, 0.38601941532905953, 0];
const competingVoiceEvidence = (similarity: number) => [...voiceEvidenceQuery.slice(0, 3).map((x) => x * similarity), Math.sqrt(1 - similarity ** 2)];
const settledAt = (to: number) => ({ type: "speaker-settled", track: "相手", to }) as const;
const mixed = (slot: number, start: number) => ({ type: "speaker-mixed", track: "相手", slot, start }) as const;
const SPEAKER_OFF = { type: "speaker-off", start: 0, reason: "モデルなし" } as const;
const logEvents = (dir: string) => readFileSync(join(dir, "log.jsonl"), "utf8").split("\n").filter((l) => l !== "").map((l) => JSON.parse(l));
const nameLines = (dir: string) => logEvents(dir).filter((e) => e.type === "speaker-name");
const writeVoices = (path: string, speakers: ReadonlyArray<{ id: string; name: string; centroid: readonly number[] }>) => {
  writeFileSync(path, JSON.stringify({
    version: 1,
    speakers: speakers.map((voice) => ({ ...voice, updatedAt: "2026-12-15T00:00:00.000Z" })),
  }));
};

const recordingAi = () => ({
  updaterLayer: Layer.succeed(DiffUpdater, DiffUpdater.of({ update: () => Effect.succeed({ ops: [] }) })),
});

const namingAi = (...script: (InferredSpeakerName[] | undefined)[]) => {
  let n = 0;
  const updaterLayer = Layer.succeed(DiffUpdater, DiffUpdater.of({ update: () => Effect.sync(() => {
    const names = script[n++];
    return names ? { ops: [], names } : { ops: [] };
  }) }));
  return { updaterLayer };
};
const claim = (label: string, name: string, evidence: string, basis: InferredSpeakerName["basis"] = "名乗り"): InferredSpeakerName => ({ label, name, evidence, basis });

const rejected = <A, E>(effect: Effect.Effect<A, E>) => Effect.exit(effect).pipe(Effect.map((exit) => Exit.isFailure(exit) && Cause.hasFails(exit.cause) && !Cause.hasDies(exit.cause)));

const openSession = Effect.fnUntraced(function* (updaterLayer: Layer.Layer<DiffUpdater>, options: { speakerOff?: boolean } = {}) {
  const sinks = yield* SessionSinks;
  const dir = yield* sinks.createDir(yield* Effect.acquireRelease(Effect.promise(() => mkdtemp(join(tmpdir(), "speaker-names-it-"))), (d) => Effect.promise(() => rm(d, { recursive: true, force: true }))));
  const frames: SpeakerNamesFrame[] = [];
  const sink = yield* sinks.open({ updaterLayer: (yield* TestUpdaterLayer), model: defaultClaude, dir, title: "週次",
    send: (frame) => Effect.sync(() => { if ("type" in frame && frame.type === "speaker-names") frames.push(frame); }) });
  if (options.speakerOff) yield* sink.speaker(SPEAKER_OFF);
  const diffs = () => logEvents(dir).filter((e) => e.type === "diff").length;
  const say = (n: number, slot: number, start: number) => Effect.gen(function* () {
    yield* sink.speaker(segment(slot, start, start + 2));
    yield* sink.speaker(settledAt(start + 2));
    yield* sink.final({ track: "相手", start, end: start + 2, text: `発言${n}です` });
    yield* settleUntil(() => diffs() === n);
  });
  const sayUnlabeled = (n: number, start: number) => Effect.gen(function* () {
    yield* sink.final({ track: "相手", start, end: start + 2, text: `発言${n}です` });
    yield* settleUntil(() => diffs() === n);
  });
  return { sink, dir, frames, say, sayUnlabeled };
});

describe("話者の名前（実物の SessionSinks + 偽の AI）", () => {
  it.effect("地図なしの録画セッションも、発言のラベルへの手入力をログとframeへ繋ぐ", () => {
    const { updaterLayer } = recordingAi();
    return Effect.gen(function* () {
      const sinks = yield* SessionSinks;
      const root = yield* Effect.acquireRelease(Effect.promise(() => mkdtemp(join(tmpdir(), "speaker-names-no-map-"))),
        (dir) => Effect.promise(() => rm(dir, { recursive: true, force: true })));
      const dir = yield* sinks.createDir(root);
      const frames: SpeakerNamesFrame[] = [];
      const sink = yield* sinks.openRecorded({ noMap: true, dir, title: "地図なし",
        send: (frame) => Effect.sync(() => { if (frame.type === "speaker-names") frames.push(frame); }),
        recorded: { realtime: false, progress: () => Effect.void, paused: () => Effect.void },
      });
      yield* sink.speaker(segment(5, 0, 2));
      yield* sink.speaker(settledAt(2));
      yield* sink.final({ track: "相手", start: 0, end: 2, text: "発言です" });
      yield* sink.end({ kind: "入れ切る" });
      yield* sink.nameSpeaker({ label: "相手 A", name: "田中" });
      expect(nameLines(dir).map(({ label, name, source }) => ({ label, name, source }))).toEqual([
        { label: "相手 A", name: "田中", source: "手入力" },
      ]);
      expect(frames).toEqual([{ type: "speaker-names", names: [] }, { type: "speaker-names", names: [{ label: "相手 A", name: "田中" }] }]);
    }).pipe(Effect.provide(sinksLayer(updaterLayer)));
  });

  it.effect("手入力を名前ログ・frame・ライブの書き出しへ渡す", () => {
    const { updaterLayer } = recordingAi();
    return Effect.gen(function* () {
      const { sink, dir, frames, say } = yield* openSession(updaterLayer);
      yield* say(1, 5, 10);
      yield* say(2, 6, 20);

      yield* sink.nameSpeaker({ label: "相手 B", name: "田中" });
      yield* say(3, 6, 30);
      yield* settle;

      const lines = nameLines(dir);
      expect(lines).toHaveLength(1);
      const { at, ...rest } = lines[0];
      expect(Number.isNaN(Date.parse(at))).toBe(false);
      expect(rest).toEqual({ type: "speaker-name", label: "相手 B", name: "田中", source: "手入力" });
      expect(logEvents(dir).filter((e) => e.type === "remark").map((e) => e.remark.speaker)).toEqual(["相手 A", "相手 B", "相手 B"]);

      expect(frames).toEqual([
        { type: "speaker-names", names: [] },
        { type: "speaker-names", names: [{ label: "相手 B", name: "田中" }] },
      ]);
      const { writeOut } = yield* sink.end({ kind: "入れ切る" });
      yield* writeOut;
      expect(JSON.parse(readFileSync(join(dir, "map.json"), "utf8")).speakerNames).toEqual({ "相手 B": "田中" });
    }).pipe(Effect.provide(sinksLayer(updaterLayer)));
  });

  it.effect("名前を付けられないもの（自分・まだ振っていないラベル・ラベルの無い「相手」・空の名前）は失敗し、表・ログ・フレームに何も出ない。その後も付けられる", () => {
    const { updaterLayer } = recordingAi();
    return Effect.gen(function* () {
      const { sink, dir, frames, say } = yield* openSession(updaterLayer);
      yield* say(1, 5, 10);

      for (const label of ["自分", "相手 B", "相手", "仮", ""]) {
        expect([label, yield* rejected(sink.nameSpeaker({ label, name: "田中" }))]).toEqual([label, true]);
      }
      for (const name of ["", "  ", "　"]) {
        expect([name, yield* rejected(sink.nameSpeaker({ label: "相手 A", name }))]).toEqual([name, true]);
      }
      expect(nameLines(dir)).toEqual([]);
      expect(frames).toEqual([{ type: "speaker-names", names: [] }]);

      yield* sink.nameSpeaker({ label: "相手 A", name: "田中" });
      yield* say(2, 6, 20);
      yield* sink.nameSpeaker({ label: "相手 B", name: "鈴木" });
      yield* say(3, 6, 30);
      yield* settle;
      expect(frames.at(-1)).toEqual({ type: "speaker-names", names: [{ label: "相手 A", name: "田中" }, { label: "相手 B", name: "鈴木" }] });
    }).pipe(Effect.provide(sinksLayer(updaterLayer)));
  });

  it.effect("namesNeverRemoved: 混入でラベルを戻しても、起動し直しても、付いた名前は外れない", () => {
    const { updaterLayer } = recordingAi();
    return Effect.gen(function* () {
      const { sink, frames, say, sayUnlabeled } = yield* openSession(updaterLayer);
      yield* say(1, 5, 10);
      yield* say(2, 6, 20);
      yield* sink.nameSpeaker({ label: "相手 B", name: "田中" });

      yield* sink.speaker(mixed(6, 25));
      yield* sink.speakersRenumbered;
      yield* sink.speaker(SPEAKER_OFF);
      yield* sayUnlabeled(3, 30);
      yield* settle;

      expect(frames.at(-1)).toEqual({ type: "speaker-names", names: [{ label: "相手 B", name: "田中" }] });
    }).pipe(Effect.provide(sinksLayer(updaterLayer)));
  });

  it.effect("名前はセッションの中だけ。新しく開いたセッションは空の表で始まり、前のセッションの名前を持ち越さない", () => {
    const { updaterLayer } = recordingAi();
    return Effect.gen(function* () {
      const first = yield* openSession(updaterLayer);
      yield* first.say(1, 5, 10);
      yield* first.sink.nameSpeaker({ label: "相手 A", name: "田中" });
      expect(first.frames.at(-1)).toEqual({ type: "speaker-names", names: [{ label: "相手 A", name: "田中" }] });

      const second = yield* openSession(updaterLayer);
      expect(second.frames).toEqual([{ type: "speaker-names", names: [] }]);
      yield* second.say(1, 5, 10);
      yield* settle;

      expect(nameLines(second.dir)).toEqual([]);
    }).pipe(Effect.provide(sinksLayer(updaterLayer)));
  });

  it.effect("前のセッションで名前を付けた声が次のセッションに近く届くと、出どころ「引き継ぎ」で同じ名前を付け、表へ出す", () => {
    const { updaterLayer } = recordingAi();
    return Effect.gen(function* () {
      const root = yield* Effect.acquireRelease(
        Effect.promise(() => mkdtemp(join(tmpdir(), "speaker-voices-it-"))),
        (dir) => Effect.promise(() => rm(dir, { recursive: true, force: true })),
      );
      const voicePath = join(root, "speakers.json");
      const voiceConfig = ConfigProvider.fromEnvRecord({ LIVE_MINDMAP_SPEAKER_VOICES: voicePath });
      const openWithVoices = openSession(updaterLayer).pipe(Effect.provideService(ConfigProvider.ConfigProvider, voiceConfig));
      yield* Effect.scoped(Effect.gen(function* () {
        const first = yield* openWithVoices;
        yield* first.sink.speaker(centroidAt(5, [1, 0]));
        yield* first.say(1, 5, 10);
        yield* first.sink.nameSpeaker({ label: "相手 A", name: "田中" });
      }));
      expect(JSON.parse(readFileSync(voicePath, "utf8")).speakers).toHaveLength(1);

      const second = yield* openWithVoices;
      yield* second.sink.speaker(centroidAt(5, [0.99, 0.01]));
      yield* second.say(1, 5, 10);
      yield* settleUntil(() => nameLines(second.dir).some((line) => line.source === "引き継ぎ"));

      expect(nameLines(second.dir).map(({ at: _at, ...rest }) => rest)).toEqual([
        { type: "speaker-name", label: "相手 A", name: "田中", source: "引き継ぎ" },
      ]);
      const types = logEvents(second.dir).map((event) => event.type);
      expect(types.indexOf("speaker-name")).toBeLessThan(types.indexOf("remark"));
      expect(types.indexOf("speaker-name")).toBeLessThan(types.indexOf("diff"));
      expect(second.frames.at(-1)).toEqual({ type: "speaker-names", names: [{ label: "相手 A", name: "田中" }] });
    }).pipe(Effect.provide(sinksLayer(updaterLayer)));
  });

  it.effect("0.9 に届かない声でも、同名の独立した見本が複数あり別名と十分離れていれば次のセッションへ引き継ぐ", () => {
    const { updaterLayer } = recordingAi();
    return Effect.gen(function* () {
      const root = yield* Effect.acquireRelease(
        Effect.promise(() => mkdtemp(join(tmpdir(), "speaker-voices-relaxed-"))),
        (dir) => Effect.promise(() => rm(dir, { recursive: true, force: true })),
      );
      const voicePath = join(root, "speakers.json");
      writeVoices(voicePath, [
        { id: "voice-tanaka-a", name: "田中", centroid: voiceEvidenceA },
        { id: "voice-tanaka-b", name: "田中", centroid: voiceEvidenceB },
      ]);
      const voiceConfig = ConfigProvider.fromEnvRecord({ LIVE_MINDMAP_SPEAKER_VOICES: voicePath });
      const session = yield* openSession(updaterLayer).pipe(Effect.provideService(ConfigProvider.ConfigProvider, voiceConfig));

      yield* session.sink.speaker(centroidAt(5, voiceEvidenceQuery));
      yield* session.say(1, 5, 10);
      yield* settleUntil(() => nameLines(session.dir).some((line) => line.source === "引き継ぎ"));

      expect(nameLines(session.dir).map(({ at: _at, ...rest }) => rest)).toEqual([
        { type: "speaker-name", label: "相手 A", name: "田中", source: "引き継ぎ" },
      ]);
    }).pipe(Effect.provide(sinksLayer(updaterLayer)));
  });

  it.effect("0.9 に届かない声でも、別名の登録が近いときは取り違えずに付けない", () => {
    const { updaterLayer } = recordingAi();
    return Effect.gen(function* () {
      const root = yield* Effect.acquireRelease(
        Effect.promise(() => mkdtemp(join(tmpdir(), "speaker-voices-ambiguous-relaxed-"))),
        (dir) => Effect.promise(() => rm(dir, { recursive: true, force: true })),
      );
      const voicePath = join(root, "speakers.json");
      writeVoices(voicePath, [
        { id: "voice-tanaka-a", name: "田中", centroid: voiceEvidenceA },
        { id: "voice-tanaka-b", name: "田中", centroid: voiceEvidenceB },
        { id: "voice-suzuki", name: "鈴木", centroid: competingVoiceEvidence(0.84) },
      ]);
      const voiceConfig = ConfigProvider.fromEnvRecord({ LIVE_MINDMAP_SPEAKER_VOICES: voicePath });
      const session = yield* openSession(updaterLayer).pipe(Effect.provideService(ConfigProvider.ConfigProvider, voiceConfig));

      yield* session.sink.speaker(centroidAt(5, voiceEvidenceQuery));
      yield* session.say(1, 5, 10);
      yield* settle;

      expect(nameLines(session.dir)).toEqual([]);
    }).pipe(Effect.provide(sinksLayer(updaterLayer)));
  });

  it.effect("引き継げず同じ名前を手で付け直した声は、登録を増やさずずれた見本として足し、次は引き継ぐ", () => {
    const { updaterLayer } = recordingAi();
    return Effect.gen(function* () {
      const root = yield* Effect.acquireRelease(
        Effect.promise(() => mkdtemp(join(tmpdir(), "speaker-voices-add-sample-"))),
        (dir) => Effect.promise(() => rm(dir, { recursive: true, force: true })),
      );
      const voicePath = join(root, "speakers.json");
      writeVoices(voicePath, [{ id: "voice-tanaka", name: "田中", centroid: voiceEvidenceA }]);
      const voiceConfig = ConfigProvider.fromEnvRecord({ LIVE_MINDMAP_SPEAKER_VOICES: voicePath });
      const openWithVoices = openSession(updaterLayer).pipe(Effect.provideService(ConfigProvider.ConfigProvider, voiceConfig));

      yield* Effect.scoped(Effect.gen(function* () {
        const session = yield* openWithVoices;
        yield* session.sink.speaker(centroidAt(5, voiceEvidenceB));
        yield* session.say(1, 5, 10);
        yield* session.sink.nameSpeaker({ label: "相手 A", name: "田中" });
      }));

      const stored = JSON.parse(readFileSync(voicePath, "utf8"));
      expect(stored.speakers).toHaveLength(1);
      expect(stored.speakers[0]).toMatchObject({ id: "voice-tanaka", name: "田中", centroid: voiceEvidenceB });
      expect(stored.speakers[0].centroids).toHaveLength(2);

      const second = yield* openWithVoices;
      yield* second.sink.speaker(centroidAt(5, voiceEvidenceQuery));
      yield* second.say(1, 5, 10);
      yield* settleUntil(() => nameLines(second.dir).some((line) => line.source === "引き継ぎ"));
      expect(nameLines(second.dir).map(({ at: _at, ...rest }) => rest)).toEqual([
        { type: "speaker-name", label: "相手 A", name: "田中", source: "引き継ぎ" },
      ]);
    }).pipe(Effect.provide(sinksLayer(updaterLayer)));
  });

  it.effect("起動し直し後の保留が続いた枠は新しいラベルに確定し、保存済みの声から名前を引き継ぐ", () => {
    const { updaterLayer } = recordingAi();
    return Effect.gen(function* () {
      const root = yield* Effect.acquireRelease(
        Effect.promise(() => mkdtemp(join(tmpdir(), "speaker-voices-pending-restart-"))),
        (dir) => Effect.promise(() => rm(dir, { recursive: true, force: true })),
      );
      const voicePath = join(root, "speakers.json");
      writeVoices(voicePath, [{ id: "voice-tanaka", name: "田中", centroid: [1, 0] }]);
      const voiceConfig = ConfigProvider.fromEnvRecord({ LIVE_MINDMAP_SPEAKER_VOICES: voicePath });
      const session = yield* openSession(updaterLayer).pipe(Effect.provideService(ConfigProvider.ConfigProvider, voiceConfig));
      const unit = (degrees: number) => {
        const radians = degrees * Math.PI / 180;
        return [Math.cos(radians), Math.sin(radians)];
      };

      yield* session.sink.speaker(centroidAt(5, unit(65)));
      yield* session.say(1, 5, 10);
      yield* session.sink.speakersRenumbered;
      yield* session.sink.speaker(centroidAt(0, unit(20)));
      yield* session.sink.speaker(segment(0, 20, 22));
      yield* session.sink.speaker(settledAt(22));
      yield* session.sink.final({ track: "相手", start: 20, end: 22, text: "起動し直しのあとの発言です" });
      yield* session.sink.final({ track: "自分", start: 27, end: 28, text: "自分の発言です" });
      yield* session.sink.speaker(segment(0, 35, 37));
      yield* session.sink.speaker(settledAt(37));
      yield* session.sink.final({ track: "相手", start: 35, end: 37, text: "保留が解けたあとの発言です" });
      yield* settleUntil(() => nameLines(session.dir).some((line) => line.source === "引き継ぎ"));

      expect(nameLines(session.dir).map(({ at: _at, ...rest }) => rest)).toEqual([
        { type: "speaker-name", label: "相手 B", name: "田中", source: "引き継ぎ" },
      ]);
      expect(logEvents(session.dir).filter((event) => event.type === "remark").map((event) => event.remark.speaker)).toEqual(["相手 A", undefined, "自分", "相手 B"]);
    }).pipe(Effect.provide(sinksLayer(updaterLayer)));
  });

  it.effect("初回の centroid では当たらなくても、後の近い centroid であらためて引き継ぐ", () => {
    const { updaterLayer } = recordingAi();
    return Effect.gen(function* () {
      const root = yield* Effect.acquireRelease(
        Effect.promise(() => mkdtemp(join(tmpdir(), "speaker-voices-retry-"))),
        (dir) => Effect.promise(() => rm(dir, { recursive: true, force: true })),
      );
      const voicePath = join(root, "speakers.json");
      writeVoices(voicePath, [{ id: "voice-tanaka", name: "田中", centroid: [1, 0] }]);
      const voiceConfig = ConfigProvider.fromEnvRecord({ LIVE_MINDMAP_SPEAKER_VOICES: voicePath });
      const session = yield* openSession(updaterLayer).pipe(Effect.provideService(ConfigProvider.ConfigProvider, voiceConfig));

      yield* session.sink.speaker(centroidAt(5, [0.5, 0.5]));
      yield* session.say(1, 5, 10);
      expect(nameLines(session.dir)).toEqual([]);

      yield* session.sink.speaker(centroidAt(5, [0.99, 0.01]));
      yield* session.say(2, 5, 20);
      yield* settleUntil(() => nameLines(session.dir).some((line) => line.source === "引き継ぎ"));

      const types = logEvents(session.dir).map((event) => event.type);
      const inherited = types.indexOf("speaker-name");
      expect(types.indexOf("remark")).toBeLessThan(inherited);
      expect(types.indexOf("remark", inherited)).toBeGreaterThan(inherited);
      expect(nameLines(session.dir).map(({ at: _at, ...rest }) => rest)).toEqual([
        { type: "speaker-name", label: "相手 A", name: "田中", source: "引き継ぎ" },
      ]);
    }).pipe(Effect.provide(sinksLayer(updaterLayer)));
  });

  it.effect("最後の発言のあとに届いた centroid も、書き出す前に照合して名前を残す", () => {
    const { updaterLayer } = recordingAi();
    return Effect.gen(function* () {
      const root = yield* Effect.acquireRelease(
        Effect.promise(() => mkdtemp(join(tmpdir(), "speaker-voices-late-"))),
        (dir) => Effect.promise(() => rm(dir, { recursive: true, force: true })),
      );
      const voicePath = join(root, "speakers.json");
      writeVoices(voicePath, [{ id: "voice-tanaka", name: "田中", centroid: [1, 0] }]);
      const voiceConfig = ConfigProvider.fromEnvRecord({ LIVE_MINDMAP_SPEAKER_VOICES: voicePath });
      const session = yield* openSession(updaterLayer).pipe(Effect.provideService(ConfigProvider.ConfigProvider, voiceConfig));

      yield* session.say(1, 5, 10);
      yield* session.sink.speaker(centroidAt(5, [0.99, 0.01]));
      const { writeOut } = yield* session.sink.end({ kind: "入れ切る" });
      yield* writeOut;

      expect(nameLines(session.dir).map(({ label, name, source }) => ({ label, name, source }))).toEqual([
        { label: "相手 A", name: "田中", source: "引き継ぎ" },
      ]);
      expect(JSON.parse(readFileSync(join(session.dir, "map.json"), "utf8")).speakerNames).toEqual({ "相手 A": "田中" });
    }).pipe(Effect.provide(sinksLayer(updaterLayer)));
  });

  it.effect("応答の推定よりあとに届いた centroid では、先に保存済みの声へ照合してから名前を保存する", () => {
    const { updaterLayer } = namingAi([claim("相手 A", "鈴木", "r1", "呼びかけへの応答")]);
    return Effect.gen(function* () {
      const root = yield* Effect.acquireRelease(
        Effect.promise(() => mkdtemp(join(tmpdir(), "speaker-voices-inferred-first-"))),
        (dir) => Effect.promise(() => rm(dir, { recursive: true, force: true })),
      );
      const voicePath = join(root, "speakers.json");
      writeVoices(voicePath, [{ id: "voice-tanaka", name: "田中", centroid: [1, 0] }]);
      const voiceConfig = ConfigProvider.fromEnvRecord({ LIVE_MINDMAP_SPEAKER_VOICES: voicePath });

      yield* Effect.scoped(Effect.gen(function* () {
        const session = yield* openSession(updaterLayer).pipe(Effect.provideService(ConfigProvider.ConfigProvider, voiceConfig));
        yield* session.say(1, 5, 10);
        yield* settleUntil(() => nameLines(session.dir).some((line) => line.source === "推定"));
        yield* session.sink.speaker(centroidAt(5, [0.99, 0.01]));
        yield* settleUntil(() => nameLines(session.dir).some((line) => line.source === "引き継ぎ"));

        expect(nameLines(session.dir).map(({ label, name, source }) => ({ label, name, source }))).toEqual([
          { label: "相手 A", name: "鈴木", source: "推定" },
          { label: "相手 A", name: "田中", source: "引き継ぎ" },
        ]);
      }));

      const stored = JSON.parse(readFileSync(voicePath, "utf8"));
      expect(stored.speakers).toHaveLength(1);
      expect(stored.speakers[0]).toMatchObject({ id: "voice-tanaka", name: "田中" });
    }).pipe(Effect.provide(sinksLayer(updaterLayer)));
  });

  it.effect("引き継いだ名前を訂正すると、centroid が照合範囲から外れていても同じ登録を直す", () => {
    const { updaterLayer } = recordingAi();
    return Effect.gen(function* () {
      const root = yield* Effect.acquireRelease(
        Effect.promise(() => mkdtemp(join(tmpdir(), "speaker-voices-correction-"))),
        (dir) => Effect.promise(() => rm(dir, { recursive: true, force: true })),
      );
      const voicePath = join(root, "speakers.json");
      writeVoices(voicePath, [{ id: "voice-tanaka", name: "田中", centroid: [1, 0] }]);
      const voiceConfig = ConfigProvider.fromEnvRecord({ LIVE_MINDMAP_SPEAKER_VOICES: voicePath });

      yield* Effect.scoped(Effect.gen(function* () {
        const session = yield* openSession(updaterLayer).pipe(Effect.provideService(ConfigProvider.ConfigProvider, voiceConfig));
        yield* session.sink.speaker(centroidAt(5, [0.99, 0.01]));
        yield* session.say(1, 5, 10);
        yield* settleUntil(() => nameLines(session.dir).some((line) => line.source === "引き継ぎ"));
        yield* session.sink.speaker(centroidAt(5, [0, 1]));
        yield* session.sink.nameSpeaker({ label: "相手 A", name: "鈴木" });
      }));

      const stored = JSON.parse(readFileSync(voicePath, "utf8"));
      expect(stored.speakers).toHaveLength(1);
      expect(stored.speakers[0]).toMatchObject({ id: "voice-tanaka", name: "鈴木", centroid: [0, 1] });
    }).pipe(Effect.provide(sinksLayer(updaterLayer)));
  });

  it.effect("0.9 に届かない引き継ぎの訂正では、取り違えた登録を残して別に保存する", () => {
    const { updaterLayer } = recordingAi();
    return Effect.gen(function* () {
      const root = yield* Effect.acquireRelease(
        Effect.promise(() => mkdtemp(join(tmpdir(), "speaker-voices-weak-correction-"))),
        (dir) => Effect.promise(() => rm(dir, { recursive: true, force: true })),
      );
      const voicePath = join(root, "speakers.json");
      writeVoices(voicePath, [
        { id: "voice-tanaka-a", name: "田中", centroid: voiceEvidenceA },
        { id: "voice-tanaka-b", name: "田中", centroid: voiceEvidenceB },
      ]);
      const voiceConfig = ConfigProvider.fromEnvRecord({ LIVE_MINDMAP_SPEAKER_VOICES: voicePath });

      yield* Effect.scoped(Effect.gen(function* () {
        const session = yield* openSession(updaterLayer).pipe(Effect.provideService(ConfigProvider.ConfigProvider, voiceConfig));
        yield* session.sink.speaker(centroidAt(5, voiceEvidenceQuery));
        yield* session.say(1, 5, 10);
        yield* settleUntil(() => nameLines(session.dir).some((line) => line.source === "引き継ぎ"));
        yield* session.sink.nameSpeaker({ label: "相手 A", name: "鈴木" });
      }));

      const stored = JSON.parse(readFileSync(voicePath, "utf8"));
      expect(stored.speakers).toHaveLength(2);
      const original = stored.speakers.find((voice: { id: string }) => voice.id === "voice-tanaka-a");
      expect(original).toMatchObject({ name: "田中" });
      expect(original?.centroids).toHaveLength(2);
      expect(stored.speakers).toContainEqual(expect.objectContaining({ name: "鈴木", centroid: voiceEvidenceQuery }));
    }).pipe(Effect.provide(sinksLayer(updaterLayer)));
  });

  it.effect("0.9 に届かない引き継ぎの訂正後に声を消すと、訂正名でも復活させない", () => {
    const { updaterLayer } = recordingAi();
    return Effect.gen(function* () {
      const root = yield* Effect.acquireRelease(
        Effect.promise(() => mkdtemp(join(tmpdir(), "speaker-voices-weak-forget-"))),
        (dir) => Effect.promise(() => rm(dir, { recursive: true, force: true })),
      );
      const voicePath = join(root, "speakers.json");
      writeVoices(voicePath, [
        { id: "voice-tanaka-a", name: "田中", centroid: voiceEvidenceA },
        { id: "voice-tanaka-b", name: "田中", centroid: voiceEvidenceB },
      ]);
      const voiceConfig = ConfigProvider.fromEnvRecord({ LIVE_MINDMAP_SPEAKER_VOICES: voicePath });

      yield* Effect.scoped(Effect.gen(function* () {
        const session = yield* openSession(updaterLayer).pipe(Effect.provideService(ConfigProvider.ConfigProvider, voiceConfig));
        yield* session.sink.speaker(centroidAt(5, voiceEvidenceQuery));
        yield* session.say(1, 5, 10);
        yield* settleUntil(() => nameLines(session.dir).some((line) => line.source === "引き継ぎ"));
        yield* session.sink.nameSpeaker({ label: "相手 A", name: "鈴木" });
        writeVoices(voicePath, []);
      }));

      const stored = JSON.parse(readFileSync(voicePath, "utf8"));
      expect(stored.speakers).toEqual([]);
    }).pipe(Effect.provide(sinksLayer(updaterLayer)));
  });

  it.effect("引き継いだあと centroid が離れても、訂正がなければ保存済みの声を更新しない", () => {
    const { updaterLayer } = recordingAi();
    return Effect.gen(function* () {
      const root = yield* Effect.acquireRelease(
        Effect.promise(() => mkdtemp(join(tmpdir(), "speaker-voices-drift-"))),
        (dir) => Effect.promise(() => rm(dir, { recursive: true, force: true })),
      );
      const voicePath = join(root, "speakers.json");
      writeVoices(voicePath, [{ id: "voice-tanaka", name: "田中", centroid: [1, 0] }]);
      const voiceConfig = ConfigProvider.fromEnvRecord({ LIVE_MINDMAP_SPEAKER_VOICES: voicePath });

      yield* Effect.scoped(Effect.gen(function* () {
        const session = yield* openSession(updaterLayer).pipe(Effect.provideService(ConfigProvider.ConfigProvider, voiceConfig));
        yield* session.sink.speaker(centroidAt(5, [0.99, 0.01]));
        yield* session.say(1, 5, 10);
        yield* settleUntil(() => nameLines(session.dir).some((line) => line.source === "引き継ぎ"));
        yield* session.sink.speaker(centroidAt(5, [0, 1]));
      }));

      const stored = JSON.parse(readFileSync(voicePath, "utf8"));
      expect(stored.speakers).toHaveLength(1);
      expect(stored.speakers[0]).toMatchObject({ id: "voice-tanaka", name: "田中", centroid: [1, 0] });
    }).pipe(Effect.provide(sinksLayer(updaterLayer)));
  });

  it.effect("初回が外れて推定名が付いても、後の centroid で保存済みの声へ当たる", () => {
    const { updaterLayer } = namingAi([claim("相手 A", "鈴木", "r1", "呼びかけへの応答")]);
    return Effect.gen(function* () {
      const root = yield* Effect.acquireRelease(
        Effect.promise(() => mkdtemp(join(tmpdir(), "speaker-voices-provisional-"))),
        (dir) => Effect.promise(() => rm(dir, { recursive: true, force: true })),
      );
      const voicePath = join(root, "speakers.json");
      writeVoices(voicePath, [{ id: "voice-tanaka", name: "田中", centroid: [1, 0] }]);
      const voiceConfig = ConfigProvider.fromEnvRecord({ LIVE_MINDMAP_SPEAKER_VOICES: voicePath });

      const unit = (degrees: number) => {
        const radian = degrees * Math.PI / 180;
        return [Math.cos(radian), Math.sin(radian)];
      };
      yield* Effect.scoped(Effect.gen(function* () {
        const session = yield* openSession(updaterLayer).pipe(Effect.provideService(ConfigProvider.ConfigProvider, voiceConfig));
        yield* session.sink.speaker(centroidAt(5, unit(40)));
        yield* session.say(1, 5, 10);
        yield* settleUntil(() => nameLines(session.dir).some((line) => line.source === "推定"));

        yield* session.sink.speaker(centroidAt(5, unit(28)));
        yield* session.say(2, 5, 20);
        yield* session.sink.speaker(centroidAt(5, unit(5)));
        yield* session.say(3, 5, 30);

        expect(nameLines(session.dir).map(({ label, name, source }) => ({ label, name, source }))).toEqual([
          { label: "相手 A", name: "鈴木", source: "推定" },
          { label: "相手 A", name: "田中", source: "引き継ぎ" },
        ]);
      }));

      const stored = JSON.parse(readFileSync(voicePath, "utf8"));
      expect(stored.speakers).toHaveLength(1);
      expect(stored.speakers[0]).toMatchObject({ id: "voice-tanaka", name: "田中", centroid: [1, 0] });
    }).pipe(Effect.provide(sinksLayer(updaterLayer)));
  });

  it.effect("会議の途中で削除した声は引き継がない", () => {
    const { updaterLayer } = recordingAi();
    return Effect.gen(function* () {
      const root = yield* Effect.acquireRelease(
        Effect.promise(() => mkdtemp(join(tmpdir(), "speaker-voices-forgotten-"))),
        (dir) => Effect.promise(() => rm(dir, { recursive: true, force: true })),
      );
      const voicePath = join(root, "speakers.json");
      writeVoices(voicePath, [{ id: "voice-tanaka", name: "田中", centroid: [1, 0] }]);
      const voiceConfig = ConfigProvider.fromEnvRecord({ LIVE_MINDMAP_SPEAKER_VOICES: voicePath });
      const session = yield* openSession(updaterLayer).pipe(Effect.provideService(ConfigProvider.ConfigProvider, voiceConfig));

      writeVoices(voicePath, []);
      yield* session.sink.speaker(centroidAt(5, [0.99, 0.01]));
      yield* session.say(1, 5, 10);
      yield* settle;

      expect(nameLines(session.dir)).toEqual([]);
    }).pipe(Effect.provide(sinksLayer(updaterLayer)));
  });

  it.effect("引き継いだ名前の訂正を元に戻すと、保存済みの名前も元のままにする", () => {
    const { updaterLayer } = recordingAi();
    return Effect.gen(function* () {
      const root = yield* Effect.acquireRelease(
        Effect.promise(() => mkdtemp(join(tmpdir(), "speaker-voices-revert-"))),
        (dir) => Effect.promise(() => rm(dir, { recursive: true, force: true })),
      );
      const voicePath = join(root, "speakers.json");
      writeVoices(voicePath, [{ id: "voice-tanaka", name: "田中", centroid: [1, 0] }]);
      const voiceConfig = ConfigProvider.fromEnvRecord({ LIVE_MINDMAP_SPEAKER_VOICES: voicePath });

      yield* Effect.scoped(Effect.gen(function* () {
        const session = yield* openSession(updaterLayer).pipe(Effect.provideService(ConfigProvider.ConfigProvider, voiceConfig));
        yield* session.sink.speaker(centroidAt(5, [0.99, 0.01]));
        yield* session.say(1, 5, 10);
        yield* settleUntil(() => nameLines(session.dir).some((line) => line.source === "引き継ぎ"));
        yield* session.sink.nameSpeaker({ label: "相手 A", name: "鈴木" });
        yield* session.sink.nameSpeaker({ label: "相手 A", name: "田中" });
      }));

      const stored = JSON.parse(readFileSync(voicePath, "utf8"));
      expect(stored.speakers).toHaveLength(1);
      expect(stored.speakers[0]).toMatchObject({ id: "voice-tanaka", name: "田中", centroid: [1, 0] });
    }).pipe(Effect.provide(sinksLayer(updaterLayer)));
  });

  it.effect("新しく名前を付けた話者は、会話中に改善した最後の centroid を残す", () => {
    const { updaterLayer } = recordingAi();
    return Effect.gen(function* () {
      const root = yield* Effect.acquireRelease(
        Effect.promise(() => mkdtemp(join(tmpdir(), "speaker-voices-latest-"))),
        (dir) => Effect.promise(() => rm(dir, { recursive: true, force: true })),
      );
      const voicePath = join(root, "speakers.json");
      const voiceConfig = ConfigProvider.fromEnvRecord({ LIVE_MINDMAP_SPEAKER_VOICES: voicePath });

      yield* Effect.scoped(Effect.gen(function* () {
        const session = yield* openSession(updaterLayer).pipe(Effect.provideService(ConfigProvider.ConfigProvider, voiceConfig));
        yield* session.sink.speaker(centroidAt(5, [0.5, 0.5]));
        yield* session.say(1, 5, 10);
        yield* session.sink.nameSpeaker({ label: "相手 A", name: "田中" });
        yield* session.sink.speaker(centroidAt(5, [0.99, 0.01]));
      }));

      const stored = JSON.parse(readFileSync(voicePath, "utf8"));
      expect(stored.speakers).toHaveLength(1);
      expect(stored.speakers[0]).toMatchObject({ name: "田中", centroid: [0.99, 0.01] });
    }).pipe(Effect.provide(sinksLayer(updaterLayer)));
  });

  it.effect("引き継いだ名前の訂正後に声を消すと、会議の終了時にも復活させない", () => {
    const { updaterLayer } = recordingAi();
    return Effect.gen(function* () {
      const root = yield* Effect.acquireRelease(
        Effect.promise(() => mkdtemp(join(tmpdir(), "speaker-voices-forget-after-correction-"))),
        (dir) => Effect.promise(() => rm(dir, { recursive: true, force: true })),
      );
      const voicePath = join(root, "speakers.json");
      writeVoices(voicePath, [{ id: "voice-tanaka", name: "田中", centroid: [1, 0] }]);
      const voiceConfig = ConfigProvider.fromEnvRecord({ LIVE_MINDMAP_SPEAKER_VOICES: voicePath });

      yield* Effect.scoped(Effect.gen(function* () {
        const session = yield* openSession(updaterLayer).pipe(Effect.provideService(ConfigProvider.ConfigProvider, voiceConfig));
        yield* session.sink.speaker(centroidAt(5, [0.99, 0.01]));
        yield* session.say(1, 5, 10);
        yield* settleUntil(() => nameLines(session.dir).some((line) => line.source === "引き継ぎ"));
        yield* session.sink.nameSpeaker({ label: "相手 A", name: "鈴木" });
        writeVoices(voicePath, []);
      }));

      const stored = JSON.parse(readFileSync(voicePath, "utf8"));
      expect(stored.speakers).toEqual([]);
    }).pipe(Effect.provide(sinksLayer(updaterLayer)));
  });

  it.effect("別々に名前を付けた未登録の話者は、centroid が近づいても別々に残す", () => {
    const { updaterLayer } = recordingAi();
    return Effect.gen(function* () {
      const root = yield* Effect.acquireRelease(
        Effect.promise(() => mkdtemp(join(tmpdir(), "speaker-voices-two-speakers-"))),
        (dir) => Effect.promise(() => rm(dir, { recursive: true, force: true })),
      );
      const voicePath = join(root, "speakers.json");
      const voiceConfig = ConfigProvider.fromEnvRecord({ LIVE_MINDMAP_SPEAKER_VOICES: voicePath });

      yield* Effect.scoped(Effect.gen(function* () {
        const session = yield* openSession(updaterLayer).pipe(Effect.provideService(ConfigProvider.ConfigProvider, voiceConfig));
        yield* session.sink.speaker(centroidAt(5, [1, 0]));
        yield* session.say(1, 5, 10);
        yield* session.sink.nameSpeaker({ label: "相手 A", name: "田中" });
        yield* session.sink.speaker(centroidAt(6, [0, 1]));
        yield* session.say(2, 6, 20);
        yield* session.sink.nameSpeaker({ label: "相手 B", name: "鈴木" });
        yield* session.sink.speaker(centroidAt(6, [0.99, 0.01]));
      }));

      const stored = JSON.parse(readFileSync(voicePath, "utf8"));
      expect(stored.speakers).toHaveLength(2);
      expect(stored.speakers).toContainEqual(expect.objectContaining({ name: "田中", centroid: [1, 0] }));
      expect(stored.speakers).toContainEqual(expect.objectContaining({ name: "鈴木", centroid: [0.99, 0.01] }));
    }).pipe(Effect.provide(sinksLayer(updaterLayer)));
  });
  it.effect("同じ引き継ぎ元に当たった別話者を訂正しても、元の登録を残して別に保存する", () => {
    const { updaterLayer } = recordingAi();
    return Effect.gen(function* () {
      const root = yield* Effect.acquireRelease(
        Effect.promise(() => mkdtemp(join(tmpdir(), "speaker-voices-shared-match-"))),
        (dir) => Effect.promise(() => rm(dir, { recursive: true, force: true })),
      );
      const voicePath = join(root, "speakers.json");
      writeVoices(voicePath, [{ id: "voice-tanaka", name: "田中", centroid: [1, 0] }]);
      const voiceConfig = ConfigProvider.fromEnvRecord({ LIVE_MINDMAP_SPEAKER_VOICES: voicePath });

      yield* Effect.scoped(Effect.gen(function* () {
        const session = yield* openSession(updaterLayer).pipe(Effect.provideService(ConfigProvider.ConfigProvider, voiceConfig));
        yield* session.sink.speaker(centroidAt(5, [0.99, 0.01]));
        yield* session.say(1, 5, 10);
        yield* settleUntil(() => nameLines(session.dir).filter((line) => line.source === "引き継ぎ").length === 1);
        yield* session.sink.speaker(centroidAt(6, [0.995, 0.005]));
        yield* session.say(2, 6, 20);
        yield* settleUntil(() => nameLines(session.dir).filter((line) => line.source === "引き継ぎ").length === 2);
        yield* session.sink.nameSpeaker({ label: "相手 B", name: "鈴木" });
      }));

      const stored = JSON.parse(readFileSync(voicePath, "utf8"));
      expect(stored.speakers).toHaveLength(2);
      expect(stored.speakers).toContainEqual(expect.objectContaining({ id: "voice-tanaka", name: "田中", centroid: [1, 0] }));
      expect(stored.speakers).toContainEqual(expect.objectContaining({ name: "鈴木", centroid: [0.995, 0.005] }));
    }).pipe(Effect.provide(sinksLayer(updaterLayer)));
  });
  it.effect("同じ引き継ぎ元の訂正後に声を消すと、別名でも復活させない", () => {
    const { updaterLayer } = recordingAi();
    return Effect.gen(function* () {
      const root = yield* Effect.acquireRelease(
        Effect.promise(() => mkdtemp(join(tmpdir(), "speaker-voices-shared-forget-"))),
        (dir) => Effect.promise(() => rm(dir, { recursive: true, force: true })),
      );
      const voicePath = join(root, "speakers.json");
      writeVoices(voicePath, [{ id: "voice-tanaka", name: "田中", centroid: [1, 0] }]);
      const voiceConfig = ConfigProvider.fromEnvRecord({ LIVE_MINDMAP_SPEAKER_VOICES: voicePath });

      yield* Effect.scoped(Effect.gen(function* () {
        const session = yield* openSession(updaterLayer).pipe(Effect.provideService(ConfigProvider.ConfigProvider, voiceConfig));
        yield* session.sink.speaker(centroidAt(5, [0.99, 0.01]));
        yield* session.say(1, 5, 10);
        yield* settleUntil(() => nameLines(session.dir).filter((line) => line.source === "引き継ぎ").length === 1);
        yield* session.sink.speaker(centroidAt(6, [0.995, 0.005]));
        yield* session.say(2, 6, 20);
        yield* settleUntil(() => nameLines(session.dir).filter((line) => line.source === "引き継ぎ").length === 2);
        yield* session.sink.nameSpeaker({ label: "相手 B", name: "鈴木" });
        writeVoices(voicePath, []);
      }));

      const stored = JSON.parse(readFileSync(voicePath, "utf8"));
      expect(stored.speakers).toEqual([]);
    }).pipe(Effect.provide(sinksLayer(updaterLayer)));
  });
});

describe("話者の名前の推定（実物の SessionSinks + 偽の AI が names を返す）", () => {
  it.effect("推定名が変わると現在の表を送り、同じ名前では frame を重ねない", () => {
    const { updaterLayer } = namingAi([claim("相手 A", "田中", "r1")], [claim("相手 A", "田中", "r1")]);
    return Effect.gen(function* () {
      const { frames, say } = yield* openSession(updaterLayer);
      expect(frames).toEqual([{ type: "speaker-names", names: [] }]);
      yield* say(1, 5, 10);
      yield* say(2, 5, 20);
      yield* settle;
      expect(frames).toEqual([
        { type: "speaker-names", names: [] },
        { type: "speaker-names", names: [{ label: "相手 A", name: "田中" }] },
      ]);
    }).pipe(Effect.provide(sinksLayer(updaterLayer)));
  });
});

describe("話者の名前の推定（実物の SessionSinks + localUpdaterLayer + 偽の classify）", () => {
  const classifyingAi = (...script: InferredSpeakerName[][]) => {
    let n = 0;
    const classify: LocalModel["classify"] = () => Effect.sync(() => ({ 議題: { id: "新しい議題", 題: "" }, 文: [{ 種類: "なし" as const }], 済み: "なし", 名前: script[n++] ?? [] }));
    return localUpdaterLayer({ classify, katakana: () => Effect.succeed([]) });
  };

  it.effect("分類結果の名前が core の確認を通れば、出どころ（推定）で log.jsonl に残り、名前のフレームが出る", () => {
    const updaterLayer = classifyingAi([], [claim("相手 B", "田中", "r2")]);
    return Effect.gen(function* () {
      const { dir, frames, say } = yield* openSession(updaterLayer);
      yield* say(1, 5, 10);
      yield* say(2, 6, 20);
      yield* settleUntil(() => frames.length === 2);

      expect(nameLines(dir).map(({ at: _at, ...rest }) => rest)).toEqual([{ type: "speaker-name", label: "相手 B", name: "田中", source: "推定" }]);
      expect(frames.at(-1)).toEqual({ type: "speaker-names", names: [{ label: "相手 B", name: "田中" }] });
    }).pipe(Effect.provide(sinksLayer(updaterLayer)));
  });

  it.effect("根拠の発言が無い名前・話者がラベルと合わない名前は捨てられる（行もフレームも増えない）", () => {
    const updaterLayer = classifyingAi([], [claim("相手 B", "田中", "r99"), claim("相手 B", "鈴木", "r1")]);
    return Effect.gen(function* () {
      const { dir, frames, say } = yield* openSession(updaterLayer);
      yield* say(1, 5, 10);
      yield* say(2, 6, 20);
      yield* settle;

      expect(nameLines(dir)).toEqual([]);
      expect(frames).toEqual([{ type: "speaker-names", names: [] }]);
    }).pipe(Effect.provide(sinksLayer(updaterLayer)));
  });
});
