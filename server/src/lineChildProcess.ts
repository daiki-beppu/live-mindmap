import { Deferred, Duration, Effect, Exit, Fiber, Option, Predicate, Queue, Scope, Stream, type Cause, type PlatformError } from "effect";
import { ChildProcessSpawner } from "effect/process";
import { DiffUpdatePaused, STDERR_TAIL_LINES, tailLines } from "./core/index.ts";
import { UpdaterUnavailable } from "./updaterUnavailable.ts";

const EXIT_WAIT_TIMEOUT = Duration.seconds(2);

export type ExitInfo = { readonly code: number | null; readonly reason: string };

export type LineProcess<ParsedLine> = {
  readonly scope: Scope.Closeable;
  readonly input: Queue.Queue<string, Cause.Done>;
  readonly events: Queue.Queue<ParsedLine, Cause.Done>;
  readonly stderrTail: Effect.Effect<readonly string[]>;
  readonly exitInfo: Effect.Effect<ExitInfo>;
  readonly isExited: Effect.Effect<boolean>;
};


export type CliQuotaReason = "ChatGPT の利用上限" | "Claude の利用上限" | "Antigravity の利用上限" | "Devin の利用上限";

export const isCliQuotaOrRateLimit = (text: string): boolean =>
  /\b429\b|rate.?limit|quota|resource.?exhausted|usage.?limit|too many requests|out_of_quota/i.test(text);

export const cliQuotaPause = (text: string, reason: CliQuotaReason): DiffUpdatePaused | undefined =>
  isCliQuotaOrRateLimit(text) ? new DiffUpdatePaused({ reason, message: reason }) : undefined;

const SIGNAL_PATTERN = /receipt of signal: '([^']+)'/;
const exitInfoOfFailure = (error: PlatformError.PlatformError): ExitInfo => {
  const text = Predicate.isError(error.cause) ? error.cause.message : "";
  const signal = SIGNAL_PATTERN.exec(text)?.[1];
  return { code: null, reason: signal === undefined ? error.message : `シグナル ${signal}` };
};

export const waitExitInfo = (exitInfo: Effect.Effect<ExitInfo>): Effect.Effect<ExitInfo> =>
  exitInfo.pipe(
    Effect.timeoutOption(EXIT_WAIT_TIMEOUT),
    Effect.map(Option.getOrElse((): ExitInfo => ({ code: null, reason: "stdout 終了" }))),
  );

export const spawnLineProcess = Effect.fnUntraced(function* <ParsedLine, Prepared = undefined>(options: {
  readonly spawner: ChildProcessSpawner.ChildProcessSpawner["Service"];
  readonly prepare: (scope: Scope.Closeable) => Effect.Effect<Prepared, UpdaterUnavailable>;
  readonly command: (prepared: Prepared) => Parameters<ChildProcessSpawner.ChildProcessSpawner["Service"]["spawn"]>[0];
  readonly parentScope: Scope.Scope;
  readonly parseLine: (line: string) => ParsedLine;
  readonly label: string;
  readonly notFoundMessage: string;
}): Effect.fn.Return<LineProcess<ParsedLine> & { readonly prepared: Prepared }, UpdaterUnavailable> {
  const { spawner, prepare, command, parentScope, parseLine, label, notFoundMessage } = options;
  const scope = yield* Scope.fork(parentScope, "sequential");
  const failAndClose = (error: UpdaterUnavailable) =>
    Scope.close(scope, Exit.void).pipe(Effect.andThen(Effect.fail(error)));

  const input = yield* Queue.unbounded<string, Cause.Done>();
  const events = yield* Queue.unbounded<ParsedLine, Cause.Done>();
  const exited = yield* Deferred.make<ExitInfo>();
  const stderrChunks: Uint8Array[] = [];

  const prepared = yield* prepare(scope).pipe(Effect.catch((error) => failAndClose(error)));

  const handle = yield* spawner.spawn(command(prepared)).pipe(
    Scope.provide(scope),
    Effect.catch((error) => {
      const message = error.reason._tag === "NotFound"
        ? notFoundMessage
        : `${label} を起動できません: ${error.message}`;
      return failAndClose(new UpdaterUnavailable({ message }));
    }),
  );

  yield* Scope.addFinalizer(scope, Queue.end(input).pipe(Effect.asVoid));

  yield* Effect.forkIn(
    Stream.fromQueue(input).pipe(
      Stream.encodeText,
      Stream.run(handle.stdin),
      Effect.ignore({ log: "Debug", message: `${label} の標準入力を書き込めない` }),
    ),
    scope,
  );

  const stderrFiber = yield* Effect.forkIn(
    handle.stderr.pipe(
      Stream.runForEach((chunk) => Effect.sync(() => { stderrChunks.push(chunk); })),
      Effect.ignore({ log: "Debug", message: `${label} の標準エラーを読み切れない` }),
    ),
    scope,
  );
  const stderrTail = Effect.sync(() => tailLines(Buffer.concat(stderrChunks).toString(), STDERR_TAIL_LINES));

  yield* Effect.forkIn(
    handle.exitCode.pipe(
      Effect.map((code): ExitInfo => ({ code, reason: `終了コード ${code}` })),
      Effect.catch((error) => Effect.succeed(exitInfoOfFailure(error))),
      Effect.tap(() => Fiber.join(stderrFiber)),
      Effect.flatMap((info) => Deferred.succeed(exited, info)),
    ),
    scope,
  );

  yield* Effect.forkIn(
    handle.stdout.pipe(
      Stream.decodeText,
      Stream.splitLines,
      Stream.filter((line) => line.trim().length > 0),
      Stream.runForEach((line) => Queue.offer(events, parseLine(line)).pipe(Effect.asVoid)),
      Effect.ignore({ log: "Debug", message: `${label} の標準出力を読み切れない` }),
      Effect.ensuring(Queue.end(events)),
    ),
    scope,
  );

  return {
    prepared,
    scope,
    input,
    events,
    stderrTail,
    exitInfo: Deferred.await(exited),
    isExited: Deferred.isDone(exited),
  };
});
