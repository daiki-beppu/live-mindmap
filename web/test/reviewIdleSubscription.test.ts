import { Effect, Fiber, Option, Stream } from "effect";
import { TestClock } from "effect/testing";
import { describe, expect, it } from "vitest";
import { makeContext } from "../src/app/review/context.ts";
import { init, makeUpdate, type ReviewModel as Model } from "../src/app/review/main.ts";
import { ReviewMessage as Message } from "../src/app/review/message.ts";
import { MapSurfaceMessage } from "../src/app/mapSurface/message.ts";
import { idleElapsedStream } from "../src/app/mapSurface/subscription.ts";
import { makeSubscriptions, REVIEW_IDLE_MS } from "../src/app/review/subscription.ts";

const events = [
  { at: "a", type: "start", title: "定例" },
  { at: "x", type: "remark", remark: { id: "r1", track: "相手", start: 5, end: 10, text: "採用の話をします。" } },
  { at: "x", type: "diff", input: { recent: [], fresh: ["r1"], nodeCount: 0 }, ops: [{ op: "add", ref: "t1", parent: "root", kind: "議題", text: "採用", evidence: ["r1"] }], dropped: [] },
];
const context = makeContext(events);
const update = makeUpdate(context);
const subscriptions = makeSubscriptions(context);
const surface = (message: MapSurfaceMessage) => message;
const wheel = (deltaY: number) => surface(MapSurfaceMessage.WheeledMapSurface({ x: 0, y: 0, deltaX: 0, deltaY, deltaMode: 0, shiftKey: false, ctrlKey: false, metaKey: false, timeStamp: 0 }));
const measured = (m: Model): Model => update(m, surface(MapSurfaceMessage.MeasuredMapSurface({ width: 800, height: 600, cssNodeHeights: { root: 40, t1: 40 } }))).model;
const idleMessage = () => MapSurfaceMessage.ElapsedIdleTime();

const idleSubOf = (m: Model) => subscriptions(m).find((s): s is Exclude<typeof s, false> => s !== false && s.name === "idle");

describe("見返しの 10 秒のタイマー: 開く条件と計り直し", () => {
  it("待つ時間は 10,000ms（React 版の REVIEW_IDLE_MS と同じ）", () => {
    expect(REVIEW_IDLE_MS).toBe(10_000);
  });

  it("止めている（manual）間だけ待つ。自動のとき・全体を見ているときは待たない", () => {
    const auto = measured(init(context));
    expect(idleSubOf(auto)).toBeUndefined();
    const manual = update(auto, wheel(100)).model;
    expect(manual.mapSurface.camera.mode).toBe("manual");
    expect(idleSubOf(manual)).toBeDefined();
    const overview = update(auto, surface(MapSurfaceMessage.PressedViewKey({ key: "F", metaKey: false, ctrlKey: false, altKey: false }))).model;
    expect(overview.mapSurface.camera.mode).toBe("overview");
    expect(idleSubOf(overview)).toBeUndefined();
  });

  it("人が動かすたびに依存が変わり（計り直し）、E・選択では変わらない（計り直さない）", () => {
    const first = update(measured(init(context)), wheel(100)).model;
    const again = update(first, wheel(100)).model;
    const keyOf = (m: Model) => idleSubOf(m)?.key;
    expect(keyOf(again)).not.toEqual(keyOf(first));
    const afterSide = update(again, surface(MapSurfaceMessage.PressedSideKey({ metaKey: false, ctrlKey: false, altKey: false }))).model;
    expect(keyOf(afterSide)).toEqual(keyOf(again));
    const afterSelect = update(again, surface(MapSurfaceMessage.ClickedNodeButton({ nodeId: "t1", clientX: 0, clientY: 0 }))).model;
    expect(keyOf(afterSelect)).toEqual(keyOf(again));
  });
});

describe("見返しの 10 秒のタイマー: キーの一覧の開閉での計り直し", () => {
  const key = (id: "?" | "Escape" | "E" | "C", modifiers: { metaKey?: boolean; ctrlKey?: boolean; altKey?: boolean } = {}) =>
    Message.PressedKey({ key: id, metaKey: false, ctrlKey: false, altKey: false, ...modifiers });
  const keyOf = (m: Model) => idleSubOf(m)?.key;
  const manual = (): Model => {
    const m = update(measured(init(context)), wheel(100)).model;
    expect(m.mapSurface.camera.mode).toBe("manual");
    return m;
  };
  const expectSameViewing = (after: Model, before: Model) => {
    expect(after.mapSurface.viewing).toEqual(before.mapSurface.viewing);
    expect(after.mapSurface.camera.viewport).toEqual(before.mapSurface.camera.viewport);
  };

  it("? で開くと依存が変わり（待つ状態は保つ）、mode・viewport・選択は変わらない", () => {
    const before = manual();
    const after = update(before, key("?")).model;
    expect(after.keyListOpen).toBe(true);
    expect(keyOf(after)).not.toEqual(keyOf(before));
    expect(idleSubOf(after)).toBeDefined();
    expectSameViewing(after, before);
  });

  it("? で閉じると依存が変わる", () => {
    const opened = update(manual(), key("?")).model;
    const closed = update(opened, key("?")).model;
    expect(closed.keyListOpen).toBe(false);
    expect(keyOf(closed)).not.toEqual(keyOf(opened));
    expectSameViewing(closed, opened);
  });

  it("一覧が開いた状態の Escape で閉じると依存が変わり、選択は残る", () => {
    const selected = update(manual(), surface(MapSurfaceMessage.ClickedNodeButton({ nodeId: "t1", clientX: 0, clientY: 0 }))).model;
    const opened = update(selected, key("?")).model;
    expect(Option.isSome(opened.mapSurface.viewing.selection)).toBe(true);
    const closed = update(opened, key("Escape")).model;
    expect(closed.keyListOpen).toBe(false);
    expect(closed.mapSurface.viewing.selection).toEqual(opened.mapSurface.viewing.selection);
    expect(keyOf(closed)).not.toEqual(keyOf(opened));
    expectSameViewing(closed, opened);
  });

  it("速さのメニューが開いているときの Escape はメニューを閉じるだけで、依存は変わらず、一覧は開いたまま", () => {
    const opened = update(manual(), key("?")).model;
    const withMenu = { ...opened, rateMenuOpen: true };
    const after = update(withMenu, key("Escape")).model;
    expect(after.rateMenuOpen).toBe(false);
    expect(after.keyListOpen).toBe(true);
    expect(keyOf(after)).toEqual(keyOf(withMenu));
  });

  it("修飾キー付きの ? では何も起きない。E・C では計り直さない", () => {
    const before = manual();
    for (const modifiers of [{ metaKey: true }, { ctrlKey: true }, { altKey: true }]) {
      const after = update(before, key("?", modifiers)).model;
      expect(after, JSON.stringify(modifiers)).toEqual(before);
    }
    for (const id of ["E", "C"] as const) expect(keyOf(update(before, key(id)).model), id).toEqual(keyOf(before));
  });

  it("開閉から 10,000ms 経つと自動に戻る（開閉の前の待ちは無効になる）", async () => {
    const before = manual();
    const opened = update(before, key("?")).model;
    const afterIdle = update(opened, idleMessage()).model;
    expect(afterIdle.mapSurface.camera.mode).toBe("auto");
    expect(idleSubOf(opened)).toBeDefined();
    expect(keyOf(opened)).not.toEqual(keyOf(before));
  });
});

describe("見返しの 10 秒のタイマー: stream", () => {
  const waitUntil = Effect.fnUntraced(function* (condition: () => boolean, description: string) {
    const deadline = performance.now() + 2000;
    while (!condition()) {
      if (performance.now() >= deadline) return yield* Effect.die(new Error(`待機期限: ${description}`));
      yield* Effect.yieldNow;
    }
  });
  const run = (deps: { isWaiting: boolean; stamp: number }, body: (collected: Array<typeof Message.Type>, fiber: Fiber.Fiber<void, unknown>) => Effect.Effect<void>) =>
    Effect.runPromise(
      Effect.gen(function* () {
        const collected: Array<typeof Message.Type> = [];
        const clock = yield* TestClock.testClockWith((testClock) => Effect.succeed(testClock));
        const stream = Stream.map(idleElapsedStream({ isWaiting: deps.isWaiting, afterMs: REVIEW_IDLE_MS }), (message) => message);
        const fiber = yield* Effect.forkChild(Stream.runForEach(stream, (m) => Effect.sync(() => void collected.push(m))));
        if (deps.isWaiting) {
          yield* waitUntil(() => clock.stateUnsafe().sleeps.some(([at]) => at === REVIEW_IDLE_MS), "idle timer の登録");
        } else {
          yield* waitUntil(() => fiber.pollUnsafe() !== undefined, "待たない stream の完了");
        }
        yield* body(collected, fiber);
        yield* Fiber.interrupt(fiber);
      }).pipe(Effect.provide(TestClock.layer())),
    );

  it("待つ間は、9,999ms では何も出さず、10,000ms ちょうどで ElapsedIdleTime を 1 回出す", async () => {
    await run({ isWaiting: true, stamp: 1 }, (collected) =>
      Effect.gen(function* () {
        yield* TestClock.adjust(REVIEW_IDLE_MS - 1);
        expect(collected).toEqual([]);
        yield* TestClock.adjust(1);
        expect(collected).toEqual([idleMessage()]);
        yield* TestClock.adjust(REVIEW_IDLE_MS * 3);
        expect(collected).toEqual([idleMessage()]);
      }),
    );
  });

  it("待たない（止めていない）ときは、時間が経っても何も出さない", async () => {
    await run({ isWaiting: false, stamp: 1 }, (collected) =>
      Effect.gen(function* () {
        yield* TestClock.adjust(REVIEW_IDLE_MS * 6);
        expect(collected).toEqual([]);
      }),
    );
  });

  it("待っている最中に止める（依存が変わって作り直される）と、その待ちは出さない", async () => {
    await run({ isWaiting: true, stamp: 1 }, (collected, fiber) =>
      Effect.gen(function* () {
        yield* TestClock.adjust(REVIEW_IDLE_MS - 1);
        yield* Fiber.interrupt(fiber);
        yield* TestClock.adjust(REVIEW_IDLE_MS * 3);
        expect(collected).toEqual([]);
      }),
    );
  });
});
