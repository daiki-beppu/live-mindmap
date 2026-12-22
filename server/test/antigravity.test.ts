import { tmpdir } from "node:os";
import { describe, expect, it } from "@effect/vitest";
import {
  Cause,
  Context,
  Deferred,
  Effect,
  Exit,
  Layer,
  PlatformError,
  Queue,
  Result,
  Scope,
  Sink,
  Stream,
} from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import { AntigravityBinary, prepareAntigravity } from "../src/antigravity.ts";
import { DiffUpdater, applyOps, emptyMap, type DiffInput, type MeetingMap, type Remark, type Snapshot } from "../src/core/index.ts";
import { plainArgs } from "./fixtures/fakeSpawner.ts";

type AntigravityModel = {
  readonly name: string;
  readonly route: "antigravity";
  readonly model: string;
  readonly effort?: "low" | "medium" | "high" | "xhigh" | "max";
  readonly local: false;
};

type FakeProc = {
  readonly index: number;
  readonly command: ChildProcess.StandardCommand;
  readonly args: readonly string[];
  readonly cwd: string | undefined;
  readonly turns: string[];
  closed: boolean;
  readonly emit: (line: string) => Effect.Effect<void>;
  readonly emitStderr: (line: string) => Effect.Effect<void>;
  readonly endStdout: () => Effect.Effect<void>;
  readonly finish: (code: number) => Effect.Effect<void>;
};

type SpawnScript =
  | { readonly spawnFailure: "NotFound" }
  | {
    readonly init?: string | null;
    readonly initStderr?: string;
    readonly exitImmediately?: number;
    readonly onTurn?: (content: string, turnIndex: number, proc: FakeProc) => Effect.Effect<void>;
  };

const defaultModel: AntigravityModel = {
  name: "agy-neon",
  route: "antigravity",
  model: "gemini-4-neon-medium",
  local: false,
};

const remark = (id: string, text: string): Remark => ({ id, track: "相手", start: 0, end: 5, text });

const diffInput = (
  map: MeetingMap,
  fresh: readonly Remark[],
  criteria?: readonly string[],
): DiffInput => ({
  map,
  recent: [],
  fresh: [...fresh],
  ...(criteria === undefined ? {} : { criteria }),
});

const initLine = (model = "gemini-4-neon-medium") =>
  JSON.stringify({ event: "init", conversation_id: "conv-1", init: { model } });

const resultLine = (fields: Record<string, unknown>) =>
  JSON.stringify({ event: "result", result: { status: "SUCCESS", ...fields } });

const scriptedSpawner = (scripts: readonly SpawnScript[]) => {
  const spawned: FakeProc[] = [];
  let cursor = 0;

  const layer = Layer.succeed(
    ChildProcessSpawner.ChildProcessSpawner,
    ChildProcessSpawner.make((command) => Effect.gen(function* () {
      if (!ChildProcess.isStandardCommand(command)) return yield* Effect.die("単一コマンドのみ対応");
      const script = scripts[Math.min(cursor, scripts.length - 1)] ?? {};
      cursor++;
      if ("spawnFailure" in script) {
        return yield* PlatformError.systemError({
          _tag: script.spawnFailure,
          module: "ChildProcessSpawner",
          method: "spawn",
        });
      }
      const stdoutQueue = yield* Queue.unbounded<string, Cause.Done>();
      const stderrQueue = yield* Queue.unbounded<string, Cause.Done>();
      const exited = yield* Deferred.make<ChildProcessSpawner.ExitCode>();
      let stdinBuffer = "";

      const proc: FakeProc = {
        index: spawned.length,
        command,
        args: plainArgs(command),
        cwd: command.options.cwd,
        turns: [],
        closed: false,
        emit: (line) => Queue.offer(stdoutQueue, `${line}\n`).pipe(Effect.asVoid),
        emitStderr: (line) => Queue.offer(stderrQueue, `${line}\n`).pipe(Effect.asVoid),
        endStdout: () => Queue.end(stdoutQueue).pipe(Effect.asVoid),
        finish: (code) => Effect.gen(function* () {
          yield* Queue.end(stdoutQueue);
          yield* Queue.end(stderrQueue);
          yield* Deferred.succeed(exited, ChildProcessSpawner.ExitCode(code));
        }),
      };
      spawned.push(proc);

      if (script.initStderr !== undefined) yield* proc.emitStderr(script.initStderr);
      if (script.init === undefined) yield* proc.emit(initLine());
      else if (script.init !== null) yield* proc.emit(script.init);
      if (script.exitImmediately !== undefined) yield* proc.finish(script.exitImmediately);

      yield* Effect.addFinalizer(() => Effect.gen(function* () {
        proc.closed = true;
        yield* proc.finish(0);
      }));

      const decoder = new TextDecoder();
      const stdin = Sink.forEach((chunk: Uint8Array) => Effect.gen(function* () {
        stdinBuffer += decoder.decode(chunk, { stream: true });
        for (;;) {
          const nl = stdinBuffer.indexOf("\n");
          if (nl < 0) break;
          const raw = stdinBuffer.slice(0, nl).trim();
          stdinBuffer = stdinBuffer.slice(nl + 1);
          if (!raw) continue;
          const parsed = JSON.parse(raw) as { event: string; message: { content: string } };
          proc.turns.push(parsed.message.content);
          if (script.onTurn) yield* script.onTurn(parsed.message.content, proc.turns.length, proc);
        }
      }));

      return ChildProcessSpawner.makeHandle({
        pid: ChildProcessSpawner.ProcessId(5000 + proc.index),
        exitCode: Deferred.await(exited),
        exitStatus: Effect.map(Deferred.await(exited), (code) => ({ _tag: "Exited" as const, code })),
        isRunning: Effect.map(Deferred.isDone(exited), (done) => !done),
        kill: () => proc.finish(0),
        stdin,
        stdout: Stream.fromQueue(stdoutQueue).pipe(Stream.encodeText),
        stderr: Stream.fromQueue(stderrQueue).pipe(Stream.encodeText),
        all: Stream.empty,
        getInputFd: () => Sink.drain,
        getOutputFd: () => Stream.empty,
        unref: Effect.succeed(Effect.void),
      });
    })),
  );

  return { layer, spawned };
};

describe("Antigravity CLI ルート", () => {
  it.effect("起動引数に model・effort・stream-json と tmpdir cwd を渡し、--dangerously-skip-permissions を付けない", () => Effect.gen(function* () {
    const fake = scriptedSpawner([{}, {}]);
    yield* prepareAntigravity(defaultModel).pipe(Effect.provide(fake.layer));
    yield* prepareAntigravity({ ...defaultModel, model: "gemini-4-carbon-medium", effort: "low" }).pipe(Effect.provide(fake.layer));

    expect(fake.spawned).toHaveLength(2);
    expect(fake.spawned[0]!.command.command).toBe("agy");
    expect(fake.spawned[0]!.cwd).toBe(tmpdir());
    expect(fake.spawned[0]!.args).toEqual([
      "--model", "gemini-4-neon-medium",
      "--disable-slash-commands",
      "--input-format", "stream-json",
      "--output-format", "stream-json",
    ]);
    expect(fake.spawned[0]!.args).not.toContain("--dangerously-skip-permissions");
    expect(fake.spawned[1]!.args).toEqual([
      "--model", "gemini-4-carbon",
      "--effort", "low",
      "--disable-slash-commands",
      "--input-format", "stream-json",
      "--output-format", "stream-json",
    ]);
  }));

  it.effect("バイナリ不在・初期化 ERROR・早期 EOF は UpdaterUnavailable で失敗しプロセスを閉じる", () => Effect.gen(function* () {
    const missing = scriptedSpawner([{ spawnFailure: "NotFound" }]);
    const r1 = yield* Effect.result(
      prepareAntigravity(defaultModel).pipe(
        Effect.provide(missing.layer),
        Effect.provideService(AntigravityBinary, "missing-agy"),
      ),
    );
    expect(Result.isFailure(r1)).toBe(true);
    if (Result.isFailure(r1)) {
      expect(r1.failure._tag).toBe("UpdaterUnavailable");
      expect(r1.failure.message).toContain("missing-agy");
    }

    const errored = scriptedSpawner([{
      init: JSON.stringify({ event: "result", result: { status: "ERROR", error: "unknown model" } }),
      exitImmediately: 0,
    }]);
    const r2 = yield* Effect.result(prepareAntigravity(defaultModel).pipe(Effect.provide(errored.layer)));
    expect(Result.isFailure(r2)).toBe(true);
    if (Result.isFailure(r2)) expect(r2.failure.message).toContain("unknown model");
    expect(errored.spawned[0]!.closed).toBe(true);

    const eof = scriptedSpawner([{ init: null, initStderr: "auth required", exitImmediately: 1 }]);
    const r3 = yield* Effect.result(prepareAntigravity(defaultModel).pipe(Effect.provide(eof.layer)));
    expect(Result.isFailure(r3)).toBe(true);
    if (Result.isFailure(r3)) expect(r3.failure.message).toContain("auth required");
    expect(eof.spawned[0]!.closed).toBe(true);
  }));

  it.effect("事前起動プロセスを Turn 1（判断軸ありでも）で再利用し、Layer.fresh の 2 回目は新規起動する", () => Effect.gen(function* () {
    const fake = scriptedSpawner([
      {
        onTurn: (_content, _turn, proc) =>
          proc.emit(resultLine({ response: JSON.stringify({ ops: [{ op: "noop", reason: "ok" }] }) })),
      },
      {
        onTurn: (_content, _turn, proc) =>
          proc.emit(resultLine({ response: JSON.stringify({ ops: [{ op: "noop", reason: "fresh" }] }) })),
      },
    ]);
    const layer = yield* prepareAntigravity(defaultModel).pipe(Effect.provide(fake.layer));
    expect(fake.spawned).toHaveLength(1);

    const first = yield* Effect.gen(function* () {
      const updater = yield* DiffUpdater;
      return yield* updater.update(diffInput(emptyMap("定例"), [remark("r1", "テスト")], ["コスト"]));
    }).pipe(Effect.provide(Layer.fresh(layer)));
    expect(first.ops).toEqual([{ op: "noop", reason: "ok" }]);
    expect(fake.spawned).toHaveLength(1);
    expect(fake.spawned[0]!.closed).toBe(true);

    const second = yield* Effect.gen(function* () {
      const updater = yield* DiffUpdater;
      return yield* updater.update(diffInput(emptyMap("定例"), [remark("r1", "テスト")]));
    }).pipe(Effect.provide(Layer.fresh(layer)));
    expect(second.ops).toEqual([{ op: "noop", reason: "fresh" }]);
    expect(fake.spawned).toHaveLength(2);
  }));

  it.effect("Turn 1 は全マップ・Turn 2 は差分プロンプトを送り、コードフェンス JSON と累計 usage の差分を扱う", () => Effect.gen(function* () {
    const fake = scriptedSpawner([{
      init: initLine("gemini-4-neon-resolved"),
      onTurn: (_content, turn, proc) => {
        if (turn === 1) {
          return proc.emit(resultLine({
            response: "```json\n" + JSON.stringify({
              ops: [{ op: "add", ref: "a1", parent: "root", kind: "議題", text: "採用計画", evidence: ["r1"] }],
            }) + "\n```",
            usage: { input_tokens: 1000, cache_read_tokens: 200, output_tokens: 150, thinking_tokens: 50, total_tokens: 1150 },
          }));
        }
        return proc.emit(resultLine({
          response: JSON.stringify({ ops: [{ op: "noop", reason: "相づち" }] }),
          usage: { input_tokens: 2400, cache_read_tokens: 900, output_tokens: 350, thinking_tokens: 120, total_tokens: 2750 },
        }));
      },
    }]);

    const layer = yield* prepareAntigravity(defaultModel).pipe(Effect.provide(fake.layer));
    const updater = Context.get(yield* Layer.build(layer), DiffUpdater);

    const map1 = emptyMap("定例");
    const r1 = yield* updater.update(diffInput(map1, [remark("r1", "採用計画を話します")]));
    expect(r1.ops).toEqual([{ op: "add", ref: "a1", parent: "root", kind: "議題", text: "採用計画", evidence: ["r1"] }]);
    expect(r1.usage).toEqual({ input: 1000, cacheWrite: 0, cacheRead: 200, output: 150, model: "gemini-4-neon-resolved" });

    const map2 = applyOps(map1, r1.ops, new Set(["r1"]), { round: 1, at: 1 }, new Map()).map;
    const r2 = yield* updater.update(diffInput(map2, [remark("r2", "はい")]));
    expect(r2.ops).toEqual([{ op: "noop", reason: "相づち" }]);
    expect(r2.usage).toEqual({ input: 1400, cacheWrite: 0, cacheRead: 700, output: 200, model: "gemini-4-neon-resolved" });

    expect(fake.spawned).toHaveLength(1);
    expect(fake.spawned[0]!.turns[0]).toContain("## 現在のマップ");
    expect(fake.spawned[0]!.turns[0]).toContain("ツールは一切使わないでください");
    expect(fake.spawned[0]!.turns[1]).toContain("## 前回からのマップの変更");
    expect(fake.spawned[0]!.turns[1]).not.toContain("## 現在のマップ");
  }));

  it.effect("criteria なしでは PlainDiffOperations が criteria 付き操作を拒み、criteria ありでは受理する", () => Effect.gen(function* () {
    const opWithCriteria = { op: "add", ref: "a1", parent: "root", kind: "論点", text: "選定", evidence: ["r1"], criteria: ["コスト"] };
    const fake = scriptedSpawner([
      { onTurn: (_c, _t, proc) => proc.emit(resultLine({ response: JSON.stringify({ ops: [opWithCriteria] }) })) },
      { onTurn: (_c, _t, proc) => proc.emit(resultLine({ response: JSON.stringify({ ops: [opWithCriteria] }) })) },
    ]);
    const layer = yield* prepareAntigravity(defaultModel).pipe(Effect.provide(fake.layer));
    const updater = Context.get(yield* Layer.build(layer), DiffUpdater);

    const rejected = yield* Effect.result(updater.update(diffInput(emptyMap("定例"), [remark("r1", "選定")])));
    expect(Result.isFailure(rejected)).toBe(true);
    expect(fake.spawned[0]!.closed).toBe(true);

    const accepted = yield* updater.update(diffInput(emptyMap("定例"), [remark("r1", "選定")], ["コスト"]));
    expect(accepted.ops).toEqual([opWithCriteria]);
    expect(fake.spawned).toHaveLength(2);
  }));

  it.effect("14 回の呼び出し後に新しいプロセスへ切り替え、累計 usage をリセットする", () => Effect.gen(function* () {
    const fake = scriptedSpawner([
      {
        onTurn: (_c, turn, proc) => proc.emit(resultLine({
          response: JSON.stringify({ ops: [{ op: "noop", reason: `t${turn}` }] }),
          usage: { input_tokens: turn * 100, cache_read_tokens: 0, output_tokens: turn * 10 },
        })),
      },
      {
        onTurn: (_c, turn, proc) => proc.emit(resultLine({
          response: JSON.stringify({ ops: [{ op: "noop", reason: `renewed-${turn}` }] }),
          usage: { input_tokens: 50, cache_read_tokens: 0, output_tokens: 5 },
        })),
      },
    ]);
    const layer = yield* prepareAntigravity(defaultModel).pipe(Effect.provide(fake.layer));
    const updater = Context.get(yield* Layer.build(layer), DiffUpdater);

    for (let i = 1; i <= 14; i++) {
      const r = yield* updater.update(diffInput(emptyMap("定例"), [remark(`r${i}`, `発言${i}`)]));
      expect(r.usage).toEqual({ input: 100, cacheWrite: 0, cacheRead: 0, output: 10, model: "gemini-4-neon-medium" });
    }
    expect(fake.spawned).toHaveLength(1);

    const renewed = yield* updater.update(diffInput(emptyMap("定例"), [remark("r15", "発言15")]));
    expect(fake.spawned).toHaveLength(2);
    expect(fake.spawned[0]!.closed).toBe(true);
    expect(renewed.ops).toEqual([{ op: "noop", reason: "renewed-1" }]);
    expect(renewed.usage).toEqual({ input: 50, cacheWrite: 0, cacheRead: 0, output: 5, model: "gemini-4-neon-medium" });
  }));

  it.effect("待機中の終了から復帰し、利用上限エラーは DiffUpdatePaused を返してプロセスを破棄する", () => Effect.gen(function* () {
    const fake = scriptedSpawner([
      { onTurn: (_c, _t, proc) => proc.emit(resultLine({ response: JSON.stringify({ ops: [{ op: "noop", reason: "1" }] }) })) },
      { onTurn: (_c, _t, proc) => proc.emit(JSON.stringify({ event: "result", result: { status: "ERROR", error: "429 RESOURCE_EXHAUSTED quota exceeded" } })) },
      { onTurn: (_c, _t, proc) => proc.emit(resultLine({ response: JSON.stringify({ ops: [{ op: "noop", reason: "recovered" }] }) })) },
    ]);
    const layer = yield* prepareAntigravity(defaultModel).pipe(Effect.provide(fake.layer));
    const updater = Context.get(yield* Layer.build(layer), DiffUpdater);

    yield* updater.update(diffInput(emptyMap("定例"), [remark("r1", "1")]));
    yield* fake.spawned[0]!.finish(1);

    const paused = yield* Effect.result(updater.update(diffInput(emptyMap("定例"), [remark("r2", "2")])));
    expect(Result.isFailure(paused)).toBe(true);
    if (Result.isFailure(paused)) {
      expect(paused.failure).toMatchObject({ _tag: "DiffUpdatePaused", reason: "Antigravity の利用上限" });
    }
    expect(fake.spawned).toHaveLength(2);
    expect(fake.spawned[1]!.closed).toBe(true);

    const recovered = yield* updater.update(diffInput(emptyMap("定例"), [remark("r3", "3")]));
    expect(recovered.ops).toEqual([{ op: "noop", reason: "recovered" }]);
    expect(fake.spawned).toHaveLength(3);
  }));

  it.effect("katakana は空配列で起動せず、語があるときは単発プロセスで読みを取得して閉じる", () => Effect.gen(function* () {
    const fake = scriptedSpawner([
      {},
      {
        onTurn: (_c, _t, proc) => proc.emit(resultLine({
          response: JSON.stringify({ readings: [{ word: "Foldkit", katakana: "フォールドキット" }] }),
          usage: { input_tokens: 100, cache_read_tokens: 40, output_tokens: 20 },
        })),
      },
    ]);
    const layer = yield* prepareAntigravity(defaultModel).pipe(Effect.provide(fake.layer));
    const updater = Context.get(yield* Layer.build(layer), DiffUpdater);

    expect(yield* updater.katakana!([])).toEqual([]);
    expect(fake.spawned).toHaveLength(1);

    const readings = yield* updater.katakana!(["Foldkit"]);
    expect([...readings]).toEqual([{ surface: "Foldkit", katakana: "フォールドキット" }]);
    expect(readings.usage).toEqual({ input: 100, cacheWrite: 0, cacheRead: 40, output: 20, model: "gemini-4-neon-medium" });
    expect(fake.spawned).toHaveLength(2);
    expect(fake.spawned[1]!.closed).toBe(true);
  }));

  it.effect("reframe は単発プロセスで観点とマップを送り、アウトラインを返して閉じる", () => Effect.gen(function* () {
    const answer = { title: "派ごとの整理", lines: [{ indent: 0, text: "A 派" }, { indent: 1, text: "利点" }, { indent: 1, text: "欠点" }] };
    const fake = scriptedSpawner([
      {},
      { onTurn: (_c, _t, proc) => proc.emit(resultLine({ response: JSON.stringify(answer) })) },
    ]);
    const layer = yield* prepareAntigravity(defaultModel).pipe(Effect.provide(fake.layer));
    const updater = Context.get(yield* Layer.build(layer), DiffUpdater);
    const snapshot: Snapshot = {
      nodes: [
        { id: "root", parent: null, kind: "会議", text: "技術選定", evidence: [] },
        { id: "n1", parent: "root", kind: "議題", text: "フロントエンドの技術", evidence: [] },
      ],
      round: 1,
      changes: [],
      remarks: [],
    };

    expect(yield* updater.reframe!({ instruction: "派ごとに、利点と欠点を並べて", snapshot })).toEqual(answer);
    expect(fake.spawned).toHaveLength(2);
    expect(fake.spawned[1]!.closed).toBe(true);
    expect(fake.spawned[1]!.turns[0]).toContain("元のマップを変更せず");
    expect(fake.spawned[1]!.turns[0]).toContain("派ごとに、利点と欠点を並べて");
    expect(fake.spawned[1]!.turns[0]).toContain("フロントエンドの技術");
  }));

  it.effect("Scope を閉じた後の update は欠陥として落ち、事前起動プロセスも閉じる", () => Effect.gen(function* () {
    const fake = scriptedSpawner([{}]);
    const scope = yield* Scope.make();
    const layer = yield* prepareAntigravity(defaultModel).pipe(Effect.provide(fake.layer), Scope.provide(scope));
    const updater = Context.get(yield* Layer.build(layer).pipe(Scope.provide(scope)), DiffUpdater);
    yield* Scope.close(scope, Exit.void);

    expect(fake.spawned[0]!.closed).toBe(true);
    const exit = yield* Effect.exit(updater.update(diffInput(emptyMap("定例"), [remark("r1", "閉じた後")])));
    expect(Exit.isFailure(exit)).toBe(true);
  }));
});
