import { Deferred, Effect, FileSystem, Layer, Sink, Stream } from "effect";
import { HttpClient } from "effect/http";
import { ChildProcessSpawner, type ChildProcess } from "effect/process";
import { AppleIntelligence } from "../../src/appleIntelligence.ts";
import { prepareUpdaterLayer } from "../../src/diffUpdater.ts";
import type { DiffUpdateState, Session } from "../../src/core/index.ts";
import { classification, fakeChatgptHttp, jsonRequestBody } from "./chatgpt.ts";
import { unusedSpawner } from "./fakeSpawner.ts";
import { forbiddenManagedDeps } from "./forbiddenManagedDeps.ts";

export const appleModel = { name: "apple", route: "apple", local: true } as const;
type ProcessScript = { holdReady?: boolean; invalidReady?: boolean };

export const fakeAppleLifecycle = Effect.fnUntraced(function* (scripts: readonly ProcessScript[]) {
  const processes: {
    url: string;
    ready: Deferred.Deferred<void>;
    exited: Deferred.Deferred<ChildProcessSpawner.ExitCode>;
    closed: boolean;
  }[] = [];
  const control: { holdResponse?: Deferred.Deferred<void>; status: number } = { status: 200 };
  const http = fakeChatgptHttp((request) => Effect.gen(function* () {
    if (control.holdResponse) yield* Deferred.await(control.holdResponse);
    const body = jsonRequestBody(request) as { response_format: { json_schema: { schema: { properties: { 文?: { maxItems: number }; 項目?: { maxItems: number; items?: { properties?: { 親?: unknown } } }; readings?: unknown; lines?: unknown } } } } };
    const properties = body.response_format.json_schema.schema.properties;
    const content = properties.項目 !== undefined
      ? {
          議題: { id: "新しい議題", 題: "採用" }, 済み: "なし",
          項目: [{ 本文: "面接官は3人", 種類: "要点", ...(properties.項目.items?.properties?.親 !== undefined ? { 親: "議題直下" } : {}), 論点: "", 担当: "", 担当の話者: "", 期限: "" }],
        }
      : properties.lines !== undefined
      ? { title: "派ごとの整理", lines: [{ indent: 0, text: "A 派" }, { indent: 1, text: "利点" }, { indent: 1, text: "欠点" }] }
      : properties.文 === undefined
      ? { readings: [{ word: "Notion", katakana: "ノーション" }] }
      : classification(Array.from({ length: properties.文.maxItems }, () => ({ 種類: "説明", text: "面接官は3人" })));
    return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(content) } }] }), { status: control.status, headers: { "content-type": "application/json" } });
  }));
  const spawner = Layer.succeed(ChildProcessSpawner.ChildProcessSpawner, ChildProcessSpawner.make((command) => Effect.gen(function* () {
    const mode = (command as ChildProcess.StandardCommand).args.at(-1);
    const ready = yield* Deferred.make<void>();
    const exited = yield* Deferred.make<ChildProcessSpawner.ExitCode>();
    const script = scripts[processes.length];
    const process = { url: `http://127.0.0.1:${8766 + processes.length}/v1`, ready, exited, closed: false };
    const availability = mode === "availability";
    if (availability || !script?.holdReady) yield* Deferred.succeed(ready, undefined);
    if (availability) yield* Deferred.succeed(exited, ChildProcessSpawner.ExitCode(0));
    else processes.push(process);
    yield* Effect.addFinalizer(() => Effect.gen(function* () {
      process.closed = true;
      yield* Deferred.succeed(exited, ChildProcessSpawner.ExitCode(0));
    }));
    const text = availability
      ? JSON.stringify({ osVersion: "27.0", availability: { status: "available" } })
      : script?.invalidReady ? "invalid-ready"
      : JSON.stringify({ type: "ready", url: process.url, contextSize: 8192 });
    return ChildProcessSpawner.makeHandle({
      pid: ChildProcessSpawner.ProcessId(4242 + processes.length - (availability ? 0 : 1)),
      exitCode: Deferred.await(exited),
      exitStatus: Effect.map(Deferred.await(exited), (code) => ({ _tag: "Exited" as const, code })),
      isRunning: Effect.map(Deferred.isDone(exited), (done) => !done),
      kill: () => Effect.asVoid(Deferred.succeed(exited, ChildProcessSpawner.ExitCode(0))),
      stdin: Sink.drain,
      stdout: Stream.fromEffect(Effect.as(Deferred.await(ready), new TextEncoder().encode(text + "\n"))),
      stderr: Stream.empty, all: Stream.empty,
      getInputFd: () => Sink.drain, getOutputFd: () => Stream.empty,
      unref: Effect.succeed(Effect.void),
    });
  })));
  const apple = AppleIntelligence.layer({ command: "fake-apple", args: [] }).pipe(Layer.provide(spawner));
  const deps = Layer.mergeAll(apple, Layer.succeed(HttpClient.HttpClient, http.client),
    Layer.succeed(FileSystem.FileSystem, FileSystem.makeNoop({})), forbiddenManagedDeps, unusedSpawner);
  return {
    processes, control, requests: http.requests, deps,
    prepare: prepareUpdaterLayer(appleModel).pipe(Effect.provide(deps)),
    crash: (index: number) => Deferred.succeed(processes[index]!.exited, ChildProcessSpawner.ExitCode(1)),
    releaseReady: (index: number) => Deferred.succeed(processes[index]!.ready, undefined),
  };
});

const YIELD_ROUNDS = 200;
const REAL_TIME_ROUNDS = 1000;
const REAL_TIME_INTERVAL_MS = 5;

const sleepOutsideTestClock = (ms: number) => Effect.promise(() => new Promise<void>((resolve) => setTimeout(resolve, ms)));

const untilWithin = Effect.fnUntraced(function* (check: () => Effect.Effect<boolean>, rounds: number, pause: Effect.Effect<void>) {
  for (let i = 0; i < rounds; i++) {
    if (yield* check()) return true;
    yield* pause;
  }
  return false;
});

export const waitUntil = Effect.fnUntraced(function* (condition: () => boolean | Effect.Effect<boolean>, label: string) {
  const check = () => { const result = condition(); return typeof result === "boolean" ? Effect.succeed(result) : result; };
  if (yield* untilWithin(check, YIELD_ROUNDS, Effect.yieldNow)) return;
  if (yield* untilWithin(check, REAL_TIME_ROUNDS, sleepOutsideTestClock(REAL_TIME_INTERVAL_MS))) return;
  return yield* Effect.die(new Error(`待っていた状態になりませんでした: ${label}`));
});

export const waitForDiffState = (session: Session, status: DiffUpdateState["status"]) =>
  waitUntil(() => Effect.map(session.diffUpdate, (state) => state.status === status), `差分更新の状態が ${status}`);
