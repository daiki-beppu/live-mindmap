import { Effect, Logger, References } from "effect";

export type LoggedEntry = { readonly level: string; readonly message: unknown };

export const collectLogs = Effect.fnUntraced(function* <A>(effect: Effect.Effect<A>): Effect.fn.Return<{ readonly result: A; readonly logs: ReadonlyArray<LoggedEntry> }> {
  const logs: Array<LoggedEntry> = [];
  const collector = Logger.make(({ logLevel, message }) => {
    logs.push({ level: logLevel, message: Array.isArray(message) ? message[0] : message });
  });
  const result = yield* effect.pipe(Effect.provide(Logger.layer([collector])), Effect.provideService(References.MinimumLogLevel, "Debug"));
  return { result, logs };
});
