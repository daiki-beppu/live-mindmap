import { describe, expect, it } from "@effect/vitest";
import { Deferred, Effect, Fiber, Layer } from "effect";
import { TestClock } from "effect/testing";
import { DiffUpdatePaused, makeSession, playback, type DiffInput, type DiffOutput, type LogEvent, type PlaybackScreen, type Remark } from "../src/core/index.ts";
import { collectLog, logLayer, settleUntil, updaterLayer, type UpdateFailure } from "./fixtures/sessionLayers.ts";

const remarks: Remark[] = [
  { id: "r1", track: "相手", start: 0.5, end: 9.8, text: "a" },
  { id: "r2", track: "相手", start: 9.8, end: 19.2, text: "b" },
  { id: "r3", track: "相手", start: 19.2, end: 28.0, text: "c" },
];

const setup = Effect.fn("setup")(function* (order: string[]) {
  const update = (input: DiffInput): Effect.Effect<DiffOutput, UpdateFailure> =>
    Effect.sync(() => {
      order.push(`diff:${input.fresh.map((u) => u.id).join("+")}`);
      return { ops: [] };
    });
  const log = logLayer((e) =>
    Effect.sync(() => {
      if (e.type === "remark") order.push(`push:${e.remark.id}`);
    }),
  );
  return yield* makeSession({ title: "定例" }).pipe(Effect.provide(Layer.merge(updaterLayer(update), log)));
});

describe("再生", () => {
  it.effect("等速: 発言の end の差だけ待ってから流す（最初は 0 からの差）", () =>
    Effect.gen(function* () {
      const order: string[] = [];
      const sleep = (ms: number) =>
        Effect.gen(function* () {
          order.push(`sleep:${Math.round(ms)}`);
          yield* TestClock.adjust(ms);
        });
      yield* playback(yield* setup(order), remarks, { sleep });
      const sleeps = order.filter((s) => s.startsWith("sleep:"));
      expect(sleeps).toEqual(["sleep:9800", "sleep:9400", "sleep:8800"]);
      expect(order.filter((s) => !s.startsWith("diff:"))).toEqual([
        "sleep:9800", "push:r1", "sleep:9400", "push:r2", "sleep:8800", "push:r3",
      ]);
    }));

  it.effect("等速: 発言を入れる処理に使った時間を次の待ちから引く", () =>
    Effect.gen(function* () {
      const sleeps: number[] = [];
      const update = (): Effect.Effect<DiffOutput, UpdateFailure> => Effect.succeed({ ops: [] });
      const log = logLayer((event) => event.type === "remark" ? Effect.asVoid(TestClock.adjust(500)) : Effect.void);
      const session = yield* makeSession({ title: "定例" }).pipe(Effect.provide(Layer.merge(updaterLayer(update), log)));
      const sleep = (ms: number) =>
        Effect.gen(function* () {
          sleeps.push(Math.round(ms));
          yield* TestClock.adjust(ms);
        });
      yield* playback(session, [
        { id: "r1", track: "相手", start: 0, end: 2, text: "a" },
        { id: "r2", track: "相手", start: 2, end: 6, text: "b" },
      ], { sleep });
      expect(sleeps).toEqual([2000, 3500]);
    }));

  it.effect("等速: 流した発言は最後の flush で取りこぼさず差分更新に渡る", () =>
    Effect.gen(function* () {
      const order: string[] = [];
      yield* playback(yield* setup(order), remarks, { sleep: () => Effect.void });
      const diffs = order.filter((s) => s.startsWith("diff:")).join(",").replaceAll("diff:", "").split(/[,+]/);
      expect(diffs.sort()).toEqual(["r1", "r2", "r3"]);
    }));

  it.effect("等速: 差分更新の呼び出しの完了を待たずに次の待ちへ進む（ライブと同じ呼び出し方）", () =>
    Effect.gen(function* () {
      const gate = yield* Deferred.make<void>();
      const calls: string[][] = [];
      let sleepCount = 0;
      const update = (input: DiffInput): Effect.Effect<DiffOutput, UpdateFailure> =>
        Effect.gen(function* () {
          calls.push(input.fresh.map((u) => u.id));
          yield* Deferred.await(gate);
          return { ops: [] };
        });
      const session = yield* makeSession({ title: "定例" }).pipe(Effect.provide(Layer.merge(updaterLayer(update), logLayer(() => Effect.void))));
      yield* playback(session, remarks, {
        sleep: () =>
          Effect.gen(function* () {
            sleepCount++;
            if (sleepCount === 3) yield* Deferred.succeed(gate, undefined);
          }),
      });
      expect(sleepCount).toBe(3);
      expect(calls[0]).toEqual(["r1"]);
      expect(calls.flat()).toEqual(["r1", "r2", "r3"]);
    }));

  it.effect("待ち時間なし（sleep を渡さない）: sleep せず、2 発言ごとにまとめて呼び、その呼び出しの終わりを待つ", () =>
    Effect.gen(function* () {
      const order: string[] = [];
      yield* playback(yield* setup(order), remarks);
      expect(order).toEqual(["push:r1", "push:r2", "diff:r1+r2", "push:r3", "diff:r3"]);
    }));

  it.effect("待ち時間なし: noop 発言は件数に入れず、次の差分更新対象を同じ呼び出しへ詰める", () =>
    Effect.gen(function* () {
      const order: string[] = [];
      const input: Remark[] = [
        { id: "r1", track: "相手", start: 0, end: 1, text: "進め方を相談する" },
        { id: "r2", track: "相手", start: 1, end: 2, text: "助かります" },
        { id: "f", track: "相手", start: 2, end: 2, text: "はい" },
        { id: "d", track: "相手", start: 2, end: 2, text: "重複", duplicate: true },
        { id: "r3", track: "相手", start: 2, end: 3, text: "次の対応を確認する" },
        { id: "r4", track: "相手", start: 3, end: 4, text: "残りを整理する" },
      ];
      yield* playback(yield* setup(order), input);
      expect(order).toEqual(["push:r1", "push:r2", "push:f", "push:d", "push:r3", "diff:r1+r3", "push:r4", "diff:r4"]);
    }));

  it.effect("待ち時間なし: 同じまとめの中の言い直しも件数に入れない", () =>
    Effect.gen(function* () {
      const order: string[] = [];
      const input: Remark[] = [
        { id: "r1", track: "相手", start: 0, end: 1, text: "全体の雰囲気は悪くない感じ" },
        { id: "r2", track: "相手", start: 1, end: 2, text: "全体の雰囲気は、悪くない感じ。" },
        { id: "r3", track: "相手", start: 2, end: 3, text: "次の対応を確認する" },
      ];
      yield* playback(yield* setup(order), input);
      expect(order).toEqual(["push:r1", "push:r2", "push:r3", "diff:r1+r3"]);
    }));

  describe("差分更新の一時停止", () => {
    const paused = new DiffUpdatePaused({ reason: "Claude の利用上限", message: "上限", retryAt: 1000 });
    const limitedSession = Effect.fnUntraced(function* (calls: string[][], events: LogEvent[], pauseAt = 1) {
      const update = (input: DiffInput): Effect.Effect<DiffOutput, UpdateFailure> =>
        Effect.suspend(() => {
          calls.push(input.fresh.map((u) => u.id));
          return calls.length === pauseAt ? Effect.fail(paused) : Effect.succeed({ ops: [] });
        });
      return yield* makeSession({ title: "定例" }).pipe(Effect.provide(Layer.merge(updaterLayer(update), collectLog(events))));
    });

    it.effect("wait: 再開まで次の発言を入れず、再開後は残りを反映して終える", () =>
      Effect.gen(function* () {
        const calls: string[][] = [];
        const events: LogEvent[] = [];
        const session = yield* limitedSession(calls, events);
        const playing = yield* playback(session, remarks, { pause: "wait" }).pipe(Effect.forkChild);
        yield* settleUntil(() => events.some((e) => e.type === "diff-update-paused"));
        expect(calls).toEqual([["r1", "r2"]]);
        expect(events.filter((e) => e.type === "remark")).toHaveLength(2);
        yield* TestClock.adjust(1200);
        yield* Fiber.join(playing);
        expect(calls).toEqual([["r1", "r2"], ["r1", "r2"], ["r3"]]);
        expect(events.filter((e) => e.type === "diff-update-resumed")).toHaveLength(1);
      }));

    it.effect("wait: 画像の読み込み中に一時停止したら、再開後にだけ共有画面を入れる", () =>
      Effect.gen(function* () {
        const events: LogEvent[] = [];
        const loading = yield* Deferred.make<void>();
        let calls = 0;
        const update = (): Effect.Effect<DiffOutput, UpdateFailure> => Effect.gen(function* () {
          if (++calls === 1) {
            yield* Deferred.await(loading);
            return yield* Effect.fail(paused);
          }
          return { ops: [] };
        });
        const session = yield* makeSession({ title: "定例" }).pipe(Effect.provide(Layer.merge(updaterLayer(update), collectLog(events))));
        const load = Effect.gen(function* () {
          yield* Deferred.succeed(loading, undefined);
          yield* session.idle;
          return new Uint8Array([1]);
        });
        const playing = yield* playback(session, remarks.slice(0, 1), {
          pause: "wait", sleep: () => Effect.void, screens: [{ start: 10, image: { id: "s10", load } }],
        }).pipe(Effect.forkChild);
        yield* settleUntil(() => events.some((e) => e.type === "diff-update-paused"));
        yield* TestClock.adjust(1200);
        yield* Fiber.join(playing);
        expect(events.map((e) => e.type).filter((type) => type === "screen" || type === "diff-update-resumed"))
          .toEqual(["diff-update-resumed", "screen"]);
      }));

    it.effect("wait: 最後の呼び出しが一時停止しても、書き出し前に再開を待つ", () =>
      Effect.gen(function* () {
        const calls: string[][] = [];
        const events: LogEvent[] = [];
        const session = yield* limitedSession(calls, events, 2);
        const playing = yield* playback(session, remarks, { pause: "wait" }).pipe(Effect.forkChild);
        yield* settleUntil(() => events.some((e) => e.type === "diff-update-paused"));
        expect(calls).toEqual([["r1", "r2"], ["r3"]]);
        yield* TestClock.adjust(1200);
        yield* Fiber.join(playing);
        expect(calls).toEqual([["r1", "r2"], ["r3"], ["r3"]]);
      }));

    it.effect("fail: 再試行を待たず PlaybackPaused で止め、次の発言を入れない", () =>
      Effect.gen(function* () {
        const calls: string[][] = [];
        const events: LogEvent[] = [];
        const failure = yield* playback(yield* limitedSession(calls, events), remarks, { pause: "fail" }).pipe(Effect.flip);
        expect(failure._tag).toBe("PlaybackPaused");
        expect(calls).toEqual([["r1", "r2"]]);
        expect(events.filter((e) => e.type === "remark")).toHaveLength(2);
      }));
  });

  describe("共有画面の変化（screens）", () => {
    const shot = (start: number, onLoad: () => void = () => {}): PlaybackScreen<never> => ({
      start,
      image: { id: `s${start}`, load: Effect.sync(() => { onLoad(); return new Uint8Array([start]); }) },
    });

    const setupWithScreens = Effect.fn("setupWithScreens")(function* (order: string[]) {
      const update = (input: DiffInput): Effect.Effect<DiffOutput, UpdateFailure> =>
        Effect.sync(() => {
          order.push(`diff:${input.fresh.map((u) => u.id).join("+")}${input.screens ? `[${input.screens.map((s) => s.start).join(",")}]` : ""}`);
          return { ops: [] };
        });
      const log = logLayer((e) =>
        Effect.sync(() => {
          if (e.type === "remark") order.push(`push:${e.remark.id}`);
          if (e.type === "screen") order.push(`screen:${e.start}`);
        }),
        () => Effect.void,
        () => Effect.succeed(new Uint8Array()),
      );
      return yield* makeSession({ title: "定例" }).pipe(Effect.provide(Layer.merge(updaterLayer(update), log)));
    });

    it.effect("待ち時間なし: 発言を入れる前に、その発言の start までに映り始めた変化をすべて入れる（start ちょうども含む）。残りは最後の発言の後に入る（もう渡す発言が無いので、差分更新には添わない）", () =>
      Effect.gen(function* () {
        const order: string[] = [];
        yield* playback(yield* setupWithScreens(order), remarks, { screens: [shot(0), shot(9.8), shot(10), shot(25)] });
        expect(order).toEqual([
          "screen:0", "push:r1", "diff:r1[0]",
          "screen:9.8", "push:r2", "diff:r2",
          "screen:10", "push:r3", "diff:r3[9.8]",
          "screen:25",
        ]);
      }));

    it.effect("画像は変化を入れる直前に作る（全件を先にまとめて作らない）", () =>
      Effect.gen(function* () {
        const order: string[] = [];
        const loading = (start: number) => shot(start, () => order.push(`load:${start}`));
        yield* playback(yield* setupWithScreens(order), remarks, { screens: [loading(0), loading(9.8), loading(10), loading(25)] });
        expect(order).toEqual([
          "load:0", "screen:0", "push:r1", "diff:r1[0]",
          "load:9.8", "screen:9.8", "push:r2", "diff:r2",
          "load:10", "screen:10", "push:r3", "diff:r3[9.8]",
          "load:25", "screen:25",
        ]);
      }));

    it.effect("渡す変化は start の昇順でなくても、時刻の早いものから入る", () =>
      Effect.gen(function* () {
        const order: string[] = [];
        yield* playback(yield* setupWithScreens(order), remarks, { screens: [shot(9), shot(1)] });
        expect(order.filter((s) => s.startsWith("screen:"))).toEqual(["screen:1", "screen:9"]);
      }));

    it.effect("変化を入れた後は呼び出しの終わりを待たない（等速でも、呼び出し中に変化が入って先へ進む）", () =>
      Effect.gen(function* () {
        const gate = yield* Deferred.make<void>();
        const calls: string[][] = [];
        const update = (input: DiffInput): Effect.Effect<DiffOutput, UpdateFailure> =>
          Effect.gen(function* () {
            calls.push(input.fresh.map((u) => u.id));
            yield* Deferred.await(gate);
            return { ops: [] };
          });
        const log = logLayer(
          (e) => (e.type === "remark" && e.remark.id === "r3" ? Deferred.succeed(gate, undefined).pipe(Effect.asVoid) : Effect.void),
          () => Effect.void,
          () => Effect.succeed(new Uint8Array()),
        );
        const session = yield* makeSession({ title: "定例" }).pipe(Effect.provide(Layer.merge(updaterLayer(update), log)));
        yield* playback(session, remarks, { sleep: () => Effect.void, screens: [shot(9.9)] });
        expect(calls[0]).toEqual(["r1"]);
        expect(calls.flat()).toEqual(["r1", "r2", "r3"]);
      }), 3000);

    it.effect("screens を渡さない再生でも変化の口は呼ばない", () =>
      Effect.gen(function* () {
        const order: string[] = [];
        yield* playback(yield* setupWithScreens(order), remarks);
        expect(order).toEqual(["push:r1", "push:r2", "diff:r1+r2", "push:r3", "diff:r3"]);
      }));
  });

  describe("screen-off と等速の変化", () => {
    const shot = (start: number): PlaybackScreen<never> => ({
      start,
      image: { id: `s${start}`, load: Effect.succeed(new Uint8Array([start])) },
    });
    const off = (start: number, reason: "指定" | "許可なし"): PlaybackScreen<never> => ({ start, reason });

    const setupWithOff = Effect.fn("setupWithOff")(function* (order: string[]) {
      const update = (input: DiffInput): Effect.Effect<DiffOutput, UpdateFailure> =>
        Effect.sync(() => {
          order.push(`diff:${input.fresh.map((u) => u.id).join("+")}${input.screens ? `[${input.screens.map((s) => s.start).join(",")}]` : ""}`);
          return { ops: [] };
        });
      const log = logLayer(
        (e) =>
          Effect.sync(() => {
            if (e.type === "remark") order.push(`push:${e.remark.id}`);
            if (e.type === "screen") order.push(`screen:${e.start}`);
            if (e.type === "screen-off") order.push(`off:${e.start}:${e.reason}`);
          }),
        () => Effect.void,
        () => Effect.succeed(new Uint8Array()),
      );
      return yield* makeSession({ title: "定例" }).pipe(Effect.provide(Layer.merge(updaterLayer(update), log)));
    });

    it.effect("待ち時間なし: screen-off は渡した start・reason のまま、screen と同じ並びで発言の前に入り、差分更新に添える画面には載らない", () =>
      Effect.gen(function* () {
        const order: string[] = [];
        yield* playback(yield* setupWithOff(order), remarks, {
          screens: [shot(0), off(9.8, "指定"), off(10, "許可なし"), shot(25)],
        });
        expect(order).toEqual([
          "screen:0", "push:r1", "diff:r1[0]",
          "off:9.8:指定", "push:r2", "diff:r2",
          "off:10:許可なし", "push:r3", "diff:r3",
          "screen:25",
        ]);
      }));

    it.effect("同じ start の screen と screen-off は、渡した順のまま入る（どちらが先でも）", () =>
      Effect.gen(function* () {
        const first: string[] = [];
        yield* playback(yield* setupWithOff(first), remarks, { screens: [off(5, "指定"), shot(5)] });
        expect(first.filter((s) => s.startsWith("screen:") || s.startsWith("off:"))).toEqual(["off:5:指定", "screen:5"]);

        const second: string[] = [];
        yield* playback(yield* setupWithOff(second), remarks, { screens: [shot(5), off(5, "許可なし")] });
        expect(second.filter((s) => s.startsWith("screen:") || s.startsWith("off:"))).toEqual(["screen:5", "off:5:許可なし"]);
      }));

    it.effect("最後の発言の後に残る screen-off も、最後の発言の後に入る（渡す発言が無いので、差分更新は増えない）", () =>
      Effect.gen(function* () {
        const order: string[] = [];
        yield* playback(yield* setupWithOff(order), remarks, { screens: [off(100, "許可なし")] });
        expect(order).toEqual(["push:r1", "push:r2", "diff:r1+r2", "push:r3", "diff:r3", "off:100:許可なし"]);
      }));

    const gapped: Remark[] = [
      { id: "r1", track: "相手", start: 0, end: 2, text: "a" },
      { id: "r2", track: "相手", start: 10, end: 12, text: "b" },
    ];
    const sleeper = (order: string[]) => (ms: number) =>
      Effect.gen(function* () {
        order.push(`sleep:${Math.round(ms)}`);
        yield* TestClock.adjust(ms);
      });
    const withoutDiff = (order: string[]) => order.filter((s) => !s.startsWith("diff:"));

    for (const [name, change, line] of [
      ["screen", shot(6), "screen:6"],
      ["screen-off", off(6, "指定"), "off:6:指定"],
    ] as const) {
      it.effect(`等速: ${name} は、発言と同じ時計で start まで待ってから入る（待ちの合計は発言の end と変わらない）`, () =>
        Effect.gen(function* () {
          const order: string[] = [];
          yield* playback(yield* setupWithOff(order), gapped, { sleep: sleeper(order), screens: [change] });
          expect(withoutDiff(order)).toEqual(["sleep:2000", "push:r1", "sleep:4000", line, "sleep:6000", "push:r2"]);
        }));
    }

    it.effect("等速: すでに過ぎた時刻の変化は待たず、時計も戻さない", () =>
      Effect.gen(function* () {
        const order: string[] = [];
        yield* playback(yield* setupWithOff(order), gapped, { sleep: sleeper(order), screens: [shot(1)] });
        expect(withoutDiff(order)).toEqual(["sleep:2000", "push:r1", "screen:1", "sleep:10000", "push:r2"]);
      }));

    it.effect("等速: 終了時刻が逆順の発言の後でも、負の待ちをせず時計も戻さない（変化は時刻の差の分だけ待って入る）", () =>
      Effect.gen(function* () {
        const order: string[] = [];
        const unordered: Remark[] = [
          { id: "rA", track: "相手", start: 0, end: 10, text: "a" },
          { id: "rB", track: "相手", start: 1, end: 2, text: "b" },
          { id: "rC", track: "相手", start: 13, end: 14, text: "c" },
        ];
        yield* playback(yield* setupWithOff(order), unordered, { sleep: sleeper(order), screens: [shot(12), off(13, "指定")] });
        expect(withoutDiff(order)).toEqual([
          "sleep:10000", "push:rA",
          "push:rB",
          "sleep:2000", "screen:12",
          "sleep:1000", "off:13:指定",
          "sleep:1000", "push:rC",
        ]);
      }));

    it.effect("等速: 最後の発言の後に残る変化も start まで待ってから入り、差分更新は発言ごとに入る", () =>
      Effect.gen(function* () {
        const order: string[] = [];
        yield* playback(yield* setupWithOff(order), gapped, { sleep: sleeper(order), screens: [shot(15), off(20, "許可なし")] });
        expect(withoutDiff(order)).toEqual([
          "sleep:2000", "push:r1",
          "sleep:10000", "push:r2",
          "sleep:3000", "screen:15",
          "sleep:5000", "off:20:許可なし",
        ]);
        expect(order.filter((s) => s.startsWith("diff:"))).toEqual(["diff:r1", "diff:r2"]);
      }));

    it.effect("等速: 変化を渡さないときの待ちは今までと同じ", () =>
      Effect.gen(function* () {
        const order: string[] = [];
        yield* playback(yield* setupWithOff(order), gapped, { sleep: sleeper(order), screens: [] });
        expect(withoutDiff(order)).toEqual(["sleep:2000", "push:r1", "sleep:10000", "push:r2"]);
      }));

    it.effect("待ち時間なし: 変化があっても sleep は呼ばない（変化の start が遠くても待たない）", () =>
      Effect.gen(function* () {
        const order: string[] = [];
        yield* playback(yield* setupWithOff(order), gapped, { screens: [shot(6), off(500, "指定")] });
        expect(order.some((s) => s.startsWith("sleep:"))).toBe(false);
        expect(withoutDiff(order)).toEqual(["push:r1", "screen:6", "push:r2", "off:500:指定"]);
        expect(order.filter((s) => s.startsWith("diff:"))).toEqual(["diff:r1", "diff:r2[6]"]);
      }));
  });
});
