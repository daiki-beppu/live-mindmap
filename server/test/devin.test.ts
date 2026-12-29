import { tmpdir } from "node:os";
import { makeDevinJudge } from "../bench/devinJudge.ts";
import { describe, expect, it } from "@effect/vitest";
import {
  Cause,
  Context,
  Deferred,
  Effect,
  Exit,
  Fiber,
  Layer,
  PlatformError,
  Queue,
  Result,
  Scope,
  Sink,
  Stream,
} from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import { DevinBinary, prepareDevin } from "../src/devin.ts";
import { DiffUpdater, applyOps, emptyMap, type DiffInput, type MeetingMap, type Remark, type Snapshot } from "../src/core/index.ts";
import { plainArgs } from "./fixtures/fakeSpawner.ts";

type DevinModel = {
  readonly name: string;
  readonly route: "devin";
  readonly model: string;
  readonly local: false;
  readonly stateless?: boolean;
};

type FakeProc = {
  readonly index: number;
  readonly command: ChildProcess.StandardCommand;
  readonly args: readonly string[];
  readonly cwd: string | undefined;
  readonly messages: ReadonlyArray<Record<string, unknown>>;
  closed: boolean;
  readonly emit: (line: string) => Effect.Effect<void>;
  readonly emitStderr: (line: string) => Effect.Effect<void>;
  readonly endStdout: () => Effect.Effect<void>;
  readonly finish: (code: number) => Effect.Effect<void>;
};

type AcpScript = {
  readonly kind: "acp";
  readonly sessionId?: string;
  readonly rejectMode?: boolean;
  readonly onPrompt?: (content: string, turnIndex: number, proc: FakeProc, id: number) => Effect.Effect<void>;
};

type SpawnScript =
  | { readonly kind: "models"; readonly code?: number; readonly stdout?: string; readonly stderr?: string }
  | AcpScript
  | { readonly spawnFailure: "NotFound" };

const defaultModel: DevinModel = {
  name: "devin-swe",
  route: "devin",
  model: "swe",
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

const responseLine = (id: number, result: unknown) =>
  JSON.stringify({ jsonrpc: "2.0", id, result });

const errorLine = (id: number, message: string) =>
  JSON.stringify({ jsonrpc: "2.0", id, error: { code: -32000, message } });

const chunkLine = (sessionId: string, text: string) =>
  JSON.stringify({
    jsonrpc: "2.0",
    method: "session/update",
    params: { sessionId, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text } } },
  });

type AcpMessage = Record<string, unknown> & { id?: number; method?: string; params?: Record<string, unknown> };

const respondPrompt = Effect.fnUntraced(function* (
  script: AcpScript,
  proc: FakeProc,
  messages: ReadonlyArray<AcpMessage>,
  parsed: AcpMessage,
) {
  const blocks = parsed.params?.prompt as Array<{ type: string; text: string }>;
  const sessionId = String(parsed.params?.sessionId ?? script.sessionId ?? `session-${proc.index}`);
  const turn = messages.filter((message) => message.method === "session/prompt").length;
  if (script.onPrompt) {
    yield* script.onPrompt(blocks[0]!.text, turn, proc, parsed.id!);
    return;
  }
  yield* proc.emit(chunkLine(sessionId, JSON.stringify({ ops: [{ op: "noop", reason: "ok" }] })));
  yield* proc.emit(responseLine(parsed.id!, { stopReason: "end_turn" }));
});

const respondAcpMessage = Effect.fnUntraced(function* (
  script: AcpScript,
  proc: FakeProc,
  messages: Array<AcpMessage>,
  raw: string,
) {
  const parsed = JSON.parse(raw) as AcpMessage;
  messages.push(parsed);
  if (parsed.method === "initialize") {
    yield* proc.emit(responseLine(parsed.id!, { protocolVersion: 1, agentInfo: { name: "devin", version: "test" } }));
    return;
  }
  if (parsed.method === "session/new") {
    yield* proc.emit(responseLine(parsed.id!, { sessionId: script.sessionId ?? `session-${proc.index}` }));
    return;
  }
  if (parsed.method === "session/set_mode" && script.rejectMode) {
    yield* proc.emit(errorLine(parsed.id!, "mode unavailable"));
    return;
  }
  if (parsed.method === "session/set_mode" || parsed.method === "session/delete") {
    yield* proc.emit(responseLine(parsed.id!, {}));
    return;
  }
  if (parsed.method === "session/prompt") yield* respondPrompt(script, proc, messages, parsed);
});

const scriptedSpawner = (scripts: readonly SpawnScript[]) => {
  const spawned: FakeProc[] = [];
  let cursor = 0;

  const layer = Layer.succeed(
    ChildProcessSpawner.ChildProcessSpawner,
    ChildProcessSpawner.make((command) => Effect.gen(function* () {
      if (!ChildProcess.isStandardCommand(command)) return yield* Effect.die("単一コマンドのみ対応");
      const script = scripts[Math.min(cursor, scripts.length - 1)] ?? { kind: "models", code: 0, stdout: "{}" };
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
      const messages: Array<Record<string, unknown>> = [];

      const proc: FakeProc = {
        index: spawned.length,
        command,
        args: plainArgs(command),
        cwd: command.options.cwd,
        messages,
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

      yield* Effect.addFinalizer(() => Effect.gen(function* () {
        proc.closed = true;
        yield* proc.finish(0);
      }));

      if (script.kind === "models") {
        if (script.stdout !== undefined) yield* proc.emit(script.stdout);
        if (script.stderr !== undefined) yield* proc.emitStderr(script.stderr);
        yield* proc.finish(script.code ?? 0);
      }

      const decoder = new TextDecoder();
      const stdin = Sink.forEach((chunk: Uint8Array) => Effect.gen(function* () {
        if (script.kind !== "acp") return;
        stdinBuffer += decoder.decode(chunk, { stream: true });
        for (;;) {
          const nl = stdinBuffer.indexOf("\n");
          if (nl < 0) break;
          const raw = stdinBuffer.slice(0, nl).trim();
          stdinBuffer = stdinBuffer.slice(nl + 1);
          if (raw) yield* respondAcpMessage(script, proc, messages, raw);
        }
      }));

      return ChildProcessSpawner.makeHandle({
        pid: ChildProcessSpawner.ProcessId(6000 + proc.index),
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

const okModels = { kind: "models", code: 0, stdout: "{\"models\":[]}" } as const;

describe("Devin CLI ルート", () => {

  it.effect("bench 判定は probe の後に独立した ACP セッションへ prompt を送り、生テキストを返す", () => Effect.gen(function* () {
    const fake = scriptedSpawner([okModels, {
      kind: "acp",
      onPrompt: (content, _turn, proc, id) => Effect.gen(function* () {
        expect(content).toBe("判定して");
        yield* proc.emit(chunkLine(`session-${proc.index}`, '["要る"]'));
        yield* proc.emit(responseLine(id, { stopReason: "end_turn" }));
      }),
    }]);
    const judge = yield* makeDevinJudge("swe").pipe(Effect.provide(fake.layer));
    const out = yield* judge("判定して").pipe(Effect.provide(fake.layer));

    expect(out).toBe('["要る"]');
    expect(fake.spawned).toHaveLength(2);
    expect(fake.spawned[1]!.args).toContain("--model");
    expect(fake.spawned[1]!.args.at(-1)).toBe("swe");
    expect(fake.spawned[1]!.messages.map((message) => message.method)).toEqual([
      "initialize", "session/new", "session/set_mode", "session/prompt", "session/delete",
    ]);
    expect(fake.spawned[1]!.closed).toBe(true);
  }));

  it.effect("bench 判定の ACP 応答が不正でも診断に本文を含めない", () => Effect.gen(function* () {
    const fake = scriptedSpawner([okModels, {
      kind: "acp",
      onPrompt: (content, _turn, proc, id) => proc.emit(responseLine(id, { stopReason: [content] })),
    }]);
    const judge = yield* makeDevinJudge("swe").pipe(Effect.provide(fake.layer));
    const failure = yield* judge("private-text").pipe(Effect.provide(fake.layer), Effect.flip);

    expect(failure.message).toContain("応答が不正");
    expect(failure.message).not.toContain("private-text");
    expect(fake.spawned[1]!.closed).toBe(true);
  }));

  it.effect("起動前に models list で認証を確かめ、ACP はツール拒否の一時設定で in-process に起動する", () => Effect.gen(function* () {
    const fake = scriptedSpawner([okModels, { kind: "acp" }]);
    yield* prepareDevin(defaultModel).pipe(Effect.provide(fake.layer));

    expect(fake.spawned).toHaveLength(2);
    expect(fake.spawned[0]!.args.slice(2)).toEqual(["models", "list", "--format", "json", "--process-model", "in-process"]);
    expect(fake.spawned[0]!.args[0]).toBe("--config");
    expect(fake.spawned[1]!.command.command).toBe("devin");
    expect(fake.spawned[1]!.cwd).toMatch(/live-mindmap-devin-/);
    expect(fake.spawned[1]!.args).toEqual([
      "--config", `${fake.spawned[1]!.cwd}/config.json`,
      "acp",
      "--process-model", "in-process",
      "--model", "swe",
    ]);
    expect(fake.spawned[1]!.args).not.toContain("--agent-type");
    expect(fake.spawned[1]!.args).not.toContain("--permission-mode");
    expect(fake.spawned[1]!.args).not.toContain("dangerous");
    expect(fake.spawned[1]!.command.options).toMatchObject({
      extendEnv: true,
      env: {
        HOME: `${fake.spawned[1]!.cwd}/home`,
        XDG_CONFIG_HOME: `${fake.spawned[1]!.cwd}/config-home`,
        XDG_DATA_HOME: `${fake.spawned[1]!.cwd}/data-home`,
        XDG_CACHE_HOME: `${fake.spawned[1]!.cwd}/cache-home`,
        TMPDIR: `${fake.spawned[1]!.cwd}/tmp`,
        ACP_BACKEND: undefined,
      },
    });
    expect(Object.hasOwn(fake.spawned[1]!.command.options.env ?? {}, "ACP_BACKEND")).toBe(true);
  }));

  it.effect("CLI 未導入と未認証は開始前に UpdaterUnavailable へする", () => Effect.gen(function* () {
    const missing = scriptedSpawner([{ spawnFailure: "NotFound" }]);
    const r1 = yield* Effect.result(
      prepareDevin(defaultModel).pipe(
        Effect.provide(missing.layer),
        Effect.provideService(DevinBinary, "missing-devin"),
      ),
    );
    expect(Result.isFailure(r1)).toBe(true);
    if (Result.isFailure(r1)) {
      expect(r1.failure._tag).toBe("UpdaterUnavailable");
      expect(r1.failure.message).toContain("missing-devin");
      expect(r1.failure.message).toContain("devin auth login");
    }

    const unauthenticated = scriptedSpawner([{ kind: "models", code: 1, stderr: "Error: Not logged in. Run `devin auth login` to authenticate." }]);
    const r2 = yield* Effect.result(prepareDevin(defaultModel).pipe(Effect.provide(unauthenticated.layer)));
    expect(Result.isFailure(r2)).toBe(true);
    if (Result.isFailure(r2)) {
      expect(r2.failure.message).toContain("ログインしていません");
      expect(r2.failure.message).toContain("devin auth login");
    }
    expect(unauthenticated.spawned).toHaveLength(1);
  }));

  it.effect("Ask モードへの切り替えに失敗しても作成済みセッションを削除する", () => Effect.gen(function* () {
    const fake = scriptedSpawner([okModels, { kind: "acp", rejectMode: true, sessionId: "created" }]);
    const result = yield* Effect.result(prepareDevin(defaultModel).pipe(Effect.provide(fake.layer)));
    expect(Result.isFailure(result)).toBe(true);
    expect(fake.spawned[1]!.messages.at(-1)).toMatchObject({
      method: "session/delete", params: { sessionId: "created" },
    });
    expect(fake.spawned[1]!.closed).toBe(true);
  }));

  it.effect("未知の stopReason に混ざった発言本文をエラーに出さない", () => Effect.gen(function* () {
    const fake = scriptedSpawner([okModels, {
      kind: "acp",
      onPrompt: (_, _turn, proc, id) => proc.emit(responseLine(id, { stopReason: "private-text" })),
    }]);
    const layer = yield* prepareDevin(defaultModel).pipe(Effect.provide(fake.layer));
    const updater = Context.get(yield* Layer.build(layer), DiffUpdater);
    const result = yield* Effect.result(updater.update(diffInput(emptyMap("定例"), [remark("r1", "private-text")])));
    expect(Result.isFailure(result)).toBe(true);
    if (Result.isFailure(result)) expect(result.failure.message).not.toContain("private-text");
  }));

  it.effect("差分更新は ACP session/prompt を送り、agent_message_chunk だけを JSON として読む", () => Effect.gen(function* () {
    const fake = scriptedSpawner([okModels, {
      kind: "acp",
      onPrompt: (content, turn, proc, id) => Effect.gen(function* () {
        const text = turn === 1
          ? JSON.stringify({ ops: [{ op: "add", ref: "a1", parent: "root", kind: "議題", text: "採用計画", evidence: ["r1"] }] })
          : JSON.stringify({ ops: [{ op: "noop", reason: "相づち" }] });
        yield* proc.emit(chunkLine("other-session", "unrelated"));
        yield* proc.emit(chunkLine(`session-${proc.index}`, "unrelated").replace("session/update", "custom/update"));
        yield* proc.emit(chunkLine(`session-${proc.index}`, text));
        yield* proc.emit(responseLine(id, {
          stopReason: "end_turn",
          ...(turn === 1 ? { usage: { totalTokens: 130, inputTokens: 110, outputTokens: 20, cachedWriteTokens: 10, cachedReadTokens: 50 } } : {}),
        }));
      }),
    }]);
    const layer = yield* prepareDevin(defaultModel).pipe(Effect.provide(fake.layer));
    const updater = Context.get(yield* Layer.build(layer), DiffUpdater);

    const map1 = emptyMap("定例");
    const r1 = yield* updater.update(diffInput(map1, [remark("r1", "採用計画を話します")]));
    expect(r1.ops).toEqual([{ op: "add", ref: "a1", parent: "root", kind: "議題", text: "採用計画", evidence: ["r1"] }]);
    expect(r1.usage).toEqual({ input: 50, cacheWrite: 10, cacheRead: 50, output: 20, model: "swe" });

    const map2 = applyOps(map1, r1.ops, new Set(["r1"]), { round: 1, at: 1 }, new Map()).map;
    const r2 = yield* updater.update(diffInput(map2, [remark("r2", "はい")]));
    expect(r2.ops).toEqual([{ op: "noop", reason: "相づち" }]);

    const acp = fake.spawned[1]!;
    const methods = acp.messages.map((message) => message.method);
    expect(methods).toEqual(["initialize", "session/new", "session/set_mode", "session/prompt", "session/prompt"]);
    expect(acp.messages[3]!.params).toMatchObject({ sessionId: `session-${acp.index}` });
    const firstPrompt = (acp.messages[3]!.params as { prompt: Array<{ text: string }> }).prompt[0]!.text;
    const secondPrompt = (acp.messages[4]!.params as { prompt: Array<{ text: string }> }).prompt[0]!.text;
    expect(firstPrompt).toContain("## 現在のマップ");
    expect(firstPrompt).toContain("ツールは一切使わないでください");
    expect(secondPrompt).toContain("## 前回からのマップの変更");
    expect(secondPrompt).not.toContain("## 現在のマップ");
  }));

  it.effect("ACP usage に cache の内訳が無いときは総入力だけを usage に付ける", () => Effect.gen(function* () {
    const fake = scriptedSpawner([okModels, {
      kind: "acp",
      onPrompt: (_content, _turn, proc, id) => Effect.gen(function* () {
        yield* proc.emit(chunkLine(`session-${proc.index}`, JSON.stringify({ ops: [{ op: "noop", reason: "ok" }] })));
        yield* proc.emit(responseLine(id, { stopReason: "end_turn", usage: { totalTokens: 120, inputTokens: 100, outputTokens: 20 } }));
      }),
    }]);
    const layer = yield* prepareDevin(defaultModel).pipe(Effect.provide(fake.layer));
    const updater = Context.get(yield* Layer.build(layer), DiffUpdater);

    const result = yield* updater.update(diffInput(emptyMap("定例"), [remark("r1", "はい")]));
    expect(result.usage).toEqual({ input: 100, output: 20, model: "swe" });
  }));

  it.effect("ACP usage に cache 合計が総入力を超えるときは総入力だけを usage に付ける", () => Effect.gen(function* () {
    const fake = scriptedSpawner([okModels, {
      kind: "acp",
      onPrompt: (_content, _turn, proc, id) => Effect.gen(function* () {
        yield* proc.emit(chunkLine(`session-${proc.index}`, JSON.stringify({ ops: [{ op: "noop", reason: "ok" }] })));
        yield* proc.emit(responseLine(id, { stopReason: "end_turn", usage: { totalTokens: 120, inputTokens: 100, outputTokens: 20, cachedWriteTokens: 70, cachedReadTokens: 50 } }));
      }),
    }]);
    const layer = yield* prepareDevin(defaultModel).pipe(Effect.provide(fake.layer));
    const updater = Context.get(yield* Layer.build(layer), DiffUpdater);

    const result = yield* updater.update(diffInput(emptyMap("定例"), [remark("r1", "はい")]));
    expect(result.usage).toEqual({ input: 100, output: 20, model: "swe" });
  }));

  it.effect("コードフェンスの JSON を読み、criteria なしでは criteria 付き操作を拒む", () => Effect.gen(function* () {
    const opWithCriteria = { op: "add", ref: "a1", parent: "root", kind: "論点", text: "選定", evidence: ["r1"], criteria: ["コスト"] };
    const fake = scriptedSpawner([okModels, {
      kind: "acp",
      onPrompt: (_content, _turn, proc, id) => Effect.gen(function* () {
        yield* proc.emit(chunkLine(`session-${proc.index}`, "```json\n" + JSON.stringify({ ops: [opWithCriteria] }) + "\n```"));
        yield* proc.emit(responseLine(id, { stopReason: "end_turn" }));
      }),
    }]);
    const layer = yield* prepareDevin(defaultModel).pipe(Effect.provide(fake.layer));
    const updater = Context.get(yield* Layer.build(layer), DiffUpdater);

    const rejected = yield* Effect.result(updater.update(diffInput(emptyMap("定例"), [remark("r1", "選定")])));
    expect(Result.isFailure(rejected)).toBe(true);

    const accepted = yield* updater.update(diffInput(emptyMap("定例"), [remark("r1", "選定")], ["コスト"]));
    expect(accepted.ops).toEqual([opWithCriteria]);
  }));

  it.effect("利用上限は DiffUpdatePaused、プロセスを閉じて次回は新しいプロセスで回復する", () => Effect.gen(function* () {
    const fake = scriptedSpawner([okModels, {
      kind: "acp",
      onPrompt: (_content, turn, proc, id) => Effect.gen(function* () {
        if (turn === 2) {
          yield* proc.emit(errorLine(id, "429 RESOURCE_EXHAUSTED quota exceeded"));
          return;
        }
        yield* proc.emit(chunkLine(`session-${proc.index}`, JSON.stringify({ ops: [{ op: "noop", reason: `turn-${turn}` }] })));
        yield* proc.emit(responseLine(id, { stopReason: "end_turn" }));
      }),
    }]);
    const layer = yield* prepareDevin(defaultModel).pipe(Effect.provide(fake.layer));
    const updater = Context.get(yield* Layer.build(layer), DiffUpdater);

    yield* updater.update(diffInput(emptyMap("定例"), [remark("r1", "1")]));
    const paused = yield* Effect.result(updater.update(diffInput(emptyMap("定例"), [remark("r2", "2")])));
    expect(Result.isFailure(paused)).toBe(true);
    if (Result.isFailure(paused)) {
      expect(paused.failure).toMatchObject({ _tag: "DiffUpdatePaused", reason: "Devin の利用上限" });
    }
    expect(fake.spawned.filter((proc) => proc.args.includes("acp"))).toHaveLength(1);

    const recovered = yield* updater.update(diffInput(emptyMap("定例"), [remark("r3", "3")]));
    expect(recovered.ops).toEqual([{ op: "noop", reason: "turn-1" }]);
    expect(fake.spawned.filter((proc) => proc.args.includes("acp"))).toHaveLength(2);
  }));

  it.effect("update を中断すると session/cancel を送り、ACP プロセスを閉じる", () => Effect.gen(function* () {
    const started = yield* Deferred.make<void>();
    const fake = scriptedSpawner([okModels, {
      kind: "acp",
      onPrompt: () => Deferred.succeed(started, undefined).pipe(Effect.asVoid),
    }]);
    const layer = yield* prepareDevin(defaultModel).pipe(Effect.provide(fake.layer));
    const updater = Context.get(yield* Layer.build(layer), DiffUpdater);

    const fiber = yield* updater.update(diffInput(emptyMap("定例"), [remark("r1", "中断する発言")])).pipe(Effect.forkChild);
    yield* Deferred.await(started);
    yield* Fiber.interrupt(fiber);

    const acp = fake.spawned.find((proc) => proc.args.includes("acp"))!;
    expect(acp.messages.map((message) => message.method)).toContain("session/cancel");
    expect(acp.closed).toBe(true);
  }));

  it.effect("stateless な Devin モデルは呼び出しごとに新しい ACP プロセスへ現在のマップを送る", () => Effect.gen(function* () {
    const fake = scriptedSpawner([okModels, { kind: "acp" }]);
    const layer = yield* prepareDevin({ ...defaultModel, stateless: true }).pipe(Effect.provide(fake.layer));
    const updater = Context.get(yield* Layer.build(layer), DiffUpdater);

    yield* updater.update(diffInput(emptyMap("定例"), [remark("r1", "1")]));
    expect(fake.spawned.filter((proc) => proc.args.includes("acp"))).toHaveLength(1);
    yield* updater.update(diffInput(emptyMap("定例"), [remark("r2", "2")]));

    const acp = fake.spawned.filter((proc) => proc.args.includes("acp"));
    expect(acp).toHaveLength(2);
    expect(acp[0]!.closed).toBe(true);
    const prompts = acp.map((proc) => (proc.messages.find((message) => message.method === "session/prompt")!.params as { prompt: Array<{ text: string }> }).prompt[0]!.text);
    expect(prompts[0]).toContain("## 現在のマップ");
    expect(prompts[1]).toContain("## 現在のマップ");
    expect(prompts[1]).not.toContain("## 前回からのマップの変更");
  }));

  it.effect("14 回の呼び出し後に新しい ACP プロセスへ切り替える", () => Effect.gen(function* () {
    const fake = scriptedSpawner([
      okModels,
      {
        kind: "acp",
        onPrompt: (_content, turn, proc, id) => Effect.gen(function* () {
          yield* proc.emit(chunkLine(`session-${proc.index}`, JSON.stringify({ ops: [{ op: "noop", reason: `t${turn}` }] })));
          yield* proc.emit(responseLine(id, { stopReason: "end_turn" }));
        }),
      },
      {
        kind: "acp",
        onPrompt: (_content, turn, proc, id) => Effect.gen(function* () {
          yield* proc.emit(chunkLine(`session-${proc.index}`, JSON.stringify({ ops: [{ op: "noop", reason: `renewed-${turn}` }] })));
          yield* proc.emit(responseLine(id, { stopReason: "end_turn" }));
        }),
      },
    ]);
    const layer = yield* prepareDevin(defaultModel).pipe(Effect.provide(fake.layer));
    const updater = Context.get(yield* Layer.build(layer), DiffUpdater);

    for (let i = 1; i <= 14; i++) {
      yield* updater.update(diffInput(emptyMap("定例"), [remark(`r${i}`, `発言${i}`)]));
    }
    expect(fake.spawned.filter((proc) => proc.args.includes("acp"))).toHaveLength(1);

    const renewed = yield* updater.update(diffInput(emptyMap("定例"), [remark("r15", "発言15")]));
    expect(renewed.ops).toEqual([{ op: "noop", reason: "renewed-1" }]);
    expect(fake.spawned.filter((proc) => proc.args.includes("acp"))).toHaveLength(2);
    expect(fake.spawned[1]!.closed).toBe(true);
  }));


  it.effect("モデル呼び出しのエラーは分類に使った秘密情報や発言本文を出さない", () => Effect.gen(function* () {
    const secret = "api-token-secret";
    const remarkText = "この発言本文は出さない";
    const fake = scriptedSpawner([okModels, {
      kind: "acp",
      onPrompt: (_content, _turn, proc, id) => Effect.gen(function* () {
        yield* proc.emitStderr(`backend failure ${secret} ${remarkText}`);
        yield* proc.emit(errorLine(id, `backend failure ${secret} ${remarkText}`));
      }),
    }]);
    const layer = yield* prepareDevin(defaultModel).pipe(Effect.provide(fake.layer));
    const updater = Context.get(yield* Layer.build(layer), DiffUpdater);

    const failed = yield* Effect.result(updater.update(diffInput(emptyMap("定例"), [remark("r1", remarkText)])));
    expect(Result.isFailure(failed)).toBe(true);
    if (Result.isFailure(failed)) {
      expect(failed.failure.message).toContain("devin doctor");
      expect(failed.failure.message).not.toContain(secret);
      expect(failed.failure.message).not.toContain(remarkText);
    }
  }));

  it.effect("不正な出力のエラーにも出力に紛れた秘密や発言本文を出さない", () => Effect.gen(function* () {
    const secret = "output-token-secret";
    const remarkText = "出力に残る発言本文";
    const fake = scriptedSpawner([okModels, {
      kind: "acp",
      onPrompt: (_content, _turn, proc, id) => Effect.gen(function* () {
        yield* proc.emit(chunkLine(`session-${proc.index}`, JSON.stringify({ ops: [{ op: "noop", reason: [secret, remarkText] }] })));
        yield* proc.emit(responseLine(id, { stopReason: "end_turn" }));
      }),
    }]);
    const layer = yield* prepareDevin(defaultModel).pipe(Effect.provide(fake.layer));
    const updater = Context.get(yield* Layer.build(layer), DiffUpdater);

    const failed = yield* Effect.result(updater.update(diffInput(emptyMap("定例"), [remark("r1", remarkText)])));
    expect(Result.isFailure(failed)).toBe(true);
    if (Result.isFailure(failed)) {
      expect(failed.failure.message).toContain("出力が不正");
      expect(failed.failure.message).not.toContain(secret);
      expect(failed.failure.message).not.toContain(remarkText);
    }
  }));

  it.effect("不正な JSON Lines のエラーにも行へ紛れた秘密や本文を出さない", () => Effect.gen(function* () {
    const secret = "broken-line-secret";
    const remarkText = "壊れた行の発言本文";
    const fake = scriptedSpawner([okModels, {
      kind: "acp",
      onPrompt: (_content, _turn, proc) => proc.emit(`{"jsonrpc":"2.0","secret":"${secret}","remark":"${remarkText}"`),
    }]);
    const layer = yield* prepareDevin(defaultModel).pipe(Effect.provide(fake.layer));
    const updater = Context.get(yield* Layer.build(layer), DiffUpdater);

    const failed = yield* Effect.result(updater.update(diffInput(emptyMap("定例"), [remark("r1", remarkText)])));
    expect(Result.isFailure(failed)).toBe(true);
    if (Result.isFailure(failed)) {
      expect(failed.failure.message).toContain("ストリーム出力が不正");
      expect(failed.failure.message).not.toContain(secret);
      expect(failed.failure.message).not.toContain(remarkText);
    }
  }));

  it.effect("katakana・reframe は単発 ACP プロセスで読み、プロセスを閉じる", () => Effect.gen(function* () {
    const readings = { readings: [{ word: "Foldkit", katakana: "フォールドキット" }] };
    const outline = { title: "派ごとの整理", lines: [{ indent: 0, text: "A 派" }, { indent: 1, text: "利点" }, { indent: 1, text: "欠点" }] };
    const fake = scriptedSpawner([
      okModels,
      { kind: "acp" },
      {
        kind: "acp",
        onPrompt: (_content, _turn, proc, id) => Effect.gen(function* () {
          yield* proc.emit(chunkLine(`session-${proc.index}`, JSON.stringify(readings)));
          yield* proc.emit(responseLine(id, { stopReason: "end_turn" }));
        }),
      },
      {
        kind: "acp",
        onPrompt: (_content, _turn, proc, id) => Effect.gen(function* () {
          yield* proc.emit(chunkLine(`session-${proc.index}`, JSON.stringify(outline)));
          yield* proc.emit(responseLine(id, { stopReason: "end_turn" }));
        }),
      },
    ]);
    const layer = yield* prepareDevin(defaultModel).pipe(Effect.provide(fake.layer));
    const updater = Context.get(yield* Layer.build(layer), DiffUpdater);

    expect(yield* updater.katakana!([])).toEqual([]);
    expect([...yield* updater.katakana!(["Foldkit"])]).toEqual([{ surface: "Foldkit", katakana: "フォールドキット" }]);
    expect(yield* updater.reframe!({ instruction: "派ごとに", snapshot: { nodes: [], round: 1, changes: [], remarks: [] } })).toEqual(outline);
    const acpProcs = fake.spawned.filter((proc) => proc.args.includes("acp"));
    expect(acpProcs).toHaveLength(3);
    expect(acpProcs[1]!.closed).toBe(true);
    expect(acpProcs[2]!.closed).toBe(true);
  }));

  it.effect("katakana と要約は ACP usage を結果へ載せる", () => Effect.gen(function* () {
    const readings = { readings: [{ word: "Foldkit", katakana: "フォールドキット" }] };
    const summary = { headline: null, topics: [], omitted: null };
    const fake = scriptedSpawner([
      okModels,
      { kind: "acp" },
      {
        kind: "acp",
        onPrompt: (_content, _turn, proc, id) => Effect.gen(function* () {
          yield* proc.emit(chunkLine(`session-${proc.index}`, JSON.stringify(readings)));
          yield* proc.emit(responseLine(id, { stopReason: "end_turn", usage: { totalTokens: 120, inputTokens: 100, outputTokens: 20 } }));
        }),
      },
      {
        kind: "acp",
        onPrompt: (_content, _turn, proc, id) => Effect.gen(function* () {
          yield* proc.emit(chunkLine(`session-${proc.index}`, JSON.stringify(summary)));
          yield* proc.emit(responseLine(id, { stopReason: "end_turn", usage: { totalTokens: 130, inputTokens: 110, outputTokens: 20 } }));
        }),
      },
    ]);
    const layer = yield* prepareDevin(defaultModel).pipe(Effect.provide(fake.layer));
    const updater = Context.get(yield* Layer.build(layer), DiffUpdater);
    const snapshot: Snapshot = {
      nodes: [{ id: "root", parent: null, kind: "会議", text: "朝会", evidence: [] }],
      round: 1,
      changes: [],
      remarks: [],
    };

    const answers = yield* updater.katakana!(["Foldkit"]);
    expect(answers.usage).toEqual({ input: 100, output: 20, model: "swe" });
    const result = yield* updater.summarize!({ style: "brief", snapshot });
    expect(result.usage).toEqual({ input: 110, output: 20, model: "swe" });
  }));

  it.effect("Scope を閉じた後の update は欠陥として落ち、ACP プロセスも閉じる", () => Effect.gen(function* () {
    const fake = scriptedSpawner([okModels, { kind: "acp" }]);
    const scope = yield* Scope.make();
    const layer = yield* prepareDevin(defaultModel).pipe(Effect.provide(fake.layer), Scope.provide(scope));
    const updater = Context.get(yield* Layer.build(layer).pipe(Scope.provide(scope)), DiffUpdater);
    yield* Scope.close(scope, Exit.void);

    const acp = fake.spawned.find((proc) => proc.args.includes("acp"));
    expect(acp?.closed).toBe(true);
    expect(acp?.messages.map((message) => message.method)).toContain("session/delete");
    const exit = yield* Effect.exit(updater.update(diffInput(emptyMap("定例"), [remark("r1", "閉じた後")])));
    expect(Exit.isFailure(exit)).toBe(true);
  }));
});
