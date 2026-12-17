import type { MeetingMessage } from "../src/app/meeting/message.ts";
import { Effect, Fiber, Stream } from "effect";
import { afterEach, describe, expect, it, vi } from "@effect/vitest";
import { bindingsOf } from "../src/app/keys/table.ts";
import { MapSurfaceMessage } from "../src/app/mapSurface/message.ts";
import { subscriptions } from "../src/app/meeting/subscription.ts";
import { element, eventOfBinding, keydown, keyup, fireKeyEvent, startKeyStream, type FakeKeyEvent, type KeyInit } from "./keysHarness.ts";
import { FIRST, frameMessage, HEIGHTS, init, Message, SIZE, snapshotMessage, surfaceMessage, update, type Model } from "./meetingHarness.ts";

const NO_MODIFIERS = { metaKey: false, ctrlKey: false, altKey: false };
const pressed = (key: string) => Message.PressedKey({ key: key as never, ...NO_MODIFIERS });

const run = (messages: ReadonlyArray<MeetingMessage>): Model => messages.reduce((model, next) => update(model, next).model, init(false));
const measured = surfaceMessage(MapSurfaceMessage.MeasuredMapSurface({ ...SIZE, cssNodeHeights: HEIGHTS }));
const shown = (): Model => run([snapshotMessage(FIRST), measured]);
const selected = (): Model => run([snapshotMessage(FIRST), measured, surfaceMessage(MapSurfaceMessage.ClickedNodeButton({ nodeId: "A", clientX: 0, clientY: 0 }))]);

afterEach(() => vi.unstubAllGlobals());

const subOf = (model: Model, name: string) =>
  subscriptions(model).find((s): s is Exclude<typeof s, false> => s !== false && s.name === name);
const keysSubOf = (model: Model) => subOf(model, "keys");
const voiceSubOf = (model: Model) => subOf(model, "reframeVoice");

const pressEachOn = Effect.fnUntraced(function* (model: Model, inits: readonly KeyInit[]) {
  const sub = keysSubOf(model);
  const stream: Stream.Stream<MeetingMessage> = sub ? (sub.stream as Stream.Stream<MeetingMessage>) : Stream.empty;
  const { doc, fiber, collected } = yield* startKeyStream(() => stream, { stubDocument: true });
  const perEvent: MeetingMessage[][] = [];
  for (const init of inits) {
    const event = keydown(init);
    const before = collected.messages.length;
    yield* fireKeyEvent(doc, event, collected);
    perEvent.push(collected.messages.slice(before));
  }
  yield* Fiber.interrupt(fiber);
  return { perEvent, listenersAfter: doc.listenerCount("keydown") };
});

const pressVoiceOn = Effect.fnUntraced(function* (model: Model, events: readonly FakeKeyEvent[]) {
  const sub = voiceSubOf(model);
  const stream: Stream.Stream<MeetingMessage> = sub ? (sub.stream as Stream.Stream<MeetingMessage>) : Stream.empty;
  const { doc, fiber, collected } = yield* startKeyStream(() => stream, { stubDocument: true, stubWindow: true });
  const perEvent: MeetingMessage[][] = [];
  for (const event of events) {
    const before = collected.messages.length;
    yield* fireKeyEvent(doc, event, collected);
    perEvent.push(collected.messages.slice(before));
  }
  yield* Fiber.interrupt(fiber);
  return { perEvent, listenersAfter: doc.listenerCount("keydown") + doc.listenerCount("keyup") };
});

describe("会議中の Subscription の keys", () => {
  it.effect("スナップショットが届くまで（待ち表示の間）は、どのキーも Message にならない", () => Effect.gen(function*() {
    const inits: KeyInit[] = [{ key: "f" }, { key: "e" }, { key: "?", shiftKey: true }, { key: "Escape" }];
    const { perEvent } = yield* pressEachOn(init(false), inits);
    expect(perEvent).toEqual([[], [], [], []]);
  }));

  it.effect("スナップショットが届いた後は、会議中の表のすべてのバインディングで PressedKey が 1 つだけ届く", () => Effect.gen(function*() {
    const bindings = bindingsOf("live");
    const doc = yield* pressEachOn(
      shown(),
      bindings.map((b) => {
        const e = eventOfBinding(b.keys);
        return { key: e.key, shiftKey: e.shiftKey, ctrlKey: e.ctrlKey, altKey: e.altKey, metaKey: e.metaKey };
      }),
    );
    bindings.forEach((b, i) => expect(doc.perEvent[i], b.keys).toEqual([pressed(b.key)]));
  }));

  it.effect("見返しのキー（Space・K・J・L・, . < > Home End）は、スナップショットが届いた後でも Message にならない（会議中の表に無い）", () => Effect.gen(function*() {
    const { perEvent } = yield* pressEachOn(shown(), [{ key: " " }, { key: "k" }, { key: "j" }, { key: "l" }, { key: "," }, { key: "." }, { key: "<", shiftKey: true }, { key: ">", shiftKey: true }, { key: "Home" }, { key: "End" }]);
    expect(perEvent.flat()).toEqual([]);
  }));

  it.effect("M は、スナップショットが届いた後なら PressedKey(M) になる。待ち表示の間は Message にならない", () => Effect.gen(function*() {
    expect((yield* pressEachOn(shown(), [{ key: "m" }, { key: "M", shiftKey: true }])).perEvent).toEqual([[pressed("M")], []]);
    expect((yield* pressEachOn(init(false), [{ key: "m" }])).perEvent).toEqual([[]]);
  }));

  it.effect("依存は選択の有無で変わる: ノードを選んだ時だけ、ノード本体のボタンの中の Enter が届く", () => Effect.gen(function*() {
    expect(keysSubOf(selected())?.key).not.toEqual(keysSubOf(shown())?.key);
    const inCircle: KeyInit[] = [{ key: "Enter", target: element("button", ["map-node__button"]) }];
    expect((yield* pressEachOn(shown(), inCircle)).perEvent).toEqual([[]]);
    expect((yield* pressEachOn(selected(), inCircle)).perEvent).toEqual([[pressed("Enter")]]);
  }));

  it("並べ替えたマップからタイムラインに切り替えると元のマップの選択を参照する", () => {
    const result = { title: "整理", lines: [{ indent: 0, text: "採用" }] };
    const done = frameMessage({ type: "reframe", status: "done", instruction: "分類", result });
    const reframed = update(selected(), done).model;
    expect(keysSubOf(reframed)?.key).toEqual(keysSubOf(shown())?.key);
    const timeline = (model: Model) => update(model, pressed("T")).model;
    expect(keysSubOf(timeline(reframed))?.key).toEqual(keysSubOf(timeline(selected()))?.key);
  });

  it("セッションの有無で keys Subscription が開閉する", () => {
    expect(keysSubOf(init(false))).toBeUndefined();
    expect(keysSubOf(shown())).toBeDefined();
  });

  it.effect("走り終えると、document の keydown の listener が残らない", () => Effect.gen(function*() {
    expect((yield* pressEachOn(shown(), [{ key: "f" }])).listenersAfter).toBe(0);
  }));
});

describe("会議中の Subscription の reframeVoice", () => {
  it.effect("R の keydown で開始、keyup で終了し、repeat では重ねて開始しない", () => Effect.gen(function*() {
    const result = yield* pressVoiceOn(shown(), [keydown({ key: "r" }), keydown({ key: "r", repeat: true }), keyup({ key: "r" })]);
    expect(result.perEvent.map((events) => events.map((event) => event._tag))).toEqual([["StartedReframeVoice"], [], ["EndedReframeVoice"]]);
    expect(result.listenersAfter).toBe(0);
  }));

  it.effect("同じミリ秒に R を離しても開始より新しい時刻で停止を送る", () => Effect.gen(function*() {
    const clock = vi.spyOn(Date, "now").mockReturnValue(100);
    try {
      const { perEvent } = yield* pressVoiceOn(shown(), [keydown({ key: "r" }), keyup({ key: "r" })]);
      expect(perEvent).toMatchObject([[{ at: 100 }], [{ at: 101 }]]);
    } finally {
      clock.mockRestore();
    }
  }));

  it.effect("日本語入力で全角や Process として届く R でも始められる", () => Effect.gen(function*() {
    const fullWidth = yield* pressVoiceOn(shown(), [keydown({ key: "Ｒ", code: "KeyR" }), keyup({ key: "Ｒ", code: "KeyR" })]);
    expect(fullWidth.perEvent.map((events) => events.map((event) => event._tag))).toEqual([["StartedReframeVoice"], ["EndedReframeVoice"]]);

    const process = yield* pressVoiceOn(shown(), [keydown({ key: "Process", code: "KeyR", isComposing: true }), keyup({ key: "Process", code: "KeyR", shiftKey: true, isComposing: true })]);
    expect(process.perEvent.map((events) => events.map((event) => event._tag))).toEqual([["StartedReframeVoice"], ["EndedReframeVoice"]]);
  }));

  it.effect("入力欄の中の R では始めず、修飾キー付きでも始めない。セッションが無ければ Subscription 自体が無い", () => Effect.gen(function*() {
    const editable = element("input");
    const result = yield* pressVoiceOn(shown(), [keydown({ key: "r", target: editable }), keydown({ key: "r", metaKey: true })]);
    expect(result.perEvent).toEqual([[], []]);
    expect(voiceSubOf(init(false))).toBeUndefined();
  }));

  it.effect("R は通常のキー操作としても届くが、update では押し続けの開始だけが動く", () => Effect.gen(function*() {
    expect((yield* pressEachOn(shown(), [{ key: "r" }])).perEvent).toEqual([[pressed("R")]]);
  }));
});
