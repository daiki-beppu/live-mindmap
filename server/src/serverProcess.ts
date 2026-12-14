import { dirname, join, resolve } from "node:path";
import { Context, Effect, FileSystem, Predicate, Schema } from "effect";

export const serverPidPath = (sessionsDir: string, port: number): string =>
  join(`${resolve(sessionsDir)}.server`, `${port}.pid`);

export const publishServerPid = Effect.fnUntraced(function* (sessionsDir: string, port: number, pid: number) {
  const fs = yield* FileSystem.FileSystem;
  const path = serverPidPath(sessionsDir, port);
  yield* fs.makeDirectory(dirname(path), { recursive: true });
  yield* Effect.acquireRelease(
    fs.writeFileString(path, `${pid}\n`),
    () => Effect.gen(function* () {
      const current = yield* fs.readFileString(path);
      if (current.trim() === String(pid)) yield* fs.remove(path);
    }).pipe(Effect.ignore({ log: "Debug", message: "サーバーの PID の記録を消せない" })),
  );
});

export class BrokenServerPid extends Schema.TaggedError<BrokenServerPid>()("BrokenServerPid", { path: Schema.String }) {
  override get message(): string {
    return `サーバーの PID の記録が読めません: ${this.path}（サーバーが動いていなければ消してよい）`;
  }
}

const RecordedPid = Schema.NumberFromString.check(Schema.isInt(), Schema.isGreaterThan(0));

export const readServerPid = Effect.fnUntraced(function* (sessionsDir: string, port: number) {
  const fs = yield* FileSystem.FileSystem;
  const path = serverPidPath(sessionsDir, port);
  const text = yield* fs.readFileString(path).pipe(Effect.catchReason("PlatformError", "NotFound", () => Effect.void));
  if (text === undefined) return undefined;
  return yield* Schema.decodeEffect(RecordedPid)(text.trim()).pipe(Effect.mapError(() => new BrokenServerPid({ path })));
});

export const removeServerPid = Effect.fnUntraced(function* (sessionsDir: string, port: number) {
  const fs = yield* FileSystem.FileSystem;
  yield* fs.remove(serverPidPath(sessionsDir, port)).pipe(Effect.catchReason("PlatformError", "NotFound", () => Effect.void));
});

export type ServerStopPlan =
  | { readonly action: "terminate"; readonly pid: number }
  | { readonly action: "refuse"; readonly reason: "session" | "transition" }
  | { readonly action: "not-running"; readonly stale: number | undefined }
  | { readonly action: "unresponsive"; readonly pid: number };

export const planServerStop = (input: {
  readonly stop: { readonly outcome: "accepted"; readonly pid: number } | { readonly outcome: "session" | "transition" } | undefined;
  readonly recorded: number | undefined;
  readonly recordedAlive: boolean;
}): ServerStopPlan => {
  if (input.stop?.outcome === "accepted") return { action: "terminate", pid: input.stop.pid };
  if (input.stop !== undefined) return { action: "refuse", reason: input.stop.outcome };
  if (input.recorded === undefined) return { action: "not-running", stale: undefined };
  if (!input.recordedAlive) return { action: "not-running", stale: input.recorded };
  return { action: "unresponsive", pid: input.recorded };
};

export const ServerProcess = Context.Reference("live-mindmap/ServerProcess", {
  defaultValue: () => ({
    // シグナル 0 は届くかだけを確かめる。EPERM は「あるが自分のものではない」なので、あるとみなす
    alive: (pid: number): Effect.Effect<boolean> => Effect.sync(() => {
      try {
        process.kill(pid, 0);
        return true;
      } catch (error) {
        return Predicate.hasProperty(error, "code") && error.code === "EPERM";
      }
    }),
    terminate: (pid: number): Effect.Effect<void> => Effect.sync(() => {
      try {
        process.kill(pid, "SIGTERM");
      } catch (error) {
        if (!(Predicate.hasProperty(error, "code") && error.code === "ESRCH")) throw error;
      }
    }),
  }),
});
