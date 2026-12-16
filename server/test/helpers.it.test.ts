import { INITIAL_SELF_PAUSE_STATE, SelfPauseSeq } from "../src/core/selfPause.ts";
import { createServer, type Server } from "node:net";
import type { IncomingMessage } from "node:http";
import { describe, expect, it, vi } from "@effect/vitest";
import { Clock, Deferred, Effect, Fiber, Layer, Stream } from "effect";
import { ChildProcessSpawner, type ChildProcess } from "effect/process";
import { TestClock } from "effect/testing";
import { WebSocketServer } from "ws";
import { CreatePortProbe, HELPER_CONTROL_TOKEN_ENV, HELPER_STOP_TIMEOUT_MS, Helpers } from "../src/helpers.ts";
import { trackingClock, virtualNow } from "./fixtures/virtualTime.ts";
import { plainArgs, plainEnv } from "./fixtures/fakeSpawner.ts";

const waitForCondition = (predicate: () => boolean) =>
  Effect.tryPromise(() => vi.waitFor(() => expect(predicate()).toBe(true), { timeout: 2_000, interval: 1 }));

const createObservedProbe = () => {
  const server = createServer();
  const listening = Promise.withResolvers<() => void>();
  const create = () => ({
    once: (event: "error", listener: (error: Error) => void) => server.once(event, listener),
    listen: (port: number, host: string, onListening: () => void) => {
      server.listen(port, host, () => listening.resolve(onListening));
    },
    address: () => server.address(),
    close: (callback?: () => void) => server.close(() => callback?.()),
  });
  return { create, server, listening: listening.promise };
};

const countingSpawner = (counter: { connections: number; spawned?: ChildProcess.StandardCommand[]; kills?: unknown[] }) =>
  Layer.succeed(ChildProcessSpawner.ChildProcessSpawner)(
    ChildProcessSpawner.make((command: ChildProcess.Command) =>
      Effect.gen(function* () {
        const args = plainArgs(command as ChildProcess.StandardCommand);
        counter.spawned?.push(command as ChildProcess.StandardCommand);
        const port = Number(args[args.indexOf("--port") + 1]);
        const server = yield* Effect.acquireRelease(
          Effect.promise(
            () =>
              new Promise<Server>((resolve) => {
                const s = createServer((socket) => {
                  counter.connections++;
                  socket.destroy();
                });
                s.listen(port, "127.0.0.1", () => resolve(s));
              }),
          ),
          (s) => Effect.sync(() => void s.close()),
        );
        void server;
        return ChildProcessSpawner.makeHandle({
          pid: ChildProcessSpawner.ProcessId(1),
          exitCode: Effect.never,
          exitStatus: Effect.never,
          isRunning: Effect.succeed(true),
          kill: (options?: unknown) => Effect.sync(() => void counter.kills?.push(options)),
          stdin: undefined as never,
          stdout: Stream.empty,
          stderr: Stream.empty,
          all: Stream.empty,
          getInputFd: () => undefined as never,
          getOutputFd: () => Stream.empty,
          unref: Effect.succeed(Effect.void),
        });
      }),
    ),
  );

describe("Helpers の接続の再試行（10ms から 200ms で頭打ちになる指数）", () => {
  it.effect("接続できない間は、10・20・40・80・160ms と伸ばし、200ms で頭打ちにして再試行する", () =>
    Effect.gen(function* () {
      const counter = { connections: 0 };
      const helpers = yield* Helpers.pipe(Effect.provide(Helpers.layer({ command: "fake", args: [] }).pipe(Layer.provide(countingSpawner(counter)))));
      const stopRequested = yield* Deferred.make<void>();
      const pending: number[] = [];
      const fiber = yield* Effect.scoped(helpers.launch({ kind: "run", app: "test.app", screen: true, selfPause: INITIAL_SELF_PAUSE_STATE }, stopRequested)).pipe(
        Effect.provideService(Clock.Clock, yield* trackingClock(pending)),
        Effect.forkChild,
      );

      let connections = 1;
      for (const interval of [10, 20, 40, 80, 160, 200, 200, 200]) {
        // TCP の切断通知は実 I/O。accept 後にクライアントが再試行を予約するまで仮想時計を進めない。
        yield* waitForCondition(() => pending.length > 0);
        expect(pending).toEqual([(yield* virtualNow) + interval]);
        yield* TestClock.adjust(interval - 1);
        expect(counter.connections).toBe(connections);
        yield* TestClock.adjust(1);
        connections++;
        yield* waitForCondition(() => counter.connections >= connections);
        expect(counter.connections).toBe(connections);
      }

      yield* Fiber.interrupt(fiber);
    }));
});

describe("Helpers の停止の上限（HELPER_STOP_TIMEOUT_MS）", () => {
  const launchAndStop = (limit: number) =>
    Effect.gen(function* () {
      const counter = { connections: 0, spawned: [] as ChildProcess.StandardCommand[], kills: [] as unknown[] };
      const layer = Helpers.layer({ command: "fake", args: [] }).pipe(Layer.provide(countingSpawner(counter)));
            const helpers = yield* Helpers.pipe(Effect.provide(layer), Effect.provideService(HELPER_STOP_TIMEOUT_MS, limit));
      const stopRequested = yield* Deferred.make<void>();
      const fiber = yield* Effect.forkChild(Effect.scoped(helpers.launch({ kind: "run", app: "test.app", screen: true, selfPause: INITIAL_SELF_PAUSE_STATE }, stopRequested)));
      yield* waitForCondition(() => counter.connections >= 1);
      yield* Deferred.succeed(stopRequested, undefined);
      yield* waitForCondition(() => counter.kills.length >= 1);
      yield* Fiber.interrupt(fiber);
      return { spawnedWith: (counter.spawned[0]!.options as { forceKillAfter?: number }).forceKillAfter, kills: counter.kills };
    });

  it.effect("上限を与えると、起動と停止の kill の forceKillAfter がその値になる", () =>
    Effect.gen(function* () {
      const result = yield* launchAndStop(1_234);

      expect(result.spawnedWith).toBe(1_234);
      expect(result.kills).toEqual([{ forceKillAfter: 1_234 }]);
    }));

  it.effect("上書きしない（製品と同じ）と、Reference の既定値は 5_000ms", () =>
    Effect.gen(function* () {
      expect(yield* HELPER_STOP_TIMEOUT_MS).toBe(5_000);
    }));
});

describe("Helpers の起動の引数・停止・中断（base server.heavy.test.ts の移動先）", () => {
  const boot = (counter: { connections: number; spawned: ChildProcess.StandardCommand[]; kills: unknown[] }) =>
    Helpers.pipe(Effect.provide(Helpers.layer({ command: "fake", args: ["helper-arg"] }).pipe(Layer.provide(countingSpawner(counter)))));

  it.effect("--port は、0 でも 8765 でもない空きポートで、渡した引数の後ろに付き、ヘルパーが待ち受けるポートと同じ（base:185）", () =>
    Effect.gen(function* () {
      const counter = { connections: 0, spawned: [] as ChildProcess.StandardCommand[], kills: [] as unknown[] };
      const helpers = yield* boot(counter);
      const fiber = yield* Effect.forkChild(Effect.scoped(helpers.launch({ kind: "run", app: "test.app", screen: true, selfPause: INITIAL_SELF_PAUSE_STATE, audio: { dir: "/x", attempt: 1 } }, yield* Deferred.make<void>())));
      yield* waitForCondition(() => counter.connections >= 1);

      const args = plainArgs(counter.spawned[0]!);
      const port = Number(args[args.indexOf("--port") + 1]);
      expect(port).toBeGreaterThan(0);
      expect(port).not.toBe(8765);
      expect(counter.connections).toBeGreaterThanOrEqual(1);
      yield* Fiber.interrupt(fiber);
    }));

  it.effect("stop は、まず SIGTERM（既定の kill）で止め、forceKillAfter（5 秒）の後に SIGKILL する指定を付ける（base:636）", () =>
    Effect.gen(function* () {
      const counter = { connections: 0, spawned: [] as ChildProcess.StandardCommand[], kills: [] as unknown[] };
      const helpers = yield* boot(counter);
      const stopRequested = yield* Deferred.make<void>();
      const fiber = yield* Effect.forkChild(Effect.scoped(helpers.launch({ kind: "run", app: "test.app", screen: true, selfPause: INITIAL_SELF_PAUSE_STATE }, stopRequested)));
      yield* waitForCondition(() => counter.connections >= 1);
      expect((counter.spawned[0]!.options as { forceKillAfter?: number }).forceKillAfter).toBe(5_000);

      yield* Deferred.succeed(stopRequested, undefined);
      yield* waitForCondition(() => counter.kills.length >= 1);

      expect(counter.kills).toEqual([{ forceKillAfter: 5_000 }]);
      yield* Fiber.interrupt(fiber);
    }));

  it.effect("空きポートの待受けを始めた後に中断されたら、ヘルパーを起動しない（base:699）", () =>
    Effect.gen(function* () {
      const counter = { connections: 0, spawned: [] as ChildProcess.StandardCommand[], kills: [] as unknown[] };
      const probe = yield* Effect.acquireRelease(
        Effect.sync(createObservedProbe),
        ({ server }) => Effect.sync(() => { if (server.listening) server.close(); }),
      );
      const helpers = yield* boot(counter).pipe(Effect.provideService(CreatePortProbe, probe.create));
      const fiber = yield* Effect.forkChild(Effect.scoped(helpers.launch({ kind: "run", app: "test.app", screen: true, selfPause: INITIAL_SELF_PAUSE_STATE }, yield* Deferred.make<void>())));
      const deliverListening = yield* Effect.raceFirst(
        Effect.promise(() => probe.listening),
        Effect.andThen(Fiber.join(fiber), Effect.die("listen の観測前に launch が完了した")),
      );
      expect(probe.server.listening).toBe(true);
      yield* Fiber.interrupt(fiber);
      expect(probe.server.listening).toBe(false);
      deliverListening();
      expect(probe.server.listening).toBe(false);

      expect(counter.spawned).toHaveLength(0);
    }));
});

const wsSpawner = (received: string[], envs: Array<Record<string, string | undefined> | undefined> = []) =>
  Layer.succeed(ChildProcessSpawner.ChildProcessSpawner)(
    ChildProcessSpawner.make((command: ChildProcess.Command) =>
      Effect.gen(function* () {
        const args = plainArgs(command as ChildProcess.StandardCommand);
        envs.push(plainEnv(command as ChildProcess.StandardCommand));
        const port = Number(args[args.indexOf("--port") + 1]);
        yield* Effect.acquireRelease(
          Effect.sync(() => {
            const token = plainEnv(command as ChildProcess.StandardCommand)?.[HELPER_CONTROL_TOKEN_ENV];
            const wss = new WebSocketServer({
              host: "127.0.0.1",
              port,
              verifyClient: ({ req }: { req: IncomingMessage }) => token !== undefined && req.headers["sec-websocket-protocol"] === token && req.headers.origin === undefined,
            });
            wss.on("connection", (socket) => socket.on("message", (data) => received.push(String(data))));
            return wss;
          }),
          (wss) => Effect.sync(() => void wss.close()),
        );
        return ChildProcessSpawner.makeHandle({
          pid: ChildProcessSpawner.ProcessId(1),
          exitCode: Effect.never,
          exitStatus: Effect.never,
          isRunning: Effect.succeed(true),
          kill: () => Effect.void,
          stdin: undefined as never,
          stdout: Stream.empty,
          stderr: Stream.empty,
          all: Stream.empty,
          getInputFd: () => undefined as never,
          getOutputFd: () => Stream.empty,
          unref: Effect.succeed(Effect.void),
        });
      }),
    ),
  );

describe("HelperAttempt.send（自分の休止の指示。Issue #1069）", () => {
  it.live("つないだら最初に hello を、続けて指示（self-pause と reading-pause）を、その起動回のトークンつきの JSON（self-pause は seq つき）にして helper の WebSocket へ、呼んだ順に送る（SCN-U3-P2）", () =>
    Effect.gen(function* () {
      const received: string[] = [];
      const envs: Array<Record<string, string | undefined> | undefined> = [];
      const helpers = yield* Helpers.pipe(Effect.provide(Helpers.layer({ command: "fake", args: [] }).pipe(Layer.provide(wsSpawner(received, envs)))));
      const attempt = yield* helpers.launch({ kind: "run", app: "test.app", screen: true, selfPause: INITIAL_SELF_PAUSE_STATE }, yield* Deferred.make<void>());
      yield* attempt.send({ type: "self-pause", paused: true, seq: SelfPauseSeq.make(1) });
      yield* attempt.send({ type: "self-pause", paused: false, seq: SelfPauseSeq.make(2) });
      yield* attempt.send({ type: "reading-pause", paused: true });
      yield* attempt.send({ type: "reading-pause", paused: false });
      yield* waitForCondition(() => received.length >= 5);
      const token = envs[0]?.[HELPER_CONTROL_TOKEN_ENV];
      expect(token).toMatch(/^[0-9a-f]{64}$/);
      expect(received.map((text) => JSON.parse(text))).toEqual([
        { type: "hello", token },
        { type: "self-pause", paused: true, seq: 1, token },
        { type: "self-pause", paused: false, seq: 2, token },
        { type: "reading-pause", paused: true, token },
        { type: "reading-pause", paused: false, token },
      ]);
    }).pipe(Effect.scoped));

  it.live("トークンは起動ごとに変わる", () =>
    Effect.gen(function* () {
      const envs: Array<Record<string, string | undefined> | undefined> = [];
      const helpers = yield* Helpers.pipe(Effect.provide(Helpers.layer({ command: "fake", args: [] }).pipe(Layer.provide(wsSpawner([], envs)))));
      yield* helpers.launch({ kind: "run", app: "test.app", screen: true, selfPause: INITIAL_SELF_PAUSE_STATE }, yield* Deferred.make<void>());
      yield* helpers.launch({ kind: "run", app: "test.app", screen: true, selfPause: INITIAL_SELF_PAUSE_STATE }, yield* Deferred.make<void>());
      expect(envs[0]?.[HELPER_CONTROL_TOKEN_ENV]).not.toBe(envs[1]?.[HELPER_CONTROL_TOKEN_ENV]);
    }).pipe(Effect.scoped));
});
