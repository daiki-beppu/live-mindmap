import { Cause, Clock, Effect, Exit, Schema } from "effect";
import { PACED_CALL_REMARKS } from "./session.ts";
import type { ScreenEvent, ScreenOffEvent, Session, SessionPushInput } from "./session.ts";
import type { SessionWriteFailed } from "./sessionWriteFailed.ts";
import { DiffUpdateReason } from "./diffUpdate.ts";
import { createPacer } from "./pacing.ts";
import type { Remark } from "./remark.ts";
import type { Word } from "./words.ts";

export type PlaybackScreen<E> =
  | {
      readonly start: number;
      readonly image: { readonly id: string; readonly load: Effect.Effect<Uint8Array, E> } | null;
      readonly lines?: ReadonlyArray<string>;
      readonly ocrFailed?: (typeof ScreenEvent.Type)["ocrFailed"];
    }
  | { readonly start: number; readonly reason: (typeof ScreenOffEvent)["Type"]["reason"] };

export type PlaybackRemark = Remark & { readonly raw?: string; readonly words?: readonly Word[] };

export class PlaybackPaused extends Schema.TaggedError<PlaybackPaused>()("PlaybackPaused", {
  reason: DiffUpdateReason,
}) {}

export class PlaybackInterruptedWhilePaused extends Schema.TaggedError<PlaybackInterruptedWhilePaused>()("PlaybackInterruptedWhilePaused", {}) {}

export type PlaybackOptions<E> = {
  sleep?: (ms: number) => Effect.Effect<void>;
  screens?: Iterable<PlaybackScreen<E>>;
  pause?: "wait" | "fail";
};

const PAUSE_POLL_MS = 100;

export const playback = Effect.fnUntraced(function* <E = never>(
  session: Session,
  remarks: Iterable<PlaybackRemark>,
  { sleep, screens, pause }: PlaybackOptions<E> = {},
): Effect.fn.Return<void, E | SessionWriteFailed | PlaybackPaused | PlaybackInterruptedWhilePaused> {
  let waitingForPause = false;
  const ensureUnpaused: Effect.Effect<void, PlaybackPaused> = Effect.gen(function* () {
    const state = yield* session.diffUpdate;
    if (state.status !== "paused") return;
    if (pause === "fail") return yield* new PlaybackPaused({ reason: state.reason });
    if (pause !== "wait") return;
    waitingForPause = true;
    for (;;) {
      const now = yield* Clock.currentTimeMillis;
      const retryAt = yield* session.nextRetryAt;
      yield* Effect.sleep(Math.max(PAUSE_POLL_MS, (retryAt ?? now + PAUSE_POLL_MS) - now));
      if ((yield* session.diffUpdate).status !== "paused") {
        waitingForPause = false;
        return;
      }
    }
  });

  // flush は再試行を止めるので、wait/fail では入る前に一時停止を処理する
  const settleReflected = Effect.gen(function* () {
    for (;;) {
      yield* session.idle;
      if ((yield* session.diffUpdate).status !== "paused") return;
      if (pause === undefined) return;
      yield* ensureUnpaused;
    }
  });

  const input = Effect.gen(function* () {
    const { waitUntil } = createPacer(sleep);
    const waiting = [...(screens ?? [])].sort((a, b) => a.start - b.start);
    let next = 0;

    const pushNext = Effect.gen(function* () {
      yield* ensureUnpaused;
      const change = waiting[next++]!;
      yield* waitUntil(change.start);
      yield* ensureUnpaused;
      if ("reason" in change) {
        yield* session.pushScreenOff({ start: change.start, reason: change.reason });
        return;
      }
      const { start, image, lines, ocrFailed } = change;
      const loaded = image === null ? null : { id: image.id, bytes: yield* image.load };
      if (loaded !== null) yield* ensureUnpaused;
      yield* session.pushScreen({ start, image: loaded, ...(ocrFailed === true ? { ocrFailed } : {}) }, lines);
    });

    const batch: SessionPushInput[] = [];
    let diffRemarks = 0;
    const pushBatch = Effect.gen(function* () {
      if (batch.length === 0) return;
      const items = batch.splice(0, batch.length);
      diffRemarks = 0;
      yield* (session.replayBatch?.push ?? session.pushMany)(items);
      yield* session.idle;
      yield* ensureUnpaused;
    });

    const drainScreensBefore = Effect.fnUntraced(function* (start: number) {
      while (next < waiting.length && waiting[next]!.start <= start) {
        if (!sleep) yield* pushBatch;
        yield* pushNext;
      }
    });

    const pushRemark = Effect.fnUntraced(function* (item: PlaybackRemark) {
      const { raw, words, ...r } = item;
      if (!sleep) {
        const source = { remark: r, ...(raw !== undefined && words !== undefined ? { original: { raw, words } } : {}) };
        const input = session.replayBatch ? yield* session.replayBatch.prepare(source) : source;
        if (!(yield* session.wouldSkipDiff(input.remark, batch))) diffRemarks += 1;
        batch.push(input);
        if (diffRemarks >= PACED_CALL_REMARKS) yield* pushBatch;
      } else {
        yield* (raw !== undefined && words !== undefined ? session.push(r, { raw, words }) : session.push(r));
      }
    });

    for (const item of remarks) {
      yield* ensureUnpaused;
      yield* drainScreensBefore(item.start);
      yield* waitUntil(item.end);
      yield* ensureUnpaused;
      yield* pushRemark(item);
    }
    if (!sleep) yield* pushBatch;
    while (next < waiting.length) yield* pushNext;
    yield* settleReflected;
    yield* session.flush;
  });

  return yield* Effect.uninterruptibleMask((restore) =>
    Effect.gen(function* () {
      const finished = yield* Effect.exit(restore(input));
      if (Exit.isSuccess(finished)) return;
      const interruptedWhilePaused = waitingForPause || (yield* session.diffUpdate).status === "paused";
      if (pause === "wait" && Cause.hasInterruptsOnly(finished.cause) && interruptedWhilePaused) {
        yield* session.flush;
        return yield* new PlaybackInterruptedWhilePaused({});
      }
      return yield* Effect.failCause(finished.cause);
    }),
  );
});
