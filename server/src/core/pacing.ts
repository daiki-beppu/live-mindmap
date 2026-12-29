import { Clock, Effect } from "effect";

export const createPacer = (sleep?: (ms: number) => Effect.Effect<void>) => {
  let startedAt: number | undefined;
  return {
    waitUntil: Effect.fnUntraced(function* (t: number) {
      if (!sleep) return;
      const now = yield* Clock.currentTimeMillis;
      startedAt ??= now;
      const remaining = t * 1000 - (now - startedAt);
      if (remaining > 0) yield* sleep(remaining);
    }),
  };
};
