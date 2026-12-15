import { describe, expect, it } from "@effect/vitest";
import { Deferred, Effect, Fiber, Result, Scope } from "effect";
import { TestClock, TestConsole } from "effect/testing";
import { vi } from "vitest";
import { INITIAL_SELF_PAUSE_STATE } from "../src/core/selfPause.ts";
import { MAX_CONFIGURATION_CHANGES, MAX_CONSECUTIVE_FAILURES, RESTART_WINDOW_MS, SessionWriteFailed } from "../src/core/index.ts";
import { Helpers } from "../src/helpers.ts";
import { HELPER_RELAUNCH_CONNECT_TIMEOUT_MS, openIntake } from "../src/intakeAttempts.ts";
import { makeFakeHelpers, type AttemptScript } from "./fixtures/intakeHelpers.ts";

type Intake = Effect.Success<ReturnType<typeof openIntake>>;
type RunOptions = Parameters<Intake["run"]>[0];
type Transition = Parameters<RunOptions["observe"]>[0];
type Event = Parameters<RunOptions["apply"]>[0];
type Log = Parameters<RunOptions["log"]>[0];
type OpenOptions = Parameters<typeof openIntake>[0];

const crashed = (afterMs: number, code = 1): AttemptScript => ({ unexpectedExit: { afterMs, exit: { code, signal: null } } });
const remark = { type: "remark", track: "相手", start: 0, end: 1, text: "発言", duplicate: false };
const waitFor = (condition: () => boolean, label: string) => Effect.promise(() =>
  vi.waitFor(() => expect(condition(), label).toBe(true), { timeout: 3000, interval: 1 }));

const setup = Effect.fnUntraced(function* (
  scripts: AttemptScript[],
  options: Partial<Pick<OpenOptions, "launchOptions">> & Partial<Pick<RunOptions, "apply" | "observe" | "exitZero" | "log">> = {},
) {
  const fake = yield* makeFakeHelpers(scripts);
  const scope = yield* Scope.fork(yield* Effect.scope, "sequential");
  const transitions: Transition[] = [];
  const events: Event[] = [];
  const logs: Log[] = [];
  const intake = yield* openIntake({
    scope,
    launchOptions: options.launchOptions ?? ((attemptNo) => Effect.succeed({ kind: "run", app: "test.app", screen: true, selfPause: INITIAL_SELF_PAUSE_STATE, audio: { dir: "/session", attempt: attemptNo } })),
  }).pipe(Effect.provideService(Helpers, fake.helpers));
  const run = (trigger: "auto" | "resume") => intake.run({
    trigger,
    exitZero: options.exitZero ?? "restart",
    log: (line) => Effect.gen(function* () {
      logs.push(line);
      if (options.log) yield* options.log(line);
    }),
    apply: (event) => Effect.gen(function* () {
      events.push(event);
      if (options.apply) yield* options.apply(event);
    }),
    observe: (transition) => Effect.gen(function* () {
      transitions.push(transition);
      if (options.observe) yield* options.observe(transition);
    }),
  });
  const running = yield* run("auto");
  return { fake, intake, running, run, transitions, events, logs };
});

describe("取り込みの試行", () => {
  it.effect("再接続の記録に失敗したら、イベントを読み始める前でもそのヘルパーを閉じ、再起動しない", () => Effect.gen(function* () {
    const failure = new SessionWriteFailed({ path: "/session/log.jsonl", cause: new Error("EACCES") });
    const r = yield* setup([crashed(1), {}, {}], {
      log: (line) => line.type === "intake-restarted" ? Effect.fail(failure) : Effect.void,
    });
    expect(yield* r.running.reached).toEqual({ kind: "running" });
    yield* TestClock.adjust(1);
    const ended = yield* Effect.result(r.running.end);
    expect(ended).toMatchObject({ _tag: "Failure", failure });
    expect(r.fake.calls).toHaveLength(2);
    expect(r.fake.stops).toContain(1);
    expect(r.fake.lifecycle).toContain("closed:1");
  }));

  it.effect.each([0, 2])("最初の接続失敗はコード%sでもHelperExitedで返し、起動し直さない", (code) => Effect.gen(function* () {
    const fake = yield* makeFakeHelpers([{ connect: false, launchExit: { code, signal: null }, stderrTail: ["初回の失敗"] }]);
    const result = yield* Effect.result(openIntake({
      scope: yield* Scope.fork(yield* Effect.scope, "sequential"), launchOptions: () => Effect.succeed({ kind: "run", app: "test.app", screen: true, selfPause: INITIAL_SELF_PAUSE_STATE }),
    }).pipe(Effect.provideService(Helpers, fake.helpers)));
    expect(Result.isFailure(result)).toBe(true);
    if (Result.isFailure(result)) expect(result.failure).toMatchObject({ _tag: "HelperExited", code, signal: null, stderrTail: ["初回の失敗"] });
    expect(fake.calls).toEqual([{ kind: "run", app: "test.app", screen: true, selfPause: INITIAL_SELF_PAUSE_STATE }]);
    expect(fake.lifecycle).toContain("closed:0");
  }));

  it.effect("最初の起動は接続待ちが期限を過ぎても失敗にしない", () => Effect.gen(function* () {
    const gate = yield* Deferred.make<void>();
    const fake = yield* makeFakeHelpers([{ connectGate: gate }]);
    const scope = yield* Scope.fork(yield* Effect.scope, "sequential");
    let opened: "success" | "failure" | undefined;
    const opener = yield* Effect.forkChild(Effect.map(
      Effect.result(openIntake({
        scope,
        launchOptions: () => Effect.succeed({ kind: "run", app: "test.app", screen: true, selfPause: INITIAL_SELF_PAUSE_STATE }),
      }).pipe(Effect.provideService(Helpers, fake.helpers))),
      (result) => {
        opened = Result.isSuccess(result) ? "success" : "failure";
        return opened;
      },
    ));
    yield* TestClock.adjust(HELPER_RELAUNCH_CONNECT_TIMEOUT_MS + 1);
    expect(opened).toBeUndefined();
    yield* Deferred.succeed(gate, undefined);
    expect(yield* Fiber.join(opener)).toBe("success");
    expect(fake.calls).toHaveLength(1);
  }));

  it.effect("起動し直した回がソケットを開かないまま生き続けると期限で失敗に数え、resumeが返る", () => Effect.gen(function* () {
    const gate = yield* Deferred.make<void>();
    const hanging: AttemptScript = { connectGate: gate };
    const r = yield* setup([crashed(1), { connect: false }, { connect: false }, hanging, hanging, hanging]);
    yield* TestClock.adjust(10);
    yield* r.running.end;
    const resumed = yield* r.run("resume");
    for (let launched = 1; launched <= MAX_CONSECUTIVE_FAILURES; launched++) {
      yield* waitFor(() => r.fake.calls.length === 3 + launched, `再開の ${launched} 回目の起動`);
      yield* TestClock.adjust(HELPER_RELAUNCH_CONNECT_TIMEOUT_MS);
    }
    yield* waitFor(() => r.logs.filter((line) => line.type === "intake-gave-up").length === 2, "再開の後に諦めた");
    expect(yield* resumed.reached).toMatchObject({ kind: "gaveUp" });
    expect(yield* resumed.end).toMatchObject({ kind: "gaveUp" });
    expect(r.fake.calls).toHaveLength(3 + MAX_CONSECUTIVE_FAILURES);
    for (let index = 0; index < r.fake.calls.length; index++) expect(r.fake.lifecycle).toContain(`closed:${index}`);
  }));

  it.effect.each([false, true])("録画の接続前コード0は失敗に数え、接続後コード0だけ正常完了する（接続成功=%s）", (connected) => Effect.gen(function* () {
    const r = yield* setup([
      crashed(1),
      connected ? crashed(1, 0) : { connect: false, launchExit: { code: 0, signal: null }, stderrTail: ["二回目"] },
      { connect: false, launchExit: { code: 0, signal: null }, stderrTail: ["最後の失敗"] },
    ], { exitZero: "finish" });
    yield* TestClock.adjust(10);
    expect(yield* r.running.end).toEqual(connected ? { kind: "finished" } : {
      kind: "gaveUp", last: { exit: { code: 0, signal: null }, stderrTail: ["最後の失敗"] },
    });
    expect(yield* r.intake.stats).toEqual({ attempt: connected ? 2 : 3, restarts: connected ? 1 : 0 });
    expect(r.transitions.filter((transition) => transition.kind === "crashed")).toEqual([{ kind: "crashed" }]);
    expect(r.logs.filter((line) => line.type === "intake-stopped")).toEqual([
      { type: "intake-stopped", code: 1, signal: null, stderrTail: [] },
      ...(connected ? [] : [
        { type: "intake-stopped", code: 0, signal: null, stderrTail: ["二回目"] },
        { type: "intake-stopped", code: 0, signal: null, stderrTail: ["最後の失敗"] },
      ]),
    ]);
  }));

  it.effect("接続できない回も失敗に数え、最後のstderrで諦め、再起動には数えない", () => Effect.gen(function* () {
    const r = yield* setup([
      crashed(1),
      { connect: false, stderrTail: ["二回目"] },
      { connect: false, launchExit: { code: 9, signal: null }, stderrTail: ["最後の失敗"] },
    ]);
    yield* TestClock.adjust(10);
    expect(yield* r.running.end).toMatchObject({ kind: "gaveUp", last: { exit: { code: 9, signal: null }, stderrTail: ["最後の失敗"] } });
    expect(r.fake.calls.map((options) => options.kind === "run" ? options.audio?.attempt : undefined)).toEqual([1, 2, 3]);
    expect(yield* r.intake.stats).toEqual({ attempt: 3, restarts: 0 });
    expect(r.logs.filter((line) => line.type === "intake-stopped")).toEqual([
      { type: "intake-stopped", code: 1, signal: null, stderrTail: [] },
      { type: "intake-stopped", code: null, signal: null, stderrTail: ["二回目"] },
      { type: "intake-stopped", code: 9, signal: null, stderrTail: ["最後の失敗"] },
    ]);
    expect(r.logs.filter((line) => line.type === "intake-gave-up")).toEqual([{ type: "intake-gave-up", reason: "connection-failures" }]);
    expect(r.fake.lifecycle.filter((entry) => entry.startsWith("closed:"))).toEqual(["closed:0", "closed:1", "closed:2"]);
    expect(r.transitions.map((transition) => transition.kind)).toEqual(expect.arrayContaining(["crashed", "stopped"]));
    expect((yield* TestConsole.errorLines).join("\n")).toContain("ヘルパーに接続できず、起動し直しを諦めました。取り込みは止まった状態です");
  }));

  it.effect("つながった後にすぐ終わるのが続いて諦めたときは、その旨の注記を出す", () => Effect.gen(function* () {
    const r = yield* setup([crashed(1), crashed(1), crashed(1)]);
    yield* TestClock.adjust(10);
    expect(yield* r.running.end).toMatchObject({ kind: "gaveUp" });
    expect(r.logs.filter((line) => line.type === "intake-gave-up")).toEqual([{ type: "intake-gave-up", reason: "failures" }]);
    expect(yield* TestConsole.errorLines).toContain("ヘルパーが起動してすぐ終わったため、起動し直しを諦めました。取り込みは止まった状態です");
  }));

  it.effect("再起動ごとに番号を進め、接続失敗した番号も再使用しない", () => Effect.gen(function* () {
    const r = yield* setup([crashed(1), { connect: false }, {}]);
    yield* TestClock.adjust(10);
    expect(r.fake.calls.map((options) => options.kind === "run" ? options.audio?.attempt : undefined)).toEqual([1, 2, 3]);
    expect(yield* r.intake.stats).toEqual({ attempt: 3, restarts: 1 });
    expect(r.transitions).toContainEqual({ kind: "connected", restarted: true });
    expect(r.transitions.map((transition) => transition.kind)).toEqual(expect.arrayContaining(["interrupted", "running"]));
    expect(yield* TestConsole.errorLines).toEqual([
      "取り込みが止まった（1）", "取り込みが止まった（不明）", "ヘルパーを起動し直しました",
    ]);
    yield* r.intake.stop;
    yield* r.running.end;
  }));

  it.effect.each([60_000, 60_001])("crashedの処理時間を含めた%sミリ秒で失敗を判断する", (elapsed) => Effect.gen(function* () {
    let crashes = 0;
    const r = yield* setup([crashed(1), crashed(1), crashed(1), {}], {
      observe: (transition) => transition.kind === "crashed" && ++crashes === 2 ? Effect.sleep(elapsed - 1) : Effect.void,
    });
    yield* TestClock.adjust(elapsed + 2);
    if (elapsed === 60_000) {
      expect(yield* r.running.end).toMatchObject({ kind: "gaveUp" });
      expect(r.fake.calls).toHaveLength(3);
    } else {
      expect(r.fake.calls).toHaveLength(4);
      yield* r.intake.stop;
      yield* r.running.end;
    }
  }));

  it.effect.each([60_000, 60_001])("%sミリ秒動いた回の後は連続失敗の規則に従う", (duration) => Effect.gen(function* () {
    const r = yield* setup([crashed(1), crashed(duration), crashed(1), {}]);
    yield* TestClock.adjust(1);
    yield* TestClock.adjust(duration);
    yield* TestClock.adjust(1);
    if (duration === 60_000) {
      expect(yield* r.running.end).toMatchObject({ kind: "gaveUp" });
      expect(r.fake.calls).toHaveLength(3);
    } else {
      expect(r.fake.calls).toHaveLength(4);
      yield* r.intake.stop;
      yield* r.running.end;
    }
  }));

  it.effect.each([59_999, 60_000])("接続待ち%sミリ秒も試行の経過時間に含める", (waited) => Effect.gen(function* () {
    const gate = yield* Deferred.make<void>();
    const r = yield* setup([crashed(1), { ...crashed(1), connectGate: gate }, crashed(1), {}]);
    yield* TestClock.adjust(1);
    expect(r.fake.calls).toHaveLength(2);
    yield* TestClock.adjust(waited);
    yield* Deferred.succeed(gate, undefined);
    yield* TestClock.adjust(2);
    if (waited === 59_999) {
      expect(yield* r.running.end).toMatchObject({ kind: "gaveUp" });
      expect(r.fake.calls).toHaveLength(3);
    } else {
      expect(r.fake.calls).toHaveLength(4);
      yield* r.intake.stop;
      yield* r.running.end;
    }
  }));

  it.effect.each([
    [false, "configuration-changes", "マイクの入力の構成の変化が 60 秒に 10 回を超えて続いたため"],
    [true, "configuration-changes-before-connect", "最後の試行ではヘルパーがつながる前に終了しました。マイクの入力の構成の変化が合計 10 回を超えたため"],
  ] as const)("75の終了は接続の前後とも十回まで再試行し、十一回で実際に合う注記を出して諦める（接続前=%s）", ([beforeConnect, reason, words]) => Effect.gen(function* () {
    const change: AttemptScript = beforeConnect ? { connect: false, launchExit: { code: 75, signal: null } } : crashed(1, 75);
    const r = yield* setup([...(beforeConnect ? [crashed(1)] : []), ...Array.from({ length: 11 }, () => change), {}]);
    yield* TestClock.adjust(10 + (beforeConnect ? 1 : 0));
    expect(r.fake.calls).toHaveLength(11 + (beforeConnect ? 1 : 0));
    expect(r.logs.filter((line) => line.type === "intake-gave-up")).toEqual([]);
    yield* TestClock.adjust(1);
    expect(yield* r.running.end).toMatchObject({ kind: "gaveUp" });
    expect(r.logs.filter((line) => line.type === "intake-gave-up")).toEqual([{ type: "intake-gave-up", reason }]);
    const errors = (yield* TestConsole.errorLines).join("\n");
    expect(errors).toContain(words);
    if (beforeConnect) expect(errors).not.toContain("60 秒に 10 回を超えて続いたため");
  }));

  it.effect("接続後の75が10回、接続前の75が1回なら、合計回数と最後の試行を分けて伝える", () => Effect.gen(function* () {
    const r = yield* setup([
      ...Array.from({ length: 10 }, () => crashed(1, 75)),
      { connect: false, launchExit: { code: 75, signal: null } },
    ]);
    yield* TestClock.adjust(11);
    expect(yield* r.running.end).toMatchObject({ kind: "gaveUp" });
    expect(yield* TestConsole.errorLines).toContain("最後の試行ではヘルパーがつながる前に終了しました。マイクの入力の構成の変化が合計 10 回を超えたため、起動し直しを諦めました。取り込みは止まった状態です");
  }));

  it.effect("つながる前の75が60秒より長く間を空けて続いても、窓の注記ではなく接続前の注記を出す", () => Effect.gen(function* () {
    const change: AttemptScript = { connect: false, failAfterMs: 70_000, launchExit: { code: 75, signal: null } };
    const r = yield* setup([crashed(1), ...Array.from({ length: 11 }, () => change)]);
    yield* TestClock.adjust(1);
    for (let attempt = 1; attempt <= 11; attempt++) {
      yield* waitFor(() => r.fake.calls.length === 1 + attempt, `接続前の75の ${attempt} 回目の起動`);
      yield* TestClock.adjust(70_000);
    }
    expect(yield* r.running.end).toMatchObject({ kind: "gaveUp" });
    expect(r.logs.filter((line) => line.type === "intake-gave-up")).toEqual([{ type: "intake-gave-up", reason: "configuration-changes-before-connect" }]);
    const errors = (yield* TestConsole.errorLines).join("\n");
    expect(errors).toContain("最後の試行ではヘルパーがつながる前に終了しました。マイクの入力の構成の変化が合計 10 回を超えたため");
    expect(errors).not.toContain("60 秒に 10 回を超えて続いたため");
  }));

  it.effect.each([60_000, 60_001])("75の窓は%sミリ秒前の終了を規則どおりに扱う", (elapsed) => Effect.gen(function* () {
    const r = yield* setup([crashed(1, 75), crashed(elapsed - 9, 75), ...Array.from({ length: 9 }, () => crashed(1, 75)), {}]);
    yield* TestClock.adjust(1);
    yield* TestClock.adjust(elapsed);
    if (elapsed === 60_000) {
      expect(yield* r.running.end).toMatchObject({ kind: "gaveUp" });
      expect(r.fake.calls).toHaveLength(11);
    } else {
      expect(r.fake.calls).toHaveLength(12);
      yield* r.intake.stop;
      yield* r.running.end;
    }
  }));

  it.effect("75を挟んでも失敗の数を戻さず、シグナル付き75は失敗に数える", () => Effect.gen(function* () {
    const r = yield* setup([crashed(1), crashed(1, 75), { connect: false, launchExit: { code: 75, signal: "SIGKILL" } }, crashed(1), {}]);
    yield* TestClock.adjust(10);
    expect(yield* r.running.end).toMatchObject({ kind: "gaveUp" });
    expect(r.fake.calls).toHaveLength(4);
    expect(r.logs.at(-1)).toEqual({ type: "intake-gave-up", reason: "failures" });
  }));

  it.effect("接続待ちのstopは冪等ですぐ戻り、以降は起動せずstoppedになる", () => Effect.gen(function* () {
    const r = yield* setup([crashed(1), { hold: true, stopExit: { code: null, signal: "SIGKILL" } }]);
    yield* TestClock.adjust(1);
    expect(r.fake.calls).toHaveLength(2);
    yield* r.intake.stop;
    yield* r.intake.stop;
    expect(yield* r.running.end).toEqual({ kind: "stopped", exit: { code: null, signal: "SIGKILL" } });
    expect(r.fake.stops).toEqual([1]);
    expect(r.fake.calls).toHaveLength(2);
  }));

  it.effect("stopの後に接続した回もconnectedを通知し、届いたイベントを読み切る", () => Effect.gen(function* () {
    const gate = yield* Deferred.make<void>();
    const r = yield* setup([crashed(1), { connectGate: gate, events: [JSON.stringify(remark)] }]);
    yield* TestClock.adjust(1);
    expect(r.fake.calls).toHaveLength(2);
    yield* r.intake.stop;
    yield* Deferred.succeed(gate, undefined);
    expect(yield* r.running.end).toMatchObject({ kind: "stopped" });
    expect(r.events).toEqual([remark]);
    expect(r.transitions.filter((transition) => transition.kind === "connected")).toEqual([
      { kind: "connected", restarted: false }, { kind: "connected", restarted: false },
    ]);
    expect(yield* r.intake.stats).toEqual({ attempt: 2, restarts: 0 });
    expect(r.logs.filter((line) => line.type === "intake-restarted")).toEqual([]);
  }));

  it.effect("stopは終了を待たずに印を立て、endがヘルパーの終了と解放を待つ", () => Effect.gen(function* () {
    const r = yield* setup([{ stopDelayMs: 100 }]);
    yield* r.intake.stop;
    expect(r.fake.lifecycle).toEqual([]);
    yield* TestClock.adjust(100);
    expect(yield* r.running.end).toEqual({ kind: "stopped", exit: { code: null, signal: "SIGTERM" } });
    expect(r.fake.lifecycle).toEqual(["exit:0", "stderr:0", "closed:0"]);
  }));

  it.effect.each(["restart", "finish"] as const)("終了コード0を%sとして扱う", (exitZero) => Effect.gen(function* () {
    const r = yield* setup([crashed(1, 0), {}], { exitZero });
    yield* TestClock.adjust(1);
    if (exitZero === "finish") {
      expect(yield* r.running.end).toEqual({ kind: "finished" });
      expect(r.fake.calls).toHaveLength(1);
      expect(r.logs).toEqual([]);
      expect(r.fake.lifecycle).toEqual(["exit:0", "stderr:0", "closed:0"]);
    } else {
      expect(r.fake.calls).toHaveLength(2);
      yield* r.intake.stop;
      yield* r.running.end;
    }
  }));

  it.effect("読み取りとexitとstderrの後に試行Scopeを閉じ、crashedが終わるまで起動オプションを評価しない", () => Effect.gen(function* () {
    const applyGate = yield* Deferred.make<void>();
    const crashGate = yield* Deferred.make<void>();
    let from = 0;
    const r = yield* setup([{ ...crashed(1), events: [JSON.stringify(remark)] }, {}], {
      launchOptions: (attemptNo) => Effect.sync(() => ({ kind: "transcribe-file", file: "/meeting.m4a", from: { 相手: from }, audioDir: attemptNo === 1 ? "/session" : undefined })),
      apply: () => Deferred.await(applyGate),
      observe: (transition) => transition.kind === "crashed" ? Effect.andThen(Deferred.await(crashGate), Effect.sync(() => { from = 12; })) : Effect.void,
    });
    yield* TestClock.adjust(1);
    expect(r.events).toEqual([remark]);
    expect(r.fake.lifecycle).toEqual([]);
    yield* Deferred.succeed(applyGate, undefined);
    yield* waitFor(() => r.transitions.some((transition) => transition.kind === "crashed"), "crashedの開始");
    expect(r.fake.lifecycle).toEqual(["exit:0", "stderr:0", "closed:0"]);
    expect(r.fake.calls).toEqual([{ kind: "transcribe-file", file: "/meeting.m4a", from: { 相手: 0 }, audioDir: "/session" }]);
    yield* Deferred.succeed(crashGate, undefined);
    yield* waitFor(() => r.fake.calls.length === 2, "最新の再開位置での起動");
    expect(r.fake.calls[1]).toEqual({ kind: "transcribe-file", file: "/meeting.m4a", from: { 相手: 12 }, audioDir: undefined });
    yield* r.intake.stop;
    yield* r.running.end;
  }));

  it.effect("reading-pauseは現在の回へ送り、接続待ちでは最新値を覚えて前の回へ送らない", () => Effect.gen(function* () {
    const gate = yield* Deferred.make<void>();
    const r = yield* setup([crashed(1), { connectGate: gate }, {}]);
    yield* r.intake.send({ type: "reading-pause", paused: true });
    expect(r.fake.sentInstructions).toEqual([{ attempt: 0, instruction: { type: "reading-pause", paused: true } }]);
    yield* TestClock.adjust(1);
    yield* r.intake.send({ type: "reading-pause", paused: false });
    yield* r.intake.send({ type: "reading-pause", paused: true });
    expect(r.fake.sentInstructions).toHaveLength(1);
    yield* Deferred.succeed(gate, undefined);
    yield* waitFor(() => r.fake.sentInstructions.length === 2, "再接続直後のstickyの再送");
    expect(r.fake.sentInstructions[1]).toEqual({ attempt: 1, instruction: { type: "reading-pause", paused: true } });
    yield* r.intake.send({ type: "reading-pause", paused: false });
    expect(r.fake.sentInstructions[2]).toEqual({ attempt: 1, instruction: { type: "reading-pause", paused: false } });
    yield* r.intake.stop;
    yield* r.running.end;
  }));

  it.effect("reframe-voiceが有効なまま再接続すると次の回へ有効を送り直す", () => Effect.gen(function* () {
    const gate = yield* Deferred.make<void>();
    const r = yield* setup([crashed(1), { connectGate: gate }]);
    yield* r.intake.send({ type: "reframe-voice", active: true });
    yield* TestClock.adjust(1);
    yield* Deferred.succeed(gate, undefined);
    yield* waitFor(() => r.fake.sentInstructions.length === 2, "再接続直後のreframe-voiceの再送");
    expect(r.fake.sentInstructions).toEqual([
      { attempt: 0, instruction: { type: "reframe-voice", active: true } },
      { attempt: 1, instruction: { type: "reframe-voice", active: true } },
    ]);
    yield* r.intake.stop;
    yield* r.running.end;
  }));

  it.effect("一時停止のまま再接続するとイベントを読む前にreading-pauseを送り直す", () => Effect.gen(function* () {
    const gate = yield* Deferred.make<void>();
    let sentBeforeApply = false;
    let isPaused = () => false;
    const r = yield* setup([crashed(1), { connectGate: gate, events: [JSON.stringify(remark)] }], {
      apply: () => Effect.sync(() => { sentBeforeApply = isPaused(); }),
    });
    isPaused = () => r.fake.sentInstructions.some(({ attempt, instruction }) => attempt === 1 && "paused" in instruction && instruction.paused);
    yield* r.intake.send({ type: "reading-pause", paused: true });
    yield* TestClock.adjust(1);
    yield* Deferred.succeed(gate, undefined);
    yield* waitFor(() => r.events.length === 1, "再接続した回のイベント");
    expect(sentBeforeApply).toBe(true);
    expect(r.fake.sentInstructions).toEqual([
      { attempt: 0, instruction: { type: "reading-pause", paused: true } },
      { attempt: 1, instruction: { type: "reading-pause", paused: true } },
    ]);
    yield* r.intake.stop;
    yield* r.running.end;
  }));

  it.effect("接続待ちにstickyを既定へ戻したら次の回へ停止を再送しない", () => Effect.gen(function* () {
    const gate = yield* Deferred.make<void>();
    const r = yield* setup([crashed(1), { connectGate: gate }]);
    yield* r.intake.send({ type: "reading-pause", paused: true });
    yield* TestClock.adjust(1);
    yield* r.intake.send({ type: "reading-pause", paused: false });
    yield* Deferred.succeed(gate, undefined);
    yield* waitFor(() => r.transitions.filter((transition) => transition.kind === "connected").length === 2, "再接続の通知");
    expect(r.fake.sentInstructions).toEqual([{ attempt: 0, instruction: { type: "reading-pause", paused: true } }]);
    yield* r.intake.stop;
    yield* r.running.end;
  }));

  it.effect("self-pauseは接続待ちの間の最新値だけを次の回へ送る", () => Effect.gen(function* () {
    const gate = yield* Deferred.make<void>();
    const r = yield* setup([crashed(1), { connectGate: gate }]);
    yield* r.intake.send({ type: "self-pause", paused: true });
    yield* TestClock.adjust(1);
    yield* r.intake.send({ type: "self-pause", paused: true });
    yield* r.intake.send({ type: "self-pause", paused: false });
    expect(r.fake.sentPauses).toEqual([{ attempt: 0, paused: true, seq: 1 }]);
    yield* Deferred.succeed(gate, undefined);
    yield* waitFor(() => r.transitions.filter((transition) => transition.kind === "connected").length === 2, "再接続の通知");
    expect(r.fake.sentPauses).toEqual([{ attempt: 0, paused: true, seq: 1 }, { attempt: 1, paused: false, seq: 3 }]);
    yield* r.intake.stop;
    yield* r.running.end;
  }));

  it.effect("self-pauseを送った回が処理したと返さずに落ちたら、次の回へ同じseqで送り直す", () => Effect.gen(function* () {
    const r = yield* setup([crashed(1), {}]);
    yield* r.intake.send({ type: "self-pause", paused: true });
    yield* TestClock.adjust(1);
    yield* waitFor(() => r.transitions.filter((transition) => transition.kind === "connected").length === 2, "再接続の通知");
    expect(r.fake.sentPauses).toEqual([{ attempt: 0, paused: true, seq: 1 }, { attempt: 1, paused: true, seq: 1 }]);
    yield* r.intake.send({ type: "self-pause", paused: false });
    expect(r.fake.sentPauses[2]).toEqual({ attempt: 1, paused: false, seq: 2 });
    yield* r.intake.stop;
    yield* r.running.end;
  }));

  it.effect.each([
    { name: "状態を変えた", manual: "pause" as const },
    { name: "状態を変えなかった", manual: "none" as const },
  ])("self-pauseを送った回が $name 指示を処理したと返した後に落ちたら、次の回へ送り直さない", ({ manual }) => Effect.gen(function* () {
    const r = yield* setup([crashed(1), {}]);
    yield* r.intake.send({ type: "self-pause", paused: true });
    r.fake.send(0, { type: "self-pause-state", ...INITIAL_SELF_PAUSE_STATE, manual, handled: 1 });
    yield* waitFor(() => r.events.length === 1, "引き継ぎの状態");
    yield* TestClock.adjust(1);
    yield* waitFor(() => r.transitions.filter((transition) => transition.kind === "connected").length === 2, "再接続の通知");
    expect(r.fake.sentPauses).toEqual([{ attempt: 0, paused: true, seq: 1 }]);
    yield* r.intake.stop;
    yield* r.running.end;
  }));

  it.effect("前の指示までしか処理していない状態を読んでも、最後の指示は次の回へ送り直す", () => Effect.gen(function* () {
    const r = yield* setup([crashed(1), {}]);
    yield* r.intake.send({ type: "self-pause", paused: true });
    yield* r.intake.send({ type: "self-pause", paused: false });
    r.fake.send(0, { type: "self-pause-state", ...INITIAL_SELF_PAUSE_STATE, manual: "pause", handled: 1 });
    yield* waitFor(() => r.events.length === 1, "前の指示の状態");
    yield* TestClock.adjust(1);
    yield* waitFor(() => r.transitions.filter((transition) => transition.kind === "connected").length === 2, "再接続の通知");
    expect(r.fake.sentPauses.filter(({ attempt }) => attempt === 1)).toEqual([{ attempt: 1, paused: false, seq: 2 }]);
    yield* r.intake.stop;
    yield* r.running.end;
  }));

  it.effect("送り直した回が指示を読む前の状態だけを返して落ちたら、その次の回へも送り直す", () => Effect.gen(function* () {
    const announced = JSON.stringify({ type: "self-pause-state", ...INITIAL_SELF_PAUSE_STATE, handled: 0 });
    const r = yield* setup([crashed(1), { ...crashed(1), events: [announced] }, {}]);
    yield* r.intake.send({ type: "self-pause", paused: true });
    yield* TestClock.adjust(1);
    yield* waitFor(() => r.events.length === 1, "送り直した回が起動したときの状態");
    yield* TestClock.adjust(1);
    yield* waitFor(() => r.transitions.filter((transition) => transition.kind === "connected").length === 3, "二度目の再接続の通知");
    expect(r.fake.sentPauses).toEqual([{ attempt: 0, paused: true, seq: 1 }, { attempt: 1, paused: true, seq: 1 }, { attempt: 2, paused: true, seq: 1 }]);
    yield* r.intake.stop;
    yield* r.running.end;
  }));

  it.effect.each(["running", "gaveUp", "aborted"] as const)("resumeのreachedは%sを返す", (expected) => Effect.gen(function* () {
    const r = yield* setup([crashed(1), { connect: false }, { connect: false },
      ...(expected === "running" ? [{}] : expected === "aborted" ? [{ hold: true }] : Array.from({ length: 3 }, () => ({ connect: false, stderrTail: ["再開の最後"] }))),
    ]);
    yield* TestClock.adjust(10);
    yield* r.running.end;
    const resumed = yield* r.run("resume");
    if (expected === "aborted") yield* r.intake.stop;
    yield* TestClock.adjust(10);
    expect(yield* resumed.reached).toEqual(expected === "gaveUp" ? { kind: "gaveUp", stderrTail: ["再開の最後"] } : { kind: expected });
    if (expected === "running") yield* r.intake.stop;
    yield* resumed.end;
  }));

  it.effect.each([
    [MAX_CONSECUTIVE_FAILURES, 1, "connection-failures"],
    [MAX_CONFIGURATION_CHANGES + 1, 75, "configuration-changes-before-connect"],
  ] as const)("resumeの後、つながらないまま60秒より長く動いて終わる回が続いても、%i回目で諦めてreachedを決める（コード%i）", ([attempts, code, reason]) => Effect.gen(function* () {
    const neverConnects = { connect: false, failAfterMs: RESTART_WINDOW_MS + 1, launchExit: { code, signal: null }, stderrTail: ["再開の最後"] };
    const r = yield* setup([crashed(1), { connect: false }, { connect: false }, neverConnects]);
    yield* TestClock.adjust(10);
    yield* r.running.end;
    const resumed = yield* r.run("resume");
    for (let launched = 1; launched <= attempts; launched++) {
      yield* waitFor(() => r.fake.calls.length === 3 + launched, `再開の ${launched} 回目の起動`);
      yield* TestClock.adjust(RESTART_WINDOW_MS + 1);
    }
    yield* waitFor(() => r.logs.filter((line) => line.type === "intake-gave-up").length === 2, "再開の後に諦めた");
    expect(yield* resumed.reached).toEqual({ kind: "gaveUp", stderrTail: ["再開の最後"] });
    expect(yield* resumed.end).toMatchObject({ kind: "gaveUp", last: { exit: { code, signal: null } } });
    expect(r.fake.calls).toHaveLength(3 + attempts);
    expect(r.logs.at(-1)).toEqual({ type: "intake-gave-up", reason });
  }));

  it.effect("resumeで構成変化を数え直し、ログのtriggerは最初の成功だけresumeになる", () => Effect.gen(function* () {
    const r = yield* setup([...Array.from({ length: 11 }, () => crashed(1, 75)), ...Array.from({ length: 10 }, () => crashed(1, 75)), {}]);
    yield* TestClock.adjust(11);
    yield* r.running.end;
    const resumed = yield* r.run("resume");
    expect(yield* resumed.reached).toEqual({ kind: "running" });
    yield* TestClock.adjust(10);
    expect(r.fake.calls).toHaveLength(22);
    expect(r.logs.filter((line) => line.type === "intake-restarted").slice(-11)).toEqual([
      { type: "intake-restarted", trigger: "resume" }, ...Array.from({ length: 10 }, () => ({ type: "intake-restarted", trigger: "auto" })),
    ]);
    yield* r.intake.stop;
    yield* resumed.end;
  }));

  it.effect("resumeで連続失敗を数え直し、再開した回の短い終了の後も起動できる", () => Effect.gen(function* () {
    const r = yield* setup([crashed(1), { connect: false }, { connect: false }, crashed(1), {}]);
    yield* TestClock.adjust(10);
    yield* r.running.end;
    const resumed = yield* r.run("resume");
    expect(yield* resumed.reached).toEqual({ kind: "running" });
    yield* TestClock.adjust(1);
    expect(r.fake.calls).toHaveLength(5);
    yield* r.intake.stop;
    yield* resumed.end;
  }));

  it.effect("項目の壊れた既知typeは読み飛ばしの文面で一行記録し、後続の発言を処理する", () => Effect.gen(function* () {
    const r = yield* setup([{ events: [JSON.stringify(remark)] }]);
    yield* waitFor(() => r.events.length === 1, "最初の発言");
    r.fake.send(0, { ...remark, track: "司会" });
    r.fake.send(0, { ...remark, start: 1, end: 2 });
    yield* waitFor(() => r.events.length === 2, "壊れた既知type後の発言");
    expect((yield* TestConsole.errorLines).map(String)).toEqual([expect.stringContaining("ヘルパーのイベントを読み飛ばしました:")]);
    yield* r.intake.stop;
    yield* r.running.end;
    expect(r.events).toEqual([remark, { ...remark, start: 1, end: 2 }]);
  }));

  it.effect("既知typeのルートオブジェクトを一回適用する", () => Effect.gen(function* () {
    const r = yield* setup([{ events: [JSON.stringify(remark)] }]);
    yield* waitFor(() => r.events.length === 1, "remarkの適用");
    yield* r.intake.stop;
    yield* r.running.end;
    expect(r.events).toEqual([remark]);
  }));

  it.effect("非対象の行や壊れたJSONは適用せず、フェンス間の有効なJSON行は処理する", () => Effect.gen(function* () {
    const r = yield* setup([{ events: [
      '{"type":"heartbeat","text":"remark"}', '{"payload":{"type":"remark"}}', '{"type":"remark"',
      '"remark"', '[]', '```json', JSON.stringify(remark), '```', '~~~json', '// comment', '~~~', JSON.stringify({ ...remark, start: 1, end: 2 }),
    ] }]);
    yield* waitFor(() => r.events.length === 2, "後続の有効なイベント");
    yield* r.intake.stop;
    yield* r.running.end;
    expect(r.events).toEqual([remark, { ...remark, start: 1, end: 2 }]);
  }));

  it.effect("applyのdefectを解読失敗と区別して記録し、後続のイベントを処理する", () => Effect.gen(function* () {
    const r = yield* setup([{ events: [JSON.stringify(remark), JSON.stringify({ ...remark, start: 1, end: 2 })] }], {
      apply: (event) => event.type === "remark" && event.start === 0 ? Effect.die(new Error("受け渡し失敗")) : Effect.void,
    });
    yield* waitFor(() => r.events.length === 2, "defect後のイベント");
    yield* r.intake.stop;
    yield* r.running.end;
    expect(yield* TestConsole.errorLines).toEqual(["ヘルパーのイベントの処理に失敗しました: 受け渡し失敗"]);
  }));
});
