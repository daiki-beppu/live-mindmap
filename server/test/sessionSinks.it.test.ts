import { TestUpdaterLayer } from "./fixtures/sessionLayers.ts";
import { defaultClaude } from "../src/modelSelection.ts";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "@effect/vitest";
import { Cause, Console, Deferred, Effect, Exit, Fiber, Layer, Scope } from "effect";
import { TestClock } from "effect/testing";
import { DiffUpdatePaused, DiffUpdater, REVIEW_LOG_ELEMENT_ID, type CorrectionJudgeAsk, type DiffInput, type Snapshot, type CaptionsFrame, type MeetingSummary, type MeetingSummaryAsk, type SupplementInput } from "../src/core/index.ts";
import { SessionSinks } from "../src/sessionSinks.ts";
import type { SessionWriteFailed } from "../src/core/index.ts";
import type { ExportFilesFailed } from "../src/sessionFiles.ts";
import { vocabularyPoolPath } from "../src/vocabularyPool.ts";
import { SPEAKING_INTERVAL_MS } from "../src/speakingRelay.ts";
import { embeddedAudio, fakeAudioMix, FAKE_MIX_BYTES } from "./fixtures/audioMix.ts";
import { fakeReadings } from "./fixtures/readings.ts";
import { collectingConsole, failingBuild, failingCapture, fakeExportServices, type ExportServicesOptions } from "./fixtures/exportServices.ts";
import { trackedFileSystem } from "./fixtures/trackedFileSystem.ts";

function makeFakeUpdater({ summarize }: { summarize?: MeetingSummaryAsk } = {}) {
  const state = { opened: 0, closed: 0, calls: 0, callIds: [] as number[] };
  const updaterLayer = Layer.effect(
    DiffUpdater,
    Effect.gen(function* () {
      const id = yield* Effect.acquireRelease(
        Effect.sync(() => ++state.opened),
        () =>
          Effect.sync(() => {
            state.closed++;
          }),
      );
      return DiffUpdater.of({
        update: () =>
          Effect.sync(() => {
            state.calls++;
            state.callIds.push(id);
            return { ops: [] };
          }),
        ...(summarize === undefined ? {} : { summarize }),
      });
    }),
  );
  return { updaterLayer, state };
}

// ログ・export.json は実物の FileSystem で書くので、書き込みの完了は Effect のスケジューラの外にある。
// 時間を進める前後の待ち（settle・waitUntil）は、実行中のファイル操作が終わるまで実時間で待つ（trackedFileSystem）
const fileIo = trackedFileSystem();
const { settle } = fileIo;
const waitUntil = Effect.fnUntraced(function* (condition: string, predicate: () => boolean) {
  const deadline = Date.now() + 5_000;
  while (!predicate()) {
    if (Date.now() >= deadline) throw new Error(`待機期限を超えました: ${condition}`);
    yield* settle;
  }
});
const sinksLayer = ({ updaterLayer, ...services }: { updaterLayer: Layer.Layer<DiffUpdater> } & ExportServicesOptions) =>
  Layer.merge(SessionSinks.layer, Layer.succeed(TestUpdaterLayer, updaterLayer)).pipe(Layer.provide(fakeExportServices({ fileSystem: fileIo.layer, ...services })));

const SPEAKER_OFF = { type: "speaker-off", start: 0, reason: "モデルなし" } as const;

const summaryItem = (text: string) => ({ text, detail: null, at: null, assignee: null, due: null });
const sampleMeetingSummary: MeetingSummary = {
  headline: "要約の形を決めた",
  omitted: null,
  topics: [{
    title: "停止時の書き出し",
    digression: false,
    decisions: [summaryItem("要約を 1 枚出す")],
    todos: [{ ...summaryItem("共有に載せる"), assignee: "佐藤" }],
    unresolved: [],
    issues: [],
    notes: [],
  }],
};

const withTmpSessionsDir = Effect.fn("withTmpSessionsDir")(function* () {
  return yield* Effect.acquireRelease(
    Effect.promise(() => mkdtemp(join(tmpdir(), "live-mindmap-sinks-"))),
    (dir) => Effect.promise(() => rm(dir, { recursive: true, force: true })),
  );
});

describe("SessionSinks（実物 Layer）", () => {
  it.effect("一時停止中に終了し、書き出しが5分を越えても保存ログと取得済みマップを変えない", () => Effect.gen(function* () {
    let calls = 0;
    const published: Snapshot[] = [];
    const updaterLayer = Layer.succeed(DiffUpdater, DiffUpdater.of({ update: () => Effect.suspend(() => {
      calls++;
      return calls === 1 ? Effect.fail(new DiffUpdatePaused({ reason: "ChatGPT の利用上限", message: "合成の利用上限" })) : Effect.succeed({ ops: [] });
    }) }));
    const exportLayer = sinksLayer({ updaterLayer, capture: (snapshot) => Effect.gen(function* () {
      const { now, speakers: _speakers, ...map } = snapshot;
      expect(map).toEqual(published[0]);
      expect(now).toBe(3);
      yield* TestClock.adjust(600_000);
      expect(calls).toBe(1);
    }) });
    yield* Effect.gen(function* () {
      const sinks = yield* SessionSinks;
      const dir = yield* sinks.createDir(yield* withTmpSessionsDir());
      const sink = yield* sinks.open({ dir, title: "終了", model: defaultClaude, updaterLayer, send: (frame) => Effect.sync(() => { if (frame.type === "snapshot") published.push(frame.snapshot); }) });
      yield* sink.speaker(SPEAKER_OFF);
      for (const n of [1, 2]) yield* sink.final({ track: "相手", start: n, end: n + 1, text: `発言${n}` });
      const { writeOut } = yield* sink.end({ kind: "入れ切る" });
      yield* writeOut;
      expect(calls).toBe(1);
      const beforeLog = readFileSync(join(dir, "log.jsonl"), "utf8");
      const beforeExport = readFileSync(join(dir, "export.json"), "utf8");
      expect(beforeLog).toContain("diff-update-paused");
      yield* writeOut;
      expect(readFileSync(join(dir, "log.jsonl"), "utf8")).toBe(beforeLog);
      expect(readFileSync(join(dir, "export.json"), "utf8")).toBe(beforeExport);
      expect(published).toHaveLength(1);
    }).pipe(Effect.provide(exportLayer));
  }));

  it.effect("updater はセッションの Scope の資源で、Scope を閉じると閉じる（CT-SINK-SCOPE）", () => {
    const { updaterLayer, state } = makeFakeUpdater();
    return Effect.gen(function* () {
      const sessionsDir = yield* withTmpSessionsDir();
      const sinks = yield* SessionSinks;
      const dir = yield* sinks.createDir(sessionsDir);
      expect(state.opened).toBe(0);

      const scope = yield* Scope.make();
      yield* Scope.provide(
        sinks.open({ updaterLayer: (yield* TestUpdaterLayer), model: defaultClaude, dir, title: "週次", send: () => Effect.void }),
        scope,
      );
      expect(state).toMatchObject({ opened: 1, closed: 0 });

      yield* Scope.close(scope, Exit.void);
      expect(state).toMatchObject({ opened: 1, closed: 1 });
    }).pipe(Effect.provide(sinksLayer({ updaterLayer })));
  });

  it.effect("フォルダを作れないと createDir がパスと理由を持つ型付き失敗を返す", () => {
    const { updaterLayer, state } = makeFakeUpdater();
    return Effect.gen(function* () {
      const tmp = yield* withTmpSessionsDir();
      const blocker = join(tmp, "blocker");
      writeFileSync(blocker, "");
      const sinks = yield* SessionSinks;

      const result = yield* Effect.exit(sinks.createDir(join(blocker, "sessions")));

      expect(result._tag).toBe("Failure");
      if (Exit.isFailure(result)) {
        expect(Cause.hasFails(result.cause)).toBe(true);
        expect(Cause.hasDies(result.cause)).toBe(false);
        expect(Cause.squash(result.cause)).toMatchObject({ message: expect.stringContaining(join(blocker, "sessions")) });
        expect(Cause.squash(result.cause)).toMatchObject({ message: expect.stringMatching(/ENOTDIR|EEXIST|not a directory|already\s*exists/i) });
      }
      expect(state).toMatchObject({ opened: 0, closed: 0 });
    }).pipe(Effect.provide(sinksLayer({ updaterLayer })));
  });

  it.effect("sink.speaker の speaker・speaker-off は生の値のまま log.jsonl に受け取った順で書かれ、差分更新の入力に載らない", () => {
    const inputs: DiffInput[] = [];
    const updaterLayer = Layer.succeed(
      DiffUpdater,
      DiffUpdater.of({ update: (input) => Effect.sync(() => { inputs.push(input); return { ops: [] }; }) }),
    );
    return Effect.gen(function* () {
      const sessionsDir = yield* withTmpSessionsDir();
      const sinks = yield* SessionSinks;
      const dir = yield* sinks.createDir(sessionsDir);
      const sink = yield* sinks.open({ updaterLayer: (yield* TestUpdaterLayer), model: defaultClaude, dir, title: "週次", send: () => Effect.void });

      yield* sink.speaker({ type: "speaker", track: "相手", start: 1.5, end: 2.5, slot: 1, final: false });
      yield* sink.final({ track: "相手", start: 3, end: 4, text: "採用" });
      yield* sink.speaker({ type: "speaker", track: "相手", start: 0, end: 1.5, slot: 0, final: true });
      yield* sink.speaker({ type: "speaker-off", start: 9, reason: "読み込みに失敗" });
      yield* sink.speaker({ type: "speaker-mixed", track: "相手", slot: 1, start: 95.5 });
      yield* sink.speaker({ type: "speaker-centroid", track: "相手", slot: 1, centroid: [0.25, -0.5, 1] });
      yield* sink.speakersRenumbered;
      yield* sink.speaker({ type: "speaker-centroid", track: "相手", slot: 1, centroid: [3, 2, 1] });
      yield* waitUntil("話者イベント後の差分更新", () => inputs.length === 1 && logEvents(dir).some((e) => e.type === "diff"));

      const log = readFileSync(join(dir, "log.jsonl"), "utf8").split("\n").filter((l) => l !== "").map((l) => JSON.parse(l));
      const speakerLines = log.filter((e) => typeof e.type === "string" && e.type.startsWith("speaker"));
      expect(speakerLines.map(({ at, ...rest }) => ({ hasAt: typeof at === "string", rest }))).toEqual([
        { hasAt: true, rest: { type: "speaker", track: "相手", start: 1.5, end: 2.5, slot: 1, final: false } },
        { hasAt: true, rest: { type: "speaker", track: "相手", start: 0, end: 1.5, slot: 0, final: true } },
        { hasAt: true, rest: { type: "speaker-off", start: 9, reason: "読み込みに失敗" } },
        { hasAt: true, rest: { type: "speaker-mixed", track: "相手", slot: 1, start: 95.5 } },
        { hasAt: true, rest: { type: "speaker-centroid", track: "相手", slot: 1, centroid: [0.25, -0.5, 1] } },
        { hasAt: true, rest: { type: "speaker-centroid", track: "相手", slot: 1, centroid: [3, 2, 1] } },
      ]);
      expect(log.map((e) => e.type).filter((t) => t.includes("restart") || t.includes("renumber"))).toEqual([]);
      expect(log.map((e) => e.type).filter((t) => t === "start" || t === "speaker" || t === "speaker-off" || t === "remark")).toEqual(["start", "speaker", "speaker", "speaker-off", "remark"]);
      for (const input of inputs) expect(JSON.stringify(input)).not.toContain("speaker");
    }).pipe(Effect.provide(sinksLayer({ updaterLayer })));
  });

  it.effect("writeOut は書き出した 5 パスを返す（4 つ目が map.png、5 つ目が map.html）", () =>
    Effect.gen(function* () {
      const sessionsDir = yield* withTmpSessionsDir();
      const sinks = yield* SessionSinks;
      const dir = yield* sinks.createDir(sessionsDir);
      const sink = yield* sinks.open({ updaterLayer: (yield* TestUpdaterLayer), model: defaultClaude, dir, title: "週次", send: () => Effect.void });
      yield* sink.speaker(SPEAKER_OFF);
      yield* sink.final({ track: "相手", start: 0, end: 1, text: "採用" });

      yield* sink.screen({ start: 0, image: new Uint8Array([1]), ocrFailed: true });
      const { writeOut } = yield* sink.end({ kind: "入れ切る" });
      const { paths, ocrSummary } = yield* writeOut;

      expect(paths.map((p) => p.split("/").pop())).toEqual(["map.md", "map.json", "map.drawnix", "map.png", "map.html"]);
      expect(ocrSummary).toEqual({ images: 1, failed: 1 });
      for (const path of paths) expect(existsSync(path)).toBe(true);
    }).pipe(Effect.provide(sinksLayer({ updaterLayer: makeFakeUpdater().updaterLayer }))));

  it.effect("録音（相手.m4a・自分.m4a）があるセッションの writeOut は 6 パスを返し、map.html の後に map-audio.html が並ぶ。map-audio.html には mix の出力が入る", () => {
    const mix = fakeAudioMix();
    return Effect.gen(function* () {
      const sessionsDir = yield* withTmpSessionsDir();
      const sinks = yield* SessionSinks;
      const dir = yield* sinks.createDir(sessionsDir);
      const sink = yield* sinks.open({ updaterLayer: (yield* TestUpdaterLayer), model: defaultClaude, dir, title: "週次", send: () => Effect.void });
      yield* sink.speaker(SPEAKER_OFF);
      yield* sink.final({ track: "相手", start: 0, end: 1, text: "採用" });
      writeFileSync(join(dir, "相手.m4a"), "録音");
      writeFileSync(join(dir, "自分.m4a"), "録音");

      const { writeOut } = yield* sink.end({ kind: "入れ切る" });
      const { paths } = yield* writeOut;

      expect(paths.map((p) => p.split("/").pop())).toEqual(["map.md", "map.json", "map.drawnix", "map.png", "map.html", "map-audio.html"]);
      expect(mix.calls.map((c) => c.session)).toEqual([dir]);
      expect(embeddedAudio(readFileSync(join(dir, "map-audio.html"), "utf8"))).toEqual(FAKE_MIX_BYTES);
      expect(embeddedAudio(readFileSync(join(dir, "map.html"), "utf8"))).toBeNull();
    }).pipe(Effect.provide(sinksLayer({ updaterLayer: makeFakeUpdater().updaterLayer, mix })));
  });

  it.effect("録音が無いセッションの writeOut は 5 パスだけで、mix を呼ばず、標準エラーに map-audio の理由を出さない", () => {
    const mix = fakeAudioMix();
    return Effect.gen(function* () {
      const warnings = collectingConsole();
      const sessionsDir = yield* withTmpSessionsDir();
      const sinks = yield* SessionSinks;
      const dir = yield* sinks.createDir(sessionsDir);
      const sink = yield* sinks.open({ updaterLayer: (yield* TestUpdaterLayer), model: defaultClaude, dir, title: "週次", send: () => Effect.void });
      yield* sink.speaker(SPEAKER_OFF);
      yield* sink.final({ track: "相手", start: 0, end: 1, text: "採用" });

      const { writeOut } = yield* sink.end({ kind: "入れ切る" });
      const written = yield* writeOut.pipe(Effect.provideService(Console.Console, warnings.service));
      const { paths } = written;
      expect(written).toMatchObject({ warnings: [] });

      expect(paths).toHaveLength(5);
      expect(mix.calls).toEqual([]);
      expect(existsSync(join(dir, "map-audio.html"))).toBe(false);
      expect(warnings.errors.join("")).not.toContain("map-audio");
    }).pipe(Effect.provide(sinksLayer({ updaterLayer: makeFakeUpdater().updaterLayer, mix })));
  });

  it.effect("writeOut は要約の SVG と PNG を map.png の後に書き、stop の型と注文を summarize に渡す", () => {
    const asked: Array<{ style: string; note?: string }> = [];
    const summarize: MeetingSummaryAsk = (input) => Effect.sync(() => {
      asked.push({ style: input.style, ...(input.note === undefined ? {} : { note: input.note }) });
      return sampleMeetingSummary;
    });
    return Effect.gen(function* () {
      const warnings = collectingConsole();
      const sessionsDir = yield* withTmpSessionsDir();
      const sinks = yield* SessionSinks;
      const dir = yield* sinks.createDir(sessionsDir);
      const updaterLayer = makeFakeUpdater({ summarize }).updaterLayer;
      const sink = yield* sinks.open({ updaterLayer, model: defaultClaude, dir, title: "週次", send: () => Effect.void });
      yield* sink.speaker(SPEAKER_OFF);
      yield* sink.final({ track: "相手", start: 0, end: 1, text: "採用" });

      const { writeOut } = yield* sink.end({ kind: "入れ切る" }, { summaryNote: "やることを上に" });
      const { paths } = yield* writeOut.pipe(Effect.provideService(Console.Console, warnings.service));

      expect(paths.map((p) => p.split("/").pop())).toEqual(["map.md", "map.json", "map.drawnix", "map.png", "map-summary.svg", "map-summary.png", "map.html"]);
      expect(asked).toEqual([{ style: "detail", note: "やることを上に" }]);
      expect(readFileSync(join(dir, "map-summary.svg"), "utf8")).toContain("要約の形を決めた");
      expect(existsSync(join(dir, "map-summary.png"))).toBe(true);
    }).pipe(Effect.provide(sinksLayer({
      updaterLayer: makeFakeUpdater().updaterLayer,
      captureSvg: (_svg, path) => Effect.sync(() => writeFileSync(path, "png")),
    })));
  });

  it.effect("要約の生成に失敗しても writeOut は既存の 5 パスを返し、理由を警告に残す", () => Effect.gen(function* () {
    const warnings = collectingConsole();
    const sessionsDir = yield* withTmpSessionsDir();
    const sinks = yield* SessionSinks;
    const dir = yield* sinks.createDir(sessionsDir);
    const summarize: MeetingSummaryAsk = () => Effect.fail({ _tag: "SummaryFailed", message: "要約に失敗" });
    const updaterLayer = makeFakeUpdater({ summarize }).updaterLayer;
    const sink = yield* sinks.open({ updaterLayer, model: defaultClaude, dir, title: "週次", send: () => Effect.void });
    yield* sink.speaker(SPEAKER_OFF);
    yield* sink.final({ track: "相手", start: 0, end: 1, text: "採用" });

    const { writeOut } = yield* sink.end({ kind: "入れ切る" }, { summary: "detail" });
    const written = yield* writeOut.pipe(Effect.provideService(Console.Console, warnings.service));

    expect(written.paths.map((p) => p.split("/").pop())).toEqual(["map.md", "map.json", "map.drawnix", "map.png", "map.html"]);
    expect(written.warnings).toEqual(["map-summary.svg を書き出せませんでした: 要約に失敗"]);
    expect(existsSync(join(dir, "map-summary.svg"))).toBe(false);
    expect(existsSync(join(dir, "map-summary.png"))).toBe(false);
  }).pipe(Effect.provide(sinksLayer({ updaterLayer: makeFakeUpdater().updaterLayer }))));

  it.effect("summary off の writeOut は summarize を呼ばず既存の 5 パスだけを返す", () => Effect.gen(function* () {
    let calls = 0;
    const summarize: MeetingSummaryAsk = () => Effect.sync(() => {
      calls++;
      return sampleMeetingSummary;
    });
    const warnings = collectingConsole();
    const sessionsDir = yield* withTmpSessionsDir();
    const sinks = yield* SessionSinks;
    const dir = yield* sinks.createDir(sessionsDir);
    const updaterLayer = makeFakeUpdater({ summarize }).updaterLayer;
    const sink = yield* sinks.open({ updaterLayer, model: defaultClaude, dir, title: "週次", send: () => Effect.void });
    yield* sink.speaker(SPEAKER_OFF);
    yield* sink.final({ track: "相手", start: 0, end: 1, text: "採用" });

    const { writeOut } = yield* sink.end({ kind: "入れ切る" }, { summary: "off" });
    const { paths } = yield* writeOut.pipe(Effect.provideService(Console.Console, warnings.service));

    expect(calls).toBe(0);
    expect(paths.map((p) => p.split("/").pop())).toEqual(["map.md", "map.json", "map.drawnix", "map.png", "map.html"]);
  }).pipe(Effect.provide(sinksLayer({ updaterLayer: makeFakeUpdater().updaterLayer }))));

  it.effect("mix が失敗しても writeOut は map.html までの 5 パスを返し、標準エラーに「map-audio.html を書き出せませんでした: <理由>」を残す", () => {
    const mix = fakeAudioMix();
    return Effect.gen(function* () {
      const warnings = collectingConsole();
      const sessionsDir = yield* withTmpSessionsDir();
      const sinks = yield* SessionSinks;
      const dir = yield* sinks.createDir(sessionsDir);
      const sink = yield* sinks.open({ updaterLayer: (yield* TestUpdaterLayer), model: defaultClaude, dir, title: "週次", send: () => Effect.void });
      yield* sink.speaker(SPEAKER_OFF);
      yield* sink.final({ track: "相手", start: 0, end: 1, text: "採用" });
      writeFileSync(join(dir, "相手.m4a"), "録音");
      mix.failure.reason = "録音を混ぜられない";

      const { writeOut } = yield* sink.end({ kind: "入れ切る" });
      const written = yield* writeOut.pipe(Effect.provideService(Console.Console, warnings.service));
      const { paths } = written;
      expect(written).toMatchObject({ warnings: ["map-audio.html を書き出せませんでした: 録音を混ぜられない"] });

      expect(paths.map((p) => p.split("/").pop())).toEqual(["map.md", "map.json", "map.drawnix", "map.png", "map.html"]);
      expect(existsSync(join(dir, "map-audio.html"))).toBe(false);
      expect(warnings.errors.some((s) => s.includes("map-audio.html を書き出せませんでした: 録音を混ぜられない"))).toBe(true);
    }).pipe(Effect.provide(sinksLayer({ updaterLayer: makeFakeUpdater().updaterLayer, mix })));
  });

  it.effect("撮影が失敗しても writeOut は map.html を含む 4 パスを返し、標準エラーに理由を残す", () =>
    Effect.gen(function* () {
      const warnings = collectingConsole();
      const sessionsDir = yield* withTmpSessionsDir();
      const sinks = yield* SessionSinks;
      const dir = yield* sinks.createDir(sessionsDir);
      const sink = yield* sinks.open({ updaterLayer: (yield* TestUpdaterLayer), model: defaultClaude, dir, title: "週次", send: () => Effect.void });
      yield* sink.speaker(SPEAKER_OFF);
      yield* sink.final({ track: "相手", start: 0, end: 1, text: "採用" });

      const { writeOut } = yield* sink.end({ kind: "入れ切る" });
      const written = yield* writeOut.pipe(Effect.provideService(Console.Console, warnings.service));
      const { paths } = written;
      expect(written).toMatchObject({ warnings: ["map.png を書き出せませんでした: 撮影に失敗"] });

      expect(paths.map((p) => p.split("/").pop())).toEqual(["map.md", "map.json", "map.drawnix", "map.html"]);
      expect(existsSync(join(dir, "map.png"))).toBe(false);
      expect(warnings.errors.some((s) => s.includes("map.png を書き出せませんでした: 撮影に失敗"))).toBe(true);
    }).pipe(Effect.provide(sinksLayer({ updaterLayer: makeFakeUpdater().updaterLayer, capture: failingCapture() }))));

  it.effect("map.html の書き出しが失敗しても writeOut はほかの 4 パスを返し、標準エラーに理由を残す", () =>
    Effect.gen(function* () {
      const warnings = collectingConsole();
      const sessionsDir = yield* withTmpSessionsDir();
      const sinks = yield* SessionSinks;
      const dir = yield* sinks.createDir(sessionsDir);
      const sink = yield* sinks.open({ updaterLayer: (yield* TestUpdaterLayer), model: defaultClaude, dir, title: "週次", send: () => Effect.void });
      yield* sink.speaker(SPEAKER_OFF);
      yield* sink.final({ track: "相手", start: 0, end: 1, text: "採用" });

      const { writeOut } = yield* sink.end({ kind: "入れ切る" });
      const written = yield* writeOut.pipe(Effect.provideService(Console.Console, warnings.service));
      const { paths } = written;
      expect(written).toMatchObject({ warnings: ["map.html を書き出せませんでした: ビルドに失敗"] });

      expect(paths.map((p) => p.split("/").pop())).toEqual(["map.md", "map.json", "map.drawnix", "map.png"]);
      expect(existsSync(join(dir, "map.html"))).toBe(false);
      expect(warnings.errors.some((s) => s.includes("map.html を書き出せませんでした: ビルドに失敗"))).toBe(true);
    }).pipe(Effect.provide(sinksLayer({ updaterLayer: makeFakeUpdater().updaterLayer, build: failingBuild() }))));

  const openWithRemark = Effect.gen(function* () {
    const sessionsDir = yield* withTmpSessionsDir();
    const sinks = yield* SessionSinks;
    const dir = yield* sinks.createDir(sessionsDir);
    const sink = yield* sinks.open({ updaterLayer: (yield* TestUpdaterLayer), model: defaultClaude, dir, title: "週次", send: () => Effect.void });
    yield* sink.speaker(SPEAKER_OFF);
    yield* sink.final({ track: "相手", start: 0, end: 1, text: "採用" });
    return { dir, sink };
  });

  it.effect("撮影の後始末の defect は警告に変えず伝える", () =>
    Effect.gen(function* () {
      const warnings = collectingConsole();
      const { sink } = yield* openWithRemark;
      const { writeOut } = yield* sink.end({ kind: "入れ切る" });
      const exit = yield* writeOut.pipe(Effect.provideService(Console.Console, warnings.service), Effect.exit);
      expect(Exit.isFailure(exit) && Cause.hasDies(exit.cause)).toBe(true);
      if (Exit.isFailure(exit)) expect(Cause.squash(exit.cause)).toMatchObject({ message: "後始末に失敗" });
      expect(warnings.errors).toEqual([]);
    }).pipe(Effect.provide(sinksLayer({
      updaterLayer: makeFakeUpdater().updaterLayer,
      capture: () => Effect.scoped(Effect.acquireRelease(Effect.void, () => Effect.die(new Error("後始末に失敗")))),
    }))));

  it.effect("map.html のビルドの defect は警告に変えず伝える", () =>
    Effect.gen(function* () {
      const warnings = collectingConsole();
      const { dir, sink } = yield* openWithRemark;
      const { writeOut } = yield* sink.end({ kind: "入れ切る" });
      const exit = yield* writeOut.pipe(Effect.provideService(Console.Console, warnings.service), Effect.exit);
      expect(Exit.isFailure(exit) && Cause.hasDies(exit.cause)).toBe(true);
      if (Exit.isFailure(exit)) expect(Cause.squash(exit.cause)).toMatchObject({ message: "ビルドが落ちた" });
      expect(existsSync(join(dir, "map.html"))).toBe(false);
      expect(warnings.errors).toEqual([]);
    }).pipe(Effect.provide(sinksLayer({ updaterLayer: makeFakeUpdater().updaterLayer, build: Effect.die(new Error("ビルドが落ちた")) }))));

  it.effect("撮影の通常失敗と後始末の defect が混在しても defect を失わない", () =>
    Effect.gen(function* () {
      const warnings = collectingConsole();
      const { sink } = yield* openWithRemark;
      const { writeOut } = yield* sink.end({ kind: "入れ切る" });
      const exit = yield* writeOut.pipe(Effect.provideService(Console.Console, warnings.service), Effect.exit);
      expect(Exit.isFailure(exit) && Cause.hasDies(exit.cause)).toBe(true);
      expect(warnings.errors).toEqual([]);
    }).pipe(Effect.provide(sinksLayer({
      updaterLayer: makeFakeUpdater().updaterLayer,
      capture: () => failingCapture()().pipe(Effect.ensuring(Effect.die(new Error("後始末に失敗")))),
    }))));

  it.effect("撮影が中断されたときは、警告にせず中断のまま伝える", () =>
    Effect.gen(function* () {
      const warnings = collectingConsole();
      const { sink } = yield* openWithRemark;

      const { writeOut } = yield* sink.end({ kind: "入れ切る" });
      const exit = yield* writeOut.pipe(Effect.provideService(Console.Console, warnings.service), Effect.exit);

      expect(Exit.isFailure(exit) && Cause.hasInterrupts(exit.cause)).toBe(true);
      expect(warnings.errors).toEqual([]);
    }).pipe(Effect.provide(sinksLayer({ updaterLayer: makeFakeUpdater().updaterLayer, capture: () => Effect.interrupt }))));

  it.effect("サーバーの警告は、撮影の失敗の理由の改行を残す", () =>
    Effect.gen(function* () {
      const warnings = collectingConsole();
      const { sink } = yield* openWithRemark;

      yield* (yield* sink.end({ kind: "入れ切る" })).writeOut.pipe(Effect.provideService(Console.Console, warnings.service));

      expect(warnings.errors).toHaveLength(1);
      expect(warnings.errors[0]).toContain("map.png を書き出せませんでした: 撮影に失敗\n詳細");
      expect(warnings.errors[0]).not.toContain("pnpm cli install");
    }).pipe(Effect.provide(sinksLayer({ updaterLayer: makeFakeUpdater().updaterLayer, capture: failingCapture("撮影に失敗\n詳細") }))));

  it.effect("サーバーの警告は、map.html の失敗の理由の改行を残す", () =>
    Effect.gen(function* () {
      const warnings = collectingConsole();
      const { sink } = yield* openWithRemark;

      yield* (yield* sink.end({ kind: "入れ切る" })).writeOut.pipe(Effect.provideService(Console.Console, warnings.service));

      expect(warnings.errors).toContain("map.html を書き出せませんでした: ビルドに失敗\n詳細");
    }).pipe(Effect.provide(sinksLayer({ updaterLayer: makeFakeUpdater().updaterLayer, build: failingBuild("ビルドに失敗\n詳細") }))));

  it.effect("endの後もwriteOutを実行するまで書き出さず、実行ごとに撮影する", () => {
    let captured = 0;
    return Effect.gen(function* () {
      const sessionsDir = yield* withTmpSessionsDir();
      const sinks = yield* SessionSinks;
      const dir = yield* sinks.createDir(sessionsDir);
      const sink = yield* sinks.open({ updaterLayer: (yield* TestUpdaterLayer), model: defaultClaude, dir, title: "週次", send: () => Effect.void });
      const { writeOut } = yield* sink.end({ kind: "入れ切る" });
      expect(captured).toBe(0);
      expect(existsSync(join(dir, "map.md"))).toBe(false);
      yield* writeOut;
      yield* writeOut;
      expect(captured).toBe(2);
      expect(existsSync(join(dir, "map.md"))).toBe(true);
    }).pipe(Effect.provide(sinksLayer({
      updaterLayer: makeFakeUpdater().updaterLayer,
      capture: (_snapshot, path) => Effect.sync(() => { captured++; writeFileSync(path, ""); }),
    })));
  });

  it.effect("テキストを書けないときは、警告で成功させずパスと理由を持つ型付き失敗を返す", () =>
    Effect.gen(function* () {
      const warnings = collectingConsole();
      const sessionsDir = yield* withTmpSessionsDir();
      const sinks = yield* SessionSinks;
      const dir = yield* sinks.createDir(sessionsDir);
      const sink = yield* sinks.open({ updaterLayer: (yield* TestUpdaterLayer), model: defaultClaude, dir, title: "週次", send: () => Effect.void });
      const { writeOut } = yield* sink.end({ kind: "入れ切る" });
      const blockedPath = join(dir, "map.md");
      mkdirSync(blockedPath);
      const exit = yield* writeOut.pipe(Effect.provideService(Console.Console, warnings.service), Effect.exit);

      expect(Exit.isFailure(exit)).toBe(true);
      if (Exit.isFailure(exit)) {
        expect(Cause.hasFails(exit.cause)).toBe(true);
        expect(Cause.hasDies(exit.cause)).toBe(false);
        expect(Cause.squash(exit.cause)).toMatchObject({ message: expect.stringContaining(blockedPath) });
        expect(Cause.squash(exit.cause)).toMatchObject({ message: expect.stringMatching(/EISDIR|is a directory/i) });
      }
      expect(warnings.errors).toEqual([]);
    }).pipe(Effect.provide(sinksLayer({ updaterLayer: makeFakeUpdater().updaterLayer }))));

  it.effect("writeOut で書く map.html には、そのセッションの log.jsonl の出来事がそのまま埋め込まれる", () =>
    Effect.gen(function* () {
      const sessionsDir = yield* withTmpSessionsDir();
      const sinks = yield* SessionSinks;
      const dir = yield* sinks.createDir(sessionsDir);
      const sink = yield* sinks.open({ updaterLayer: (yield* TestUpdaterLayer), model: defaultClaude, dir, title: "週次", send: () => Effect.void });
      yield* sink.speaker(SPEAKER_OFF);
      yield* sink.final({ track: "相手", start: 0, end: 1, text: "採用" });

      yield* (yield* sink.end({ kind: "入れ切る" })).writeOut;

      const log = readFileSync(join(dir, "log.jsonl"), "utf8").split("\n").filter((l) => l.trim() !== "").map((l) => JSON.parse(l));
      const html = readFileSync(join(dir, "map.html"), "utf8");
      const match = new RegExp(`<script type="application/json" id="${REVIEW_LOG_ELEMENT_ID}">([\\s\\S]*?)</script>`).exec(html);
      expect(match).not.toBeNull();
      expect(JSON.parse(match![1]!)).toEqual(log);
      expect(log.length).toBeGreaterThan(0);
    }).pipe(Effect.provide(sinksLayer({ updaterLayer: makeFakeUpdater().updaterLayer }))));

  it.live("同じ SessionSinks で 2 つのセッションを続けて開閉すると、updater は別の実体で、開いた回数・閉じた回数がどちらも 2 になる（CT-PER-SESSION-UPDATER）", () => {
    const { updaterLayer, state } = makeFakeUpdater();
    return Effect.gen(function* () {
      const sessionsDir = yield* withTmpSessionsDir();
      const sinks = yield* SessionSinks;
      const noop = { send: () => Effect.void };

      const firstScope = yield* Scope.make();
      const first = yield* Scope.provide(sinks.open({ updaterLayer: (yield* TestUpdaterLayer), model: defaultClaude, dir: yield* sinks.createDir(sessionsDir), title: "一つ目", ...noop }), firstScope);
      yield* first.speaker(SPEAKER_OFF);
      expect(state).toMatchObject({ opened: 1, closed: 0 });
      yield* first.final({ track: "相手", start: 0, end: 1, text: "ひとつめの発言" });
      yield* (yield* first.end({ kind: "入れ切る" })).writeOut;
      yield* Scope.close(firstScope, Exit.void);
      expect(state).toMatchObject({ opened: 1, closed: 1 });

      const secondScope = yield* Scope.make();
      const second = yield* Scope.provide(sinks.open({ updaterLayer: (yield* TestUpdaterLayer), model: defaultClaude, dir: yield* sinks.createDir(sessionsDir), title: "二つ目", ...noop }), secondScope);
      yield* second.speaker(SPEAKER_OFF);
      expect(state).toMatchObject({ opened: 2, closed: 1 });
      yield* second.final({ track: "相手", start: 0, end: 1, text: "ふたつめの発言" });
      yield* (yield* second.end({ kind: "入れ切る" })).writeOut;
      yield* Scope.close(secondScope, Exit.void);

      expect(state).toMatchObject({ opened: 2, closed: 2 });
      expect(state.callIds).toEqual([1, 2]);
    }).pipe(Effect.provide(sinksLayer({ updaterLayer })));
  });

});

const lastTexts = (speaks: readonly CaptionsFrame[], track: "相手" | "自分") => speaks.at(-1)?.bubbles.filter((b) => b.track === track).map((b) => b.text);

const openRecordingSink = Effect.fn("openRecordingSink")(function* ({ speakerOff = true, vocab = [] }: { speakerOff?: boolean; vocab?: ReadonlyArray<string> } = {}) {
  const sessionsDir = yield* withTmpSessionsDir();
  const sinks = yield* SessionSinks;
  const dir = yield* sinks.createDir(sessionsDir);
  const speaks: CaptionsFrame[] = [];
  const published: Snapshot[] = [];
  const sink = yield* sinks.open({ updaterLayer: (yield* TestUpdaterLayer), model: defaultClaude,
    dir,
    title: "週次",
    vocab,
    send: (frame) => Effect.sync(() => {
      if (frame.type === "snapshot") published.push(frame.snapshot);
      else if (frame.type === "captions") speaks.push(frame);
    }),
  });
  if (speakerOff) yield* sink.speaker(SPEAKER_OFF);
  return { sink, dir, speaks, published };
});

const makeRecordingUpdater = (table: Record<string, string> = {}, extra: Partial<DiffUpdater["Service"]> = {}) => {
  const calls: DiffInput[] = [];
  const updateGate: { gate: Deferred.Deferred<void> | null } = { gate: null };
  const updaterLayer = Layer.succeed(
    DiffUpdater,
    DiffUpdater.of({
      update: (input) =>
        Effect.gen(function* () {
          calls.push(input);
          if (updateGate.gate !== null) yield* Deferred.await(updateGate.gate);
          return { ops: [] };
        }),
      katakana: (words) => Effect.succeed(words.flatMap((surface) => (table[surface] === undefined ? [] : [{ surface, katakana: table[surface]! }]))),
      ...extra,
    }),
  );
  return { calls, updateGate, updaterLayer };
};

const logEvents = (dir: string) =>
  readFileSync(join(dir, "log.jsonl"), "utf8").split("\n").filter((l) => l !== "").map((l) => JSON.parse(l));

const finalRemark = (track: "相手" | "自分", start: number, end: number, text: string) => ({ track, start, end, text });

describe("SessionSinks（実物 Layer）: 発言の確定・途中結果・書き出し", () => {

  it.effect("中断は保留発言を一度だけ投入してから字幕を消し、同じ sink で受信を続けて停止できる", () => {
    const { calls, updateGate, updaterLayer } = makeRecordingUpdater();
    return Effect.gen(function* () {
      const reply = yield* Deferred.make<void>();
      updateGate.gate = reply;
      const sinks = yield* SessionSinks;
      const dir = yield* sinks.createDir(yield* withTmpSessionsDir());
      const speaks: CaptionsFrame[] = [];
      const remarksAtClear: string[][] = [];
      const remarks = () => logEvents(dir).filter((event) => event.type === "remark").map((event) => event.remark);
      const sink = yield* sinks.open({
        updaterLayer, model: defaultClaude, dir, title: "途切れる会議",
        send: (frame) => Effect.sync(() => {
          if (frame.type !== "captions") return;
          speaks.push(frame);
          if (frame.bubbles.length === 0) remarksAtClear.push(remarks().map((remark) => remark.text));
        }),
      });
      yield* sink.speaker(SPEAKER_OFF);
      yield* sink.partial({ track: "相手", start: 1, end: 2, text: "途切れる前", duplicate: false });
      expect(lastTexts(speaks, "相手")).toEqual(["途切れる前"]);
      expect(remarks()).toEqual([]);
      const clearsBefore = remarksAtClear.length;

      yield* sink.interrupted;

      const cleared = remarksAtClear.slice(clearsBefore);
      expect(cleared.length).toBeGreaterThan(0);
      for (const texts of cleared) expect(texts).toEqual(["途切れる前"]);
      expect(speaks.at(-1)?.bubbles).toEqual([]);
      expect(remarks()).toMatchObject([{ id: "r1", text: "途切れる前" }]);

      yield* sink.partial({ track: "相手", start: 3, end: 4, text: "再開した後", duplicate: false });
      yield* TestClock.adjust(SPEAKING_INTERVAL_MS);
      yield* waitUntil("lastTexts(speaks, \"相手\")?.includes(\"再開した後\") === true", () => lastTexts(speaks, "相手")?.includes("再開した後") === true);
      expect(lastTexts(speaks, "相手")).toContain("再開した後");
      yield* sink.final(finalRemark("相手", 3, 4, "再開した後"));
      const { writeOut } = yield* sink.end({ kind: "入れ切る" });
      yield* Deferred.succeed(reply, undefined);
      yield* writeOut;
      yield* sink.stopRelays;

      expect(remarks().map(({ id, text }) => ({ id, text }))).toEqual([
        { id: "r1", text: "途切れる前" },
        { id: "r2", text: "再開した後" },
      ]);
      expect(calls.flatMap((input) => input.fresh).map(({ id, text }) => ({ id, text }))).toEqual([
        { id: "r1", text: "途切れる前" },
        { id: "r2", text: "再開した後" },
      ]);
    }).pipe(Effect.provide(sinksLayer({ updaterLayer })));
  });

  it.effect("発言が 1 件も来ないセッションでも、writeOut はそのセッションのマップ（空の会議ノード）を書き出す", () =>
    Effect.gen(function* () {
      const { sink, dir } = yield* openRecordingSink();

      const { writeOut } = yield* sink.end({ kind: "入れ切る" });
      const { paths } = yield* writeOut;

      expect(paths).toHaveLength(5);
      expect(JSON.parse(readFileSync(join(dir, "map.json"), "utf8")).root).toMatchObject({ kind: "会議", text: "週次", children: [] });
    }).pipe(Effect.provide(sinksLayer({ updaterLayer: makeRecordingUpdater().updaterLayer }))));

  it.effect("writeOut は最後の差分更新（r3 を含む）が終わるまで待ち、その後に Scope を閉じて updater を閉じる。閉じた後には呼ばれない（base:581）", () => {
    const state = { calls: [] as string[][], closed: 0, callsAfterClose: 0 };
    const updaterLayer = Layer.effect(
      DiffUpdater,
      Effect.gen(function* () {
        yield* Effect.addFinalizer(() =>
          Effect.sync(() => {
            state.closed++;
          }),
        );
        return DiffUpdater.of({
          update: (input) =>
            Effect.gen(function* () {
              yield* Effect.sleep(30);
              if (state.closed > 0) state.callsAfterClose++;
              state.calls.push(input.fresh.map((u) => u.id));
              return { ops: [] };
            }),
        });
      }),
    );
    return Effect.gen(function* () {
      const sessionsDir = yield* withTmpSessionsDir();
      const sinks = yield* SessionSinks;
      const dir = yield* sinks.createDir(sessionsDir);
      const scope = yield* Scope.make();
      const sink = yield* Scope.provide(sinks.open({ updaterLayer: (yield* TestUpdaterLayer), model: defaultClaude, dir, title: "週次", send: () => Effect.void }), scope);
      yield* sink.speaker(SPEAKER_OFF);
      yield* sink.final(finalRemark("相手", 1, 2, "ひとつめ"));
      yield* sink.final(finalRemark("自分", 3, 4, "ふたつめ"));
      yield* sink.final(finalRemark("相手", 5, 6, "みっつめ"));

      const { writeOut } = yield* sink.end({ kind: "入れ切る" });
      const flushing = yield* Effect.forkChild(writeOut);
      for (let i = 0; i < 3; i++) {
        yield* TestClock.adjust(30);
        yield* settle;
      }
      yield* Fiber.join(flushing);
      expect(state.calls).toEqual([["r1"], ["r2", "r3"]]);
      expect(state.closed).toBe(0);
      yield* Scope.close(scope, Exit.void);
      yield* TestClock.adjust(100);
      yield* settle;

      expect(state).toMatchObject({ closed: 1, callsAfterClose: 0 });
    }).pipe(Effect.provide(sinksLayer({ updaterLayer })));
  });

  it.effect("差分更新で反映された発言は、相手の最後の captions から消える（onDiff が relay.flushAll につながる）。反映前は本文が出ている", () => {
    const { calls, updateGate, updaterLayer } = makeRecordingUpdater();
    return Effect.gen(function* () {
      const { sink, speaks } = yield* openRecordingSink();
      const reply = yield* Deferred.make<void>();
      updateGate.gate = reply;

      yield* sink.partial({ track: "自分", start: 5, end: 6, text: "じぶんのとちゅう", duplicate: false });
      yield* sink.final(finalRemark("相手", 1, 5, "採用の面接について"));
      yield* TestClock.adjust(SPEAKING_INTERVAL_MS);
      yield* waitUntil("lastTexts(speaks, \"相手\")?.[0] === \"採用の面接について\"", () => lastTexts(speaks, "相手")?.[0] === "採用の面接について");
      expect(lastTexts(speaks, "相手")).toEqual(["採用の面接について"]);
      expect(calls.map((c) => c.fresh.map((u) => u.id))).toEqual([["r1"]]);

      yield* Deferred.succeed(reply, undefined);
      yield* waitUntil("lastTexts(speaks, \"相手\")?.length === 0", () => lastTexts(speaks, "相手")?.length === 0);
      expect(calls.map((c) => c.fresh.map((u) => u.id))).toEqual([["r1"]]);
      expect(lastTexts(speaks, "相手")).toEqual([]);
      expect(lastTexts(speaks, "自分")).toEqual(["じぶんのとちゅう"]);
    }).pipe(Effect.provide(sinksLayer({ updaterLayer })));
  });

  it.live("同じ sessionsDir の 2 つ目のセッションは、発言が 1 件も無くても、作成直後の export.json がそのセッションのマップ（前のセッションではない。base:510）", () =>
    Effect.gen(function* () {
      const sessionsDir = yield* withTmpSessionsDir();
      const sinks = yield* SessionSinks;
      const noop = { send: () => Effect.void };
      const firstDir = yield* sinks.createDir(sessionsDir);
      const first = yield* sinks.open({ updaterLayer: (yield* TestUpdaterLayer), model: defaultClaude, dir: firstDir, title: "前", ...noop });
      yield* first.speaker(SPEAKER_OFF);
      yield* first.final(finalRemark("相手", 1, 2, "前の発言"));
      yield* (yield* first.end({ kind: "入れ切る" })).writeOut;
      const secondDir = yield* sinks.createDir(sessionsDir);
      yield* sinks.open({ updaterLayer: (yield* TestUpdaterLayer), model: defaultClaude, dir: secondDir, title: "今", ...noop });

      expect(secondDir).not.toBe(firstDir);
      const exported = JSON.parse(readFileSync(join(secondDir, "export.json"), "utf8"));
      expect(JSON.stringify(exported)).toContain("今");
      expect(JSON.stringify(exported)).not.toContain("前の発言");
    }).pipe(Effect.provide(sinksLayer({ updaterLayer: makeRecordingUpdater().updaterLayer }))));
});

describe("SessionSinks（実物 Layer）: 利用者が足した語で発言を直す（Issue #640）", () => {
  type Token = readonly [surface: string, romaji: string];
  const utterance = (...tokens: Token[]) => {
    let location = 0;
    const words = tokens.map(([surface, romaji]) => {
      const word = { surface, romaji, location, length: surface.length };
      location += surface.length;
      return word;
    });
    return { text: tokens.map(([surface]) => surface).join(""), words };
  };
  const garbled = utterance(["江南", "kounan"], ["店", "ten"], ["に", "ni"], ["行き", "iki"], ["ます", "masu"]);
  const KATAKANA = { Zendesk: "ゼンデスク" };
  const READINGS = { 港南店: "kounanten", ゼンデスク: "zendesuku" };
  const vocabLines = (dir: string) => logEvents(dir).filter((e) => e.type === "vocab");
  const remarkLines = (dir: string) => logEvents(dir).filter((e) => e.type === "remark");

  it.effect("置き換え候補だけ文脈判定へ渡し、確信した no なら「じゃん」を JAN にしない（Issue #2314）", () => {
    const jan = utterance(["だった", "datta"], ["じゃん", "jan"]);
    const judged: Parameters<CorrectionJudgeAsk>[0][] = [];
    const judgeCorrection: CorrectionJudgeAsk = (input) => Effect.sync(() => {
      judged.push(input);
      return { ok: true, judgments: [{ keep: false, confidence: 0.95 }] };
    });
    const readings = fakeReadings({ ...READINGS, JAN: "jan" });
    const { updaterLayer } = makeRecordingUpdater(KATAKANA, { judgeCorrection });
    return Effect.gen(function* () {
      const { sink, dir, speaks } = yield* openRecordingSink({ vocab: ["JAN"] });
      yield* waitUntil("vocabLines(dir).length === 1", () => vocabLines(dir).length === 1);
      yield* settle;
      yield* sink.final({ track: "相手", start: 2, end: 4, text: jan.text, words: jan.words });
      yield* waitUntil("補正判定した発言のログ", () => remarkLines(dir).length === 1);

      expect(remarkLines(dir)[0].remark.text).toBe("だったじゃん");
      expect(remarkLines(dir)[0].raw).toBe("だったじゃん");
      expect(judged).toHaveLength(1);
      expect(judged[0]!.replacements).toEqual([{ location: 3, length: 3, span: "じゃん", surface: "JAN", score: 1, source: "user" }]);
      expect(logEvents(dir).filter((e) => e.type === "model-call" && e.call === "vocabulary-judge")).toHaveLength(1);
      expect(speaks.flatMap((frame) => frame.bubbles).some((bubble) => bubble.text.includes("JAN"))).toBe(false);
    }).pipe(Effect.provide(sinksLayer({ updaterLayer, readings })));
  });

  it.effect("語の読みができる前に締めた発言は直し直さない。読みができた後の発言は直り、先の発言の行は変わらない", () => {
    const readings = fakeReadings(READINGS);
    const { updaterLayer } = makeRecordingUpdater(KATAKANA);
    return Effect.gen(function* () {
      readings.gate.current = yield* Deferred.make<void>();
      const { sink, dir } = yield* openRecordingSink({ vocab: ["港南店", "Zendesk"] });
      yield* settle;
      expect(vocabLines(dir)).toEqual([]);

      yield* sink.final({ track: "相手", start: 1, end: 3, text: garbled.text, words: garbled.words });
      yield* waitUntil("読み取得前の発言がログへ届く", () => remarkLines(dir).length === 1);
      expect(remarkLines(dir).map((e) => e.remark.text)).toEqual(["江南店に行きます"]);

      yield* Deferred.succeed(readings.gate.current, undefined);
      yield* waitUntil("vocabLines(dir).length === 1", () => vocabLines(dir).length === 1);
      yield* settle;
      yield* sink.final({ track: "相手", start: 10, end: 12, text: garbled.text, words: garbled.words });
      yield* waitUntil("読み取得後の発言がログへ届く", () => remarkLines(dir).length === 2);

      expect(remarkLines(dir).map((e) => [e.remark.id, e.remark.text, e.raw])).toEqual([
        ["r1", "江南店に行きます", "江南店に行きます"],
        ["r2", "港南店に行きます", "江南店に行きます"],
      ]);
      const types = logEvents(dir).map((e) => (e.type === "remark" ? `remark:${e.remark.id}` : e.type));
      expect(types.indexOf("remark:r1")).toBeLessThan(types.indexOf("vocab"));
      expect(types.indexOf("vocab")).toBeLessThan(types.indexOf("remark:r2"));
    }).pipe(Effect.provide(sinksLayer({ updaterLayer, readings })));
  });

});

describe("SessionSinks（実物 Layer）: 共有画面の文字から語彙に入る（Issue #643）", () => {
  type Token = readonly [surface: string, romaji: string];
  const utterance = (...tokens: Token[]) => {
    let location = 0;
    const words = tokens.map(([surface, romaji]) => {
      const word = { surface, romaji, location, length: surface.length };
      location += surface.length;
      return word;
    });
    return { text: tokens.map(([surface]) => surface).join(""), words };
  };
  const garbled = utterance(["江南", "kounan"], ["店", "ten"], ["に", "ni"], ["行き", "iki"], ["ます", "masu"]);
  const KATAKANA = { Zendesk: "ゼンデスク" };
  const READINGS = { 港南店: "kounanten", ゼンデスク: "zendesuku" };
  const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0x00]);
  const vocabLines = (dir: string) => logEvents(dir).filter((e) => e.type === "vocab");
  const remarkLines = (dir: string) => logEvents(dir).filter((e) => e.type === "remark");
  const typesOf = (dir: string) => logEvents(dir).map((e) => (e.type === "remark" ? `remark:${e.remark.id}` : e.type === "screen" ? `screen:${e.start}` : e.type));
  type Sink = Effect.Success<ReturnType<typeof openRecordingSink>>["sink"];
  const showScreen = (sink: Sink, start: number, lines: ReadonlyArray<string>) => sink.screen({ start, image: jpeg, lines });

  it.effect("画面から入った語で、その後に締めた発言が直る。remark の行は text が直した本文、raw が直す前の本文で、差分更新と字幕には直った表記が渡る", () => {
    const readings = fakeReadings(READINGS);
    const { calls, updaterLayer } = makeRecordingUpdater(KATAKANA);
    return Effect.gen(function* () {
      const { sink, dir, speaks } = yield* openRecordingSink();
      yield* showScreen(sink, 1, ["港南店", "Zendesk"]);
      yield* waitUntil("vocabLines(dir).length === 1", () => vocabLines(dir).length === 1);
      yield* settle;
      yield* sink.final({ track: "相手", start: 2, end: 4, text: garbled.text, words: garbled.words });
      yield* waitUntil("calls.flatMap((c) => c.fresh).length === 1", () => calls.flatMap((c) => c.fresh).length === 1);
      yield* waitUntil("speaks.some((f) => f.bubbles.some((b) => b.text === \"港南店に行きます\"))", () => speaks.some((f) => f.bubbles.some((b) => b.text === "港南店に行きます")));
      yield* waitUntil("補正した発言のログ", () => remarkLines(dir).length === 1);

      expect(remarkLines(dir)).toHaveLength(1);
      expect(remarkLines(dir)[0].remark).toMatchObject({ id: "r1", text: "港南店に行きます" });
      expect(remarkLines(dir)[0].raw).toBe("江南店に行きます");
      expect(calls.flatMap((c) => c.fresh)[0]?.text).toBe("港南店に行きます");
      expect(speaks.some((f) => f.bubbles.some((b) => b.text.includes("江南店")))).toBe(false);
      expect(typesOf(dir).indexOf("screen:1")).toBeLessThan(typesOf(dir).indexOf("vocab"));
      expect(vocabLines(dir)[0]).toHaveProperty("at");
      expect(logEvents(dir).find((e) => e.type === "screen")?.lines).toEqual(["港南店", "Zendesk"]);
      expect(typesOf(dir).indexOf("vocab")).toBeLessThan(typesOf(dir).indexOf("remark:r1"));
    }).pipe(Effect.provide(sinksLayer({ updaterLayer, readings })));
  });

});

describe("SessionSinks（実物 Layer）: 録画の組み立て", () => {
  it.effect("再起動準備は途中結果を締めてendを返し、画面のstart以降だけ補正し、投入した発言だけ字幕へ出す", () => {
    const readings = fakeReadings({ 港南店: "kounanten" });
    const { updaterLayer, updateGate, calls } = makeRecordingUpdater();
    return Effect.gen(function* () {
      const gate = yield* Deferred.make<void>();
      updateGate.gate = gate;
      const speaks: CaptionsFrame[] = [];
      const sinks = yield* SessionSinks;
      const dir = yield* sinks.createDir(yield* withTmpSessionsDir());
      const sink = yield* sinks.openRecorded({
        dir, title: "録画", model: defaultClaude, updaterLayer,
        send: (frame) => Effect.sync(() => { if ("type" in frame && frame.type === "captions") speaks.push(frame); }),
        recorded: { realtime: false, selfTrack: false, progress: () => Effect.void, paused: () => Effect.void },
      });
      yield* sink.speaker(SPEAKER_OFF);
      const words = [{ surface: "江南", romaji: "kounan", location: 0, length: 2 }, { surface: "店", romaji: "ten", location: 2, length: 1 }];
      yield* sink.final({ track: "相手", start: 590, end: 600, text: "江南店", words });
      yield* waitUntil("calls.length === 1 && lastTexts(speaks, \"相手\")?.[0] === \"江南店\"", () => calls.length === 1 && lastTexts(speaks, "相手")?.[0] === "江南店");
      expect(yield* sink.drainForRestart).toEqual({ 相手: 600 });
      yield* sink.screen({ start: 650, image: new Uint8Array([0xff, 0xd8, 0xff, 0x00]), lines: ["港南店"] });
      yield* waitUntil("logEvents(dir).some((e) => e.type === \"vocab\")", () => logEvents(dir).some((e) => e.type === "vocab"));
      yield* settle;
      expect(readings.calls).toEqual([["港南店"]]);
      expect(logEvents(dir).filter((e) => e.type === "screen")).toEqual([]);
      yield* sink.final({ track: "相手", start: 610, end: 620, text: "江南店", words });
      yield* sink.partial({ track: "相手", start: 760, end: 770, text: "江南店", words, duplicate: false });
      expect(yield* sink.drainForRestart).toEqual({ 相手: 770 });
      yield* TestClock.adjust(SPEAKING_INTERVAL_MS);
      yield* settle;
      expect(logEvents(dir).filter((e) => e.type === "remark").map((e) => e.remark.end)).toEqual([600]);
      expect(speaks.flatMap((frame) => frame.bubbles).every((bubble) => bubble.end <= 600)).toBe(true);
      expect(lastTexts(speaks, "相手")).toEqual(["江南店"]);
      yield* sink.final({ track: "相手", start: 760, end: 770, text: "江南店", words });
      yield* sink.final({ track: "相手", start: 800, end: 810, text: "続きの発言です" });
      yield* Deferred.succeed(gate, undefined);
      const { writeOut } = yield* sink.end({ kind: "入れ切る" });
      yield* writeOut;
      expect(logEvents(dir).filter((e) => e.type === "remark").map((e) => [e.remark.id, e.remark.start, e.remark.end, e.remark.text])).toEqual([
        ["r1", 590, 600, "江南店"], ["r2", 610, 620, "江南店"], ["r3", 760, 770, "港南店"], ["r4", 800, 810, "続きの発言です"],
      ]);
      expect(logEvents(dir).filter((e) => e.type === "screen").map((e) => e.start)).toEqual([650]);
    }).pipe(Effect.provide(sinksLayer({ updaterLayer, readings })));
  });
});

describe("SessionSinks（実物 Layer）: 過去のセッションの語彙を引き継ぐ（Issue #645）", () => {
  type Token = readonly [surface: string, romaji: string];
  const utterance = (...tokens: Token[]) => {
    let location = 0;
    const words = tokens.map(([surface, romaji]) => {
      const word = { surface, romaji, location, length: surface.length };
      location += surface.length;
      return word;
    });
    return { text: tokens.map(([surface]) => surface).join(""), words };
  };
  const garbled = utterance(["江南", "kounan"], ["店", "ten"], ["に", "ni"], ["行き", "iki"], ["ます", "masu"]);
  const correct = utterance(["港南店", "kounanten"], ["に", "ni"], ["行き", "iki"], ["ます", "masu"]);
  const READINGS = { 港南店: "kounanten", Zendesk: "zendesuku", 葛西: "kasai" };
  const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0x00]);
  const vocabLines = (dir: string) => logEvents(dir).filter((e) => e.type === "vocab");
  const remarkLines = (dir: string) => logEvents(dir).filter((e) => e.type === "remark");
  const readPool = (sessionsDir: string) => JSON.parse(readFileSync(vocabularyPoolPath(sessionsDir), "utf8"));
  type Sink = Effect.Success<ReturnType<typeof openRecordingSink>>["sink"];
  type Context = { sink: Sink; dir: string };

  const runSession = Effect.fn("runSession")(function* (sessionsDir: string, script: (context: Context) => Effect.Effect<void, ExportFilesFailed | SessionWriteFailed>, options: { exports?: boolean; vocab?: ReadonlyArray<string> } = {}) {
    return yield* Effect.scoped(Effect.gen(function* () {
      const sinks = yield* SessionSinks;
      const dir = yield* sinks.createDir(sessionsDir);
      const sink = yield* sinks.open({ updaterLayer: (yield* TestUpdaterLayer), model: defaultClaude, dir, title: "週次", vocab: options.vocab, send: () => Effect.void });
      yield* sink.speaker(SPEAKER_OFF);
      yield* script({ sink, dir });
      if (options.exports !== false) {
        const { writeOut } = yield* sink.end({ kind: "入れ切る" });
        yield* writeOut;
      }
      return dir;
    }));
  });

  const showScreen = (sink: Sink, start: number, lines: ReadonlyArray<string>) => sink.screen({ start, image: jpeg, lines });
  const awaitVocabLines = (dir: string, n: number) => waitUntil("existsSync(join(dir, \"log.jsonl\")) && vocabLines(dir).length === n", () => existsSync(join(dir, "log.jsonl")) && vocabLines(dir).length === n);

  const spokeOnlyKounan = ({ sink, dir }: Context) =>
    Effect.gen(function* () {
      yield* showScreen(sink, 1, ["港南店", "Zendesk"]);
      yield* awaitVocabLines(dir, 1);
      yield* settle;
      yield* sink.final({ track: "相手", start: 2, end: 4, text: correct.text, words: correct.words });
    });
  const layerWith = (readings = fakeReadings(READINGS), updaterLayer = makeRecordingUpdater().updaterLayer) => ({ readings, layer: sinksLayer({ updaterLayer, readings }) });

  it.effect("補足には溜まりのspokenとuserだけを渡し、この会議の入力語彙と画面語彙を混ぜない", () => {
    const calls: SupplementInput[] = [];
    const updaterLayer = Layer.succeed(DiffUpdater, DiffUpdater.of({
      update: (input) => Effect.succeed({ ops: [{ op: "add", ref: "topic", parent: "root", kind: "議題", text: "港南店", evidence: [input.fresh[0]!.id] }] }),
      supplement: (input) => Effect.sync(() => { calls.push(input); return { op: null, category: null }; }),
    }));
    return Effect.gen(function* () {
      const sessionsDir = yield* withTmpSessionsDir();
      writeFileSync(vocabularyPoolPath(sessionsDir), JSON.stringify({ sessions: 1, words: [
        { surface: "港南店", romaji: "kounanten", source: "spoken", lastSpoken: 1 },
        { surface: "Zendesk", romaji: "zendesuku", source: "user", lastSpoken: 0 },
      ] }));
      yield* runSession(sessionsDir, ({ sink }) => Effect.gen(function* () {
        yield* showScreen(sink, 1, ["画面だけ"]);
        yield* sink.final({ track: "相手", start: 2, end: 4, text: correct.text, words: correct.words });
      }), { vocab: ["今回入力"] });
      expect(calls).toHaveLength(1);
      expect(calls[0]!.carriedTerms).toEqual(["港南店", "Zendesk"]);
    }).pipe(Effect.provide(sinksLayer({ updaterLayer, readings: fakeReadings(READINGS) })));
  });

  it.effect("溜まりのファイルを次のセッションへ引き継ぎ番号とcarriedの行を記録する", () => {
    const { layer } = layerWith();
    return Effect.gen(function* () {
      const sessionsDir = yield* withTmpSessionsDir();
      const first = yield* runSession(sessionsDir, spokeOnlyKounan);
      expect(readPool(sessionsDir)).toEqual({ sessions: 1, words: [{ surface: "港南店", romaji: "kounanten", source: "spoken", lastSpoken: 1, evidence: { screenSessions: 1, lastScreenSession: 1, readingModelCheckedSession: 1 } }] });
      expect(logEvents(first).filter((e) => e.type === "vocab-pool")).toEqual([expect.objectContaining({ session: 1 })]);
      const second = yield* runSession(sessionsDir, () => Effect.void);
      expect(vocabLines(second)).toEqual([expect.objectContaining({ at: expect.any(String), words: [{ surface: "港南店", romaji: "kounanten", source: "carried" }] })]);
      expect(logEvents(second).filter((e) => e.type === "vocab-pool")).toEqual([expect.objectContaining({ session: 2 })]);
      expect(readPool(sessionsDir)).toEqual({ sessions: 2, words: [{ surface: "港南店", romaji: "kounanten", source: "spoken", lastSpoken: 1, evidence: { screenSessions: 1, lastScreenSession: 1, readingModelCheckedSession: 1 } }] });
    }).pipe(Effect.provide(layer));
  });

  it.effect("以前に利用者が登録した語は、持ち越して話されても読みをモデルへ問い合わせない", () => {
    const { layer } = layerWith();
    return Effect.gen(function* () {
      const sessionsDir = yield* withTmpSessionsDir();
      writeFileSync(vocabularyPoolPath(sessionsDir), JSON.stringify({ sessions: 1, words: [
        { surface: "港南店", romaji: "kounanten", source: "user", lastSpoken: 0 },
      ] }));
      const dir = yield* runSession(sessionsDir, ({ sink }) => sink.final({ track: "相手", start: 2, end: 4, text: correct.text, words: correct.words }));
      expect(readPool(sessionsDir).words[0].lastSpoken).toBe(2);
      expect(logEvents(dir).filter((e) => e.type === "model-call" && e.call === "katakana")).toEqual([]);
    }).pipe(Effect.provide(layer));
  });

  it.effect("正しい表記の語ごとの読みが 2 セッションそろうと、次回に持ち越す読みを自動で直す（Issue #2271）", () => {
    const miwa = utterance(["三輪田", "miwata"], ["さん", "san"]);
    const readings = fakeReadings({ 三輪田: "sanrinta", ミワタ: "miwata" });
    const { layer } = layerWith(readings, makeRecordingUpdater({ 三輪田: "ミワタ" }).updaterLayer);
    const speakMiwa = ({ sink, dir }: Context) => Effect.gen(function* () {
      yield* showScreen(sink, 1, ["三輪田"]);
      yield* awaitVocabLines(dir, 1);
      yield* settle;
      yield* sink.final({ track: "相手", start: 2, end: 4, text: miwa.text, words: miwa.words });
    });
    return Effect.gen(function* () {
      const sessionsDir = yield* withTmpSessionsDir();
      yield* runSession(sessionsDir, speakMiwa);
      expect(readPool(sessionsDir).words[0]).toMatchObject({ surface: "三輪田", romaji: "sanrinta" });
      expect(readPool(sessionsDir).words[0].autoRead).toBeUndefined();

      yield* runSession(sessionsDir, speakMiwa);
      expect(readPool(sessionsDir).words[0]).toMatchObject({
        surface: "三輪田",
        romaji: "miwata",
        autoRead: true,
        readingHistory: [{ romaji: "sanrinta", untilSession: 2, reason: "auto-reading" }],
      });

      const third = yield* runSession(sessionsDir, ({ dir }) => Effect.gen(function* () {
        yield* awaitVocabLines(dir, 1);
      }));
      expect(vocabLines(third)[0]!.words).toContainEqual({ surface: "三輪田", romaji: "miwata", source: "carried", autoRead: true });
    }).pipe(Effect.provide(layer));
  });

  it.effect("2 回目で初めてモデル候補が得られたらその終了時に読みを更新する", () => {
    const { layer } = layerWith(fakeReadings({ ミワタ: "miwata" }), makeRecordingUpdater({ 三輪田: "ミワタ" }).updaterLayer);
    return Effect.gen(function* () {
      const sessionsDir = yield* withTmpSessionsDir();
      writeFileSync(vocabularyPoolPath(sessionsDir), JSON.stringify({ sessions: 1, words: [{
        surface: "三輪田", romaji: "sanrinta", source: "spoken", lastSpoken: 1,
        evidence: { exactReadings: [{ romaji: "miwata", sessions: 1, lastSession: 1 }] },
      }] }));
      const said = utterance(["三輪田", "miwata"]);
      yield* runSession(sessionsDir, ({ sink }) => sink.final({ track: "相手", start: 2, end: 4, text: said.text, words: said.words }));
      expect(readPool(sessionsDir).words[0]).toMatchObject({ romaji: "miwata", autoRead: true });
    }).pipe(Effect.provide(layer));
  });

  it.effect("モデルが示した読みに近い音声認識が 2 セッション続くと、次回に持ち越す読みを自動で直す（Issue #2271）", () => {
    const misheard = utterance(["ミワタ", "miwata"], ["さん", "san"]);
    const readings = fakeReadings({ 三輪田: "sanrinta", ミワタ: "miwata" });
    const { layer } = layerWith(readings, makeRecordingUpdater({ 三輪田: "ミワタ" }).updaterLayer);
    const speakMisheard = ({ sink, dir }: Context) => Effect.gen(function* () {
      yield* showScreen(sink, 1, ["三輪田"]);
      yield* awaitVocabLines(dir, 1);
      yield* settle;
      yield* sink.final({ track: "相手", start: 2, end: 4, text: misheard.text, words: misheard.words });
    });
    return Effect.gen(function* () {
      const sessionsDir = yield* withTmpSessionsDir();
      yield* runSession(sessionsDir, speakMisheard);
      expect(readPool(sessionsDir).words[0]).toMatchObject({
        surface: "三輪田",
        romaji: "sanrinta",
        evidence: {
          readingModelCheckedSession: 1,
          readingCandidates: [{ romaji: "miwata", modelSessions: 1, lastModelSession: 1, speechSessions: 1, lastSpeechSession: 1 }],
        },
      });

      yield* runSession(sessionsDir, speakMisheard);
      expect(readPool(sessionsDir).words[0]).toMatchObject({
        surface: "三輪田",
        romaji: "miwata",
        autoRead: true,
        readingHistory: [{ romaji: "sanrinta", untilSession: 2, reason: "auto-reading" }],
      });
    }).pipe(Effect.provide(layer));
  });

  it.effect("読み取得の途中で停止（writeOut）してもvocabを書き終えてから新しい語を溜まりへ入れる", () => {
    const { readings, layer } = layerWith();
    return Effect.gen(function* () {
      const sessionsDir = yield* withTmpSessionsDir();
      yield* runSession(sessionsDir, spokeOnlyKounan);
      expect(readPool(sessionsDir).words[0]).toMatchObject({ surface: "港南店", source: "spoken" });

      const readingGate = yield* Deferred.make<void>();
      readings.gate.current = readingGate;
      yield* runSession(sessionsDir, ({ sink, dir }) => Effect.gen(function* () {
        yield* awaitVocabLines(dir, 1);
        yield* waitUntil("readings.calls.some((c) => c.includes(\"葛西\"))", () => readings.calls.some((c) => c.includes("葛西")));
        expect(readings.calls.at(-1)).toEqual(["葛西"]);
        const { writeOut } = yield* sink.end({ kind: "入れ切る" });
        const started = yield* Deferred.make<void>();
        const finished = yield* Deferred.make<void>();
        const stopping = yield* Effect.forkChild(Effect.gen(function* () {
          yield* Deferred.succeed(started, undefined);
          yield* writeOut;
          yield* Deferred.succeed(finished, undefined);
        }));
        yield* Deferred.await(started);
        yield* settle;
        expect(vocabLines(dir)).toHaveLength(1);
        expect(readPool(sessionsDir).words[0]).toMatchObject({ source: "spoken" });
        expect(readPool(sessionsDir).words.map((w: { surface: string }) => w.surface)).toEqual(["港南店"]);
        expect(yield* Deferred.isDone(finished)).toBe(false);
        yield* Deferred.succeed(readingGate, undefined);
        yield* Fiber.join(stopping);
        expect(vocabLines(dir).flatMap((e) => e.words)).toContainEqual({ surface: "葛西", romaji: "kasai", source: "user" });
      }), { exports: false, vocab: ["葛西"] });

      expect(readPool(sessionsDir).words).toEqual([
        { surface: "港南店", romaji: "kounanten", source: "spoken", lastSpoken: 1, evidence: { screenSessions: 1, lastScreenSession: 1, readingModelCheckedSession: 1 } },
        { surface: "葛西", romaji: "kasai", source: "user", lastSpoken: 0 },
      ]);
    }).pipe(Effect.provide(layer));
  });

  it.effect("終了の処理を通らなかったセッションは、始めたセッションの数だけが増え、話された語は溜まりに入らない（cli restore が組み直す前提）", () => {
    const { layer } = layerWith();
    return Effect.gen(function* () {
      const sessionsDir = yield* withTmpSessionsDir();
      const dir = yield* runSession(sessionsDir, spokeOnlyKounan, { exports: false });
      expect(readPool(sessionsDir)).toEqual({ sessions: 1, words: [] });
      expect(logEvents(dir).filter((e) => e.type === "vocab-pool")).toEqual([expect.objectContaining({ session: 1 })]);
    }).pipe(Effect.provide(layer));
  });

  const forgetFromFile = (sessionsDir: string, surface: string) => {
    const pool = readPool(sessionsDir);
    writeFileSync(vocabularyPoolPath(sessionsDir), JSON.stringify({ ...pool, words: pool.words.filter((w: { surface: string }) => w.surface !== surface) }));
  };

  it.effect("会議中に forget して、そのセッションでは話されなかった語は、終了時にも溜まりへ戻らない（消した語は覚えない）", () => {
    const { layer } = layerWith();
    return Effect.gen(function* () {
      const sessionsDir = yield* withTmpSessionsDir();
      yield* runSession(sessionsDir, spokeOnlyKounan);

      const second = yield* runSession(sessionsDir, ({ dir }) => Effect.gen(function* () {
        yield* awaitVocabLines(dir, 1);
        forgetFromFile(sessionsDir, "港南店");
      }));

      expect(vocabLines(second)).toHaveLength(1);
      expect(readPool(sessionsDir)).toEqual({ sessions: 2, words: [] });
    }).pipe(Effect.provide(layer));
  });

  it.effect("溜まりのファイルが壊れていても、セッションは止まらず（発言は残り、書き出しも通る）、警告を 1 行以上出し、語彙には何も入れない", () => {
    const { layer } = layerWith();
    const warned = collectingConsole();
    return Effect.gen(function* () {
      const sessionsDir = yield* withTmpSessionsDir();
      writeFileSync(vocabularyPoolPath(sessionsDir), "{壊れた");
      const dir = yield* runSession(sessionsDir, ({ sink }) => sink.final({ track: "相手", start: 1, end: 3, text: garbled.text, words: garbled.words }));
      expect(remarkLines(dir).map((e) => e.remark.text)).toEqual(["江南店に行きます"]);
      expect(vocabLines(dir)).toEqual([]);
      expect(existsSync(join(dir, "export.json"))).toBe(true);
      expect(warned.errors.length).toBeGreaterThan(0);
    }).pipe(Effect.provideService(Console.Console, warned.service), Effect.provide(layer));
  });
});
