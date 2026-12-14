import { describe, expect, it } from "@effect/vitest";
import { Deferred, Effect, Fiber } from "effect";
import { TestClock } from "effect/testing";
import type { CaptionsFrame, SettledRemark } from "../src/core/index.ts";
import { createSpeakingRelay, SPEAKING_INTERVAL_MS } from "../src/speakingRelay.ts";
import { lastTexts, partialOf, spoken } from "./fixtures/speakingRelay.ts";

describe("途中結果の間引き（フレーム全体で SPEAKING_INTERVAL_MS に 1 回まで）", () => {
  const setup = Effect.fn("setup")(function* (beforeSend: Effect.Effect<void> = Effect.void) {
    const frames: CaptionsFrame[] = [];
    let unreflected: { id: string; remark: SettledRemark }[] = [];
    const relay = yield* createSpeakingRelay({
      context: Effect.sync(() => ({ unreflected, held: [], intervals: [], previewLabel: () => "相手 A" })),
      send: (f) => Effect.andThen(beforeSend, Effect.sync(() => frames.push(f))),
    });
    return { relay, frames, setUnreflected: (r: typeof unreflected) => (unreflected = r) };
  });

  it.effect("間隔内に続けて届いた途中結果は、先頭の 1 件をすぐ送り、残りは間隔が過ぎたときに最後の値を 1 件だけ送る", () =>
    Effect.gen(function* () {
      const { relay, frames } = yield* setup();

      yield* relay.partial(partialOf("相手", "あ"));
      expect(frames.map(lastTextsOf)).toEqual([["あ"]]);
      yield* TestClock.adjust(100);
      yield* relay.partial(partialOf("相手", "あい"));
      yield* TestClock.adjust(100);
      yield* relay.partial(partialOf("相手", "あいう"));
      expect(frames).toHaveLength(1);

      yield* TestClock.adjust(SPEAKING_INTERVAL_MS - 200 - 1);
      expect(frames).toHaveLength(1);
      yield* TestClock.adjust(1);
      expect(frames.map(lastTextsOf)).toEqual([["あ"], ["あいう"]]);

      yield* TestClock.adjust(SPEAKING_INTERVAL_MS * 3);
      expect(frames).toHaveLength(2);
    }));

  it.effect("間隔が過ぎてから届いた途中結果は、待たずにすぐ送る", () =>
    Effect.gen(function* () {
      const { relay, frames } = yield* setup();

      yield* relay.partial(partialOf("相手", "あ"));
      yield* TestClock.adjust(SPEAKING_INTERVAL_MS);
      yield* relay.partial(partialOf("相手", "あい"));

      expect(frames.map(lastTextsOf)).toEqual([["あ"], ["あい"]]);
    }));

  it.effect("両トラックの吹き出しを 1 本のフレームで送る。どちらのトラックの途中結果も、1 本の間引きに数える", () =>
    Effect.gen(function* () {
      const { relay, frames } = yield* setup();

      yield* relay.partial(partialOf("相手", "あ", 10));
      yield* TestClock.adjust(100);
      yield* relay.partial(partialOf("自分", "い", 11));
      expect(frames).toHaveLength(1);
      yield* TestClock.adjust(SPEAKING_INTERVAL_MS);

      expect(lastTexts(frames)).toEqual(["あ", "い"]);
      expect(frames).toHaveLength(2);
    }));

  it.effect("予約した送信は、予約した時点ではなく送る時点の最新の未反映の発言と途中結果を合成する", () =>
    Effect.gen(function* () {
      const { relay, frames, setUnreflected } = yield* setup();

      yield* relay.partial(partialOf("相手", "あ", 50));
      yield* TestClock.adjust(100);
      yield* relay.partial(partialOf("相手", "あい", 50));
      setUnreflected([spoken(1, "相手", "確定した発言")]);
      yield* TestClock.adjust(SPEAKING_INTERVAL_MS);

      expect(lastTexts(frames)).toEqual(["確定した発言", "あい"]);
    }));

  it.effect("発言が届いたときは、間隔を待たずにすぐ送る", () =>
    Effect.gen(function* () {
      const { relay, frames, setUnreflected } = yield* setup();
      yield* relay.partial(partialOf("相手", "あ", 50));
      yield* TestClock.adjust(10);
      const item = spoken(1, "相手", "確定した発言");
      setUnreflected([item]);

      yield* relay.remark(item.remark.track);

      expect(lastTexts(frames)).toContain("確定した発言");
    }));

  it.effect("clear は予約を取り消して空の並びを送り、以後も送れる。stop は空の並びを送り、以後は何も送らない", () =>
    Effect.gen(function* () {
      const { relay, frames } = yield* setup();
      yield* relay.partial(partialOf("相手", "あ"));
      yield* TestClock.adjust(100);
      yield* relay.partial(partialOf("相手", "あい"));
      frames.length = 0;

      yield* relay.clear;
      expect(frames).toEqual([{ type: "captions", bubbles: [] }]);
      yield* TestClock.adjust(SPEAKING_INTERVAL_MS * 2);
      expect(frames).toHaveLength(1);
      yield* relay.partial(partialOf("相手", "う"));
      expect(lastTexts(frames)).toEqual(["う"]);

      frames.length = 0;
      yield* relay.stop;
      expect(frames).toEqual([{ type: "captions", bubbles: [] }]);
      frames.length = 0;
      yield* TestClock.adjust(SPEAKING_INTERVAL_MS * 5);
      yield* relay.partial(partialOf("相手", "え"));
      yield* relay.flushAll;
      expect(frames).toEqual([]);
    }));

  it.effect("clear が先行送信を待つ間に届いた途中結果は、空フレームの後に予約送信する", () =>
    Effect.gen(function* () {
      const entered = yield* Deferred.make<void>();
      const release = yield* Deferred.make<void>();
      const { relay, frames } = yield* setup(Effect.andThen(Deferred.succeed(entered, undefined), Deferred.await(release)));

      const sending = yield* Effect.forkChild(relay.partial(partialOf("相手", "古い途中")), { startImmediately: true });
      yield* Deferred.await(entered);
      const clearing = yield* Effect.forkChild(relay.clear, { startImmediately: true });
      yield* relay.partial(partialOf("自分", "新しい途中"));
      yield* Deferred.succeed(release, undefined);
      yield* Fiber.join(sending);
      yield* Fiber.join(clearing);
      yield* TestClock.adjust(SPEAKING_INTERVAL_MS);

      expect(frames.map(lastTextsOf)).toEqual([["古い途中"], [], ["新しい途中"]]);
    }));

  it.effect("送る途中で譲って送信が重なっても、最後に送る字幕は最新の発言と途中結果から作る", () =>
    Effect.gen(function* () {
      const frames: CaptionsFrame[] = [];
      let unreflected: { id: string; remark: SettledRemark }[] = [spoken(1, "相手", "古い確定")];
      const entered = yield* Deferred.make<void>();
      const release = yield* Deferred.make<void>();
      let first = true;
      const relay = yield* createSpeakingRelay({
        context: Effect.sync(() => ({ unreflected, held: [], intervals: [], previewLabel: () => "相手 A" })),
        send: (frame) => Effect.gen(function* () {
          if (first) {
            first = false;
            yield* Deferred.succeed(entered, undefined);
            yield* Deferred.await(release);
          }
          frames.push(frame);
        }),
      });

      const sending = yield* Effect.forkChild(relay.remark("相手"), { startImmediately: true });
      yield* Deferred.await(entered);
      unreflected = [spoken(5, "相手", "新しい確定")];
      yield* relay.partial(partialOf("相手", "新しい途中", 70));
      const flushing = yield* Effect.forkChild(relay.flushAll, { startImmediately: true });
      yield* Deferred.succeed(release, undefined);
      yield* Fiber.join(sending);
      yield* Fiber.join(flushing);

      expect(lastTexts(frames)).toEqual(["新しい確定", "新しい途中"]);
    }));
});

const lastTextsOf = (frame: CaptionsFrame) => frame.bubbles.map((b) => b.text);
