import { listenerStream } from "../src/app/listenerStream.ts";
import { Effect, Fiber, Option, Stream } from "effect";
import { afterEach, describe, expect, it, vi } from "@effect/vitest";
import { bindingsOf, type Screen } from "../src/app/keys/table.ts";
import { keyPressStream } from "../src/app/keys/subscription.ts";
import { MapSurfaceMessage } from "../src/app/mapSurface/message.ts";
import { init, makeUpdate } from "../src/app/review/main.ts";
import { ReviewMessage as Message } from "../src/app/review/message.ts";
import { makeSubscriptions } from "../src/app/review/subscription.ts";
import { audioContext, plainContext } from "./reviewHarness.ts";
import { element, eventOfBinding, keydown, pressEach, fireKeyEvent, startKeyStream, type FakeKeyEvent, type KeyInit } from "./keysHarness.ts";

const SCREENS: readonly Screen[] = ["live", "review", "reviewAudio"];
const NO_MODIFIERS = { metaKey: false, ctrlKey: false, altKey: false };
const pressed = (key: string) => Message.PressedKey({ key: key as never, ...NO_MODIFIERS });

const press = (screen: Screen, events: readonly FakeKeyEvent[], hasSelection = false) =>
  pressEach((target) => keyPressStream({ screen, hasSelection: () => hasSelection, target }), events);
const pressOne = Effect.fnUntraced(function* (screen: Screen, init: KeyInit, hasSelection = false) {
  const event = keydown(init);
  const { perEvent } = yield* press(screen, [event], hasSelection);
  return { messages: perEvent[0]!, event };
});

describe("表のすべてのバインディングで Message が届く（押したままの繰り返しでも）", () => {
  it.effect.each(SCREENS)("%s: 表のバインディングごとに、その key の PressedKey が 1 つだけ届く。repeat: true でも同じ", (screen) => Effect.gen(function*() {
    const bindings = bindingsOf(screen);
    const plain = bindings.map((b) => eventOfBinding(b.keys));
    const held = bindings.map((b) => eventOfBinding(b.keys, { repeat: true }));
    const { perEvent: first } = yield* press(screen, plain);
    const { perEvent: repeated } = yield* press(screen, held);
    bindings.forEach((b, i) => {
      expect(first[i], b.keys).toEqual([pressed(b.key)]);
      expect(repeated[i], `${b.keys} (repeat)`).toEqual([pressed(b.key)]);
    });
  }));

  it.effect.each(SCREENS)("%s: 届いた Message に載る修飾キーは、押されていない（false）", (screen) => Effect.gen(function*() {
    const { perEvent } = yield* press(screen, bindingsOf(screen).map((b) => eventOfBinding(b.keys)));
    for (const messages of perEvent) for (const m of messages) expect(m).toMatchObject(NO_MODIFIERS);
  }));

  it.effect("その画面の表に無い行は届かない: 会議中は見返しのキー（Space K J L , . < > Home End）、音声なしの見返しは M を受けない。会議中の M は自分の休止として届く", () => Effect.gen(function*() {
    const reviewOnly = [" ", "k", "j", "l", ",", ".", "<", ">", "Home", "End"];
    const live = yield* press("live", reviewOnly.map((key) => keydown({ key })));
    live.perEvent.forEach((messages, i) => expect(messages, reviewOnly[i]).toEqual([]));
    const liveMute = yield* press("live", [keydown({ key: "m" })]);
    expect(liveMute.perEvent).toEqual([[pressed("M")]]);
    const review = yield* press("review", [keydown({ key: "m" }), keydown({ key: "M", shiftKey: true })]);
    expect(review.perEvent).toEqual([[], []]);
    const audio = yield* press("reviewAudio", [keydown({ key: "m" })]);
    expect(audio.perEvent).toEqual([[pressed("M")]]);
  }));

  it.effect("ライブのタイムラインでは上下キーをブラウザのスクロールに残し、T は切り替えキーとして受ける", () => Effect.gen(function*() {
    const up = keydown({ key: "ArrowUp" });
    const down = keydown({ key: "ArrowDown" });
    const toggle = keydown({ key: "t" });
    const { perEvent } = yield* pressEach((target) => keyPressStream({ screen: "live", hasSelection: () => false, target, liveTimeline: true }), [up, down, toggle]);
    expect(perEvent).toEqual([[], [], [pressed("T")]]);
    expect(up.preventDefault).not.toHaveBeenCalled();
    expect(down.preventDefault).not.toHaveBeenCalled();
    expect(toggle.preventDefault).toHaveBeenCalledTimes(1);
  }));

  it.effect("走り終えると、document の keydown の listener が残らない", () => Effect.gen(function*() {
    const { listenersAfter } = yield* press("review", [keydown({ key: "f" })]);
    expect(listenersAfter).toBe(0);
  }));
});

describe("倍率・位置・一覧のキーの配列ごとの形（JIS の ^・US の +・Shift 付きの ? < >）", () => {
  const cases: ReadonlyArray<readonly [label: string, init: KeyInit, id: string]> = [
    ["=", { key: "=" }, "="],
    ["JIS の Shift + -（key が =）", { key: "=", shiftKey: true }, "="],
    ["JIS の ^", { key: "^" }, "="],
    ["US の Shift + =（key が +）", { key: "+", shiftKey: true }, "="],
    ["-", { key: "-" }, "-"],
    ["0", { key: "0" }, "0"],
    ["f（小文字）", { key: "f" }, "F"],
    ["F（大文字）", { key: "F" }, "F"],
    ["z", { key: "z" }, "Z"],
    ["e", { key: "e" }, "E"],
    ["c", { key: "c" }, "C"],
    ["Escape", { key: "Escape" }, "Escape"],
    ["?（Shift なし）", { key: "?" }, "?"],
    ["Shift + ?", { key: "?", shiftKey: true }, "?"],
    ["Shift + <", { key: "<", shiftKey: true }, "<"],
    ["Shift + >", { key: ">", shiftKey: true }, ">"],
    ["ArrowLeft", { key: "ArrowLeft" }, "ArrowLeft"],
    ["ArrowDown", { key: "ArrowDown" }, "ArrowDown"],
    ["Shift + ArrowLeft", { key: "ArrowLeft", shiftKey: true }, "Shift+ArrowLeft"],
    ["Shift + ArrowUp", { key: "ArrowUp", shiftKey: true }, "Shift+ArrowUp"],
  ];

  it.effect.each(cases)("%s → %s", ([_label, init, id]) => Effect.gen(function*() {
    const isReviewKey = id === "<" || id === ">";
    for (const screen of SCREENS) {
      const { messages } = yield* pressOne(screen, init);
      expect(messages, screen).toEqual(isReviewKey && screen === "live" ? [] : [pressed(id)]);
    }
  }));

  it.effect("修飾キーは厳密に照合する: ⌘・Ctrl・Option を押していると届かない。F は Shift 付きでも届かない", () => Effect.gen(function*() {
    const inits: KeyInit[] = [{ key: "=", metaKey: true }, { key: "f", ctrlKey: true }, { key: "Escape", altKey: true }, { key: "F", shiftKey: true }, { key: "ArrowLeft", metaKey: true }, { key: "j", ctrlKey: true }];
    const { perEvent } = yield* press("reviewAudio", inits.map((init) => keydown(init)));
    expect(perEvent).toEqual(inits.map(() => []));
  }));
});

describe("入力欄の中・既に取り消されたイベント", () => {
  it.effect("入力欄（input・textarea・select・contenteditable）の中のキーには反応しない。日本語入力の道も同じ", () => Effect.gen(function*() {
    const editable = [element("input"), element("textarea"), element("select"), element("div", [], true)];
    const events = editable.flatMap((target) => [keydown({ key: "f", target }), keydown({ key: "Escape", target }), keydown({ key: "Process", code: "KeyF", isComposing: true, target })]);
    const { perEvent } = yield* press("reviewAudio", events);
    expect(perEvent).toEqual(events.map(() => []));
    for (const event of events) expect(event.preventDefault).not.toHaveBeenCalled();
  }));

  it.effect("既に defaultPrevented のイベントは受けない（普通の道も日本語入力の道も）", () => Effect.gen(function*() {
    const { perEvent } = yield* press("review", [keydown({ key: "f", defaultPrevented: true }), keydown({ key: "Process", code: "KeyF", isComposing: true, defaultPrevented: true })]);
    expect(perEvent).toEqual([[], []]);
  }));

  it.effect("普通の道は、受けたキーの既定動作を取り消す。表に無いキーは取り消さない", () => Effect.gen(function*() {
    const hit = keydown({ key: "f" });
    const miss = keydown({ key: "q" });
    yield* press("review", [hit, miss]);
    expect(hit.preventDefault).toHaveBeenCalledTimes(1);
    expect(miss.preventDefault).not.toHaveBeenCalled();
  }));
});

describe("Enter: 選んだノードの開閉に使うときだけ既定動作を取り消す", () => {
  const nodeButton = () => element("button", ["map-node__button"]);

  it.effect("ノード本体のボタンの中: 選択があれば届き、既定動作を取り消す", () => Effect.gen(function*() {
    const { messages, event } = yield* pressOne("review", { key: "Enter", target: nodeButton() }, true);
    expect(messages).toEqual([pressed("Enter")]);
    expect(event.preventDefault).toHaveBeenCalledTimes(1);
  }));

  it.effect("ノード本体のボタンの中: 選択が無ければ届かず、取り消さない（ボタンの click で選べる）", () => Effect.gen(function*() {
    const { messages, event } = yield* pressOne("review", { key: "Enter", target: nodeButton() }, false);
    expect(messages).toEqual([]);
    expect(event.preventDefault).not.toHaveBeenCalled();
  }));

  it.effect("ほかのボタン・リンクの中: 届かず、取り消さない（そのボタンを従来どおり押せる）", () => Effect.gen(function*() {
    for (const target of [element("button", ["review__button"]), element("a")]) {
      const { messages, event } = yield* pressOne("review", { key: "Enter", target }, true);
      expect(messages).toEqual([]);
      expect(event.preventDefault).not.toHaveBeenCalled();
    }
  }));

  it.effect("ボタンの外（フォーカスなしに当たる要素）: 選択があれば届き、取り消す。選択が無くても届く", () => Effect.gen(function*() {
    for (const hasSelection of [true, false]) {
      const { messages, event } = yield* pressOne("review", { key: "Enter", target: element("div") }, hasSelection);
      expect(messages).toEqual([pressed("Enter")]);
      expect(event.preventDefault).toHaveBeenCalledTimes(1);
    }
  }));

  it.effect("会議中の stream でも同じ（Enter は両方の画面で効く）", () => Effect.gen(function*() {
    const { messages } = yield* pressOne("live", { key: "Enter" }, true);
    expect(messages).toEqual([pressed("Enter")]);
  }));
});

describe("Enter: 選択の有無は keydown のたびに読む（張り直さない）", () => {
  const pressWhile = Effect.fnUntraced(function* (steps: readonly boolean[]) {
    let hasSelection = false;
    const { doc, fiber, collected } = yield* startKeyStream((target) => keyPressStream({ screen: "review", hasSelection: () => hasSelection, target }));
    const perStep: Array<{ messages: Array<typeof Message.Type>; prevented: boolean }> = [];
    for (const selected of steps) {
      hasSelection = selected;
      const event = keydown({ key: "Enter", target: element("button", ["map-node__button"]) });
      const messages = yield* fireKeyEvent(doc, event, collected);
      perStep.push({ messages, prevented: event.preventDefault.mock.calls.length > 0 });
    }
    yield* Fiber.interrupt(fiber);
    return perStep;
  });

  it.effect("選択なし → あり: 同じ stream のまま、ノード本体のボタンの中の Enter が届き、既定動作を取り消す", () => Effect.gen(function*() {
    expect(yield* pressWhile([false, true])).toEqual([
      { messages: [], prevented: false },
      { messages: [pressed("Enter")], prevented: true },
    ]);
  }));

  it.effect("選択あり → なし: 同じ stream のまま、同じ Enter は譲られる（届かず、取り消さない）", () => Effect.gen(function*() {
    expect(yield* pressWhile([true, false])).toEqual([
      { messages: [pressed("Enter")], prevented: true },
      { messages: [], prevented: false },
    ]);
  }));
});

describe("Space: 開閉の丸の中では譲る", () => {
  it.effect("開閉の丸（隠れた数の丸・畳む丸）の中: 届かず、取り消さない（ボタンの click を残す）", () => Effect.gen(function*() {
    for (const cls of ["map-node__count--pressable", "map-node__fold-dot"]) {
      const { messages, event } = yield* pressOne("review", { key: " ", target: element("button", [cls]) });
      expect(messages, cls).toEqual([]);
      expect(event.preventDefault, cls).not.toHaveBeenCalled();
    }
  }));

  it.effect("丸の外: 届き、既定動作を取り消す", () => Effect.gen(function*() {
    for (const target of [element("div"), element("button", ["map-node__button"])]) {
      const { messages, event } = yield* pressOne("review", { key: " ", target });
      expect(messages).toEqual([pressed("Space")]);
      expect(event.preventDefault).toHaveBeenCalledTimes(1);
    }
  }));

  it.effect("K は丸の中でも届く（譲るのは Space だけ）", () => Effect.gen(function*() {
    const { messages } = yield* pressOne("review", { key: "k", target: element("button", ["map-node__fold-dot"]) });
    expect(messages).toEqual([pressed("K")]);
  }));

  it.effect("会議中は Space を受けない", () => Effect.gen(function*() {
    const { messages, event } = yield* pressOne("live", { key: " " });
    expect(messages).toEqual([]);
    expect(event.preventDefault).not.toHaveBeenCalled();
  }));
});

describe("日本語入力がオンのとき: 半角に直して同じ表で照合し、同じ Message を出す", () => {
  it.effect("key が Process のイベントは code から直す: KeyF → F、Slash（Shift）→ ?、Equal → =", () => Effect.gen(function*() {
    const cases: ReadonlyArray<readonly [KeyInit, string]> = [
      [{ key: "Process", code: "KeyF", isComposing: true }, "F"],
      [{ key: "Process", code: "Slash", shiftKey: true, isComposing: true }, "?"],
      [{ key: "Process", code: "Equal", isComposing: true }, "="],
      [{ key: "Process", code: "Digit0", isComposing: true }, "0"],
      [{ key: "Unidentified", code: "KeyE", isComposing: true }, "E"],
    ];
    for (const [init, id] of cases) {
      const { messages, event } = yield* pressOne("reviewAudio", init);
      expect(messages, `${init.code}`).toEqual([pressed(id)]);
      expect(event.preventDefault, `${init.code}`).toHaveBeenCalledTimes(1);
    }
  }));

  it.effect("全角の字（ｆ ＝ ０）と、変換中の半角の字は、半角のキーとして受ける", () => Effect.gen(function*() {
    const cases: ReadonlyArray<readonly [KeyInit, string]> = [
      [{ key: "ｆ", code: "KeyF", isComposing: true }, "F"],
      [{ key: "＝", code: "Equal" }, "="],
      [{ key: "０", code: "Digit0" }, "0"],
      [{ key: "f", code: "KeyF", isComposing: true }, "F"],
    ];
    for (const [init, id] of cases) {
      const { messages } = yield* pressOne("review", init);
      expect(messages, `${init.key}`).toEqual([pressed(id)]);
    }
  }));

  it.effect("変換中の Space は Space（丸の外）として受ける。丸の中では譲る（届かず、取り消さない）", () => Effect.gen(function*() {
    const outside = yield* pressOne("review", { key: "Process", code: "Space", isComposing: true });
    expect(outside.messages).toEqual([pressed("Space")]);
    expect(outside.event.preventDefault).toHaveBeenCalledTimes(1);
    const inside = yield* pressOne("review", { key: "Process", code: "Space", isComposing: true, target: element("button", ["map-node__fold-dot"]) });
    expect(inside.messages).toEqual([]);
    expect(inside.event.preventDefault).not.toHaveBeenCalled();
  }));

  it.effect("押したままの繰り返し（repeat: true）でも届く", () => Effect.gen(function*() {
    const { messages } = yield* pressOne("review", { key: "Process", code: "Equal", isComposing: true, repeat: true });
    expect(messages).toEqual([pressed("=")]);
  }));

  it.effect("その画面の表に無いキーは届かず、取り消さない（会議中の J・音声なしの M・表に無い X）", () => Effect.gen(function*() {
    const cases: ReadonlyArray<readonly [Screen, string]> = [
      ["live", "KeyJ"],
      ["review", "KeyM"],
      ["review", "KeyX"],
    ];
    for (const [screen, code] of cases) {
      const { messages, event } = yield* pressOne(screen, { key: "Process", code, isComposing: true });
      expect(messages, `${screen} ${code}`).toEqual([]);
      expect(event.preventDefault, `${screen} ${code}`).not.toHaveBeenCalled();
    }
  }));

  it.effect("修飾キーは厳密に照合する: Ctrl を押した変換中の F は届かず、取り消さない", () => Effect.gen(function*() {
    const { messages, event } = yield* pressOne("review", { key: "Process", code: "KeyF", isComposing: true, ctrlKey: true });
    expect(messages).toEqual([]);
    expect(event.preventDefault).not.toHaveBeenCalled();
  }));

  it.effect("1 回の keydown で Message は 1 つだけ（普通の道と日本語入力の道が重ならない）", () => Effect.gen(function*() {
    const events = [keydown({ key: "f" }), keydown({ key: "Process", code: "KeyF", isComposing: true }), keydown({ key: "＝", code: "Equal" })];
    const { perEvent } = yield* press("review", events);
    expect(perEvent.map((messages) => messages.length)).toEqual([1, 1, 1]);
  }));

  it.effect("送り直さない: dispatchEvent も stopImmediatePropagation も呼ばない（document・window・イベントの対象・イベント）", () => Effect.gen(function*() {
    const events = [
      keydown({ key: "Process", code: "KeyF", isComposing: true }),
      keydown({ key: "＝", code: "Equal" }),
      keydown({ key: "Process", code: "Space", isComposing: true }),
      keydown({ key: "Process", code: "KeyX", isComposing: true }),
    ];
    const { doc } = yield* press("review", events);
    expect(doc.dispatchEvent).not.toHaveBeenCalled();
    expect((doc.defaultView as { dispatchEvent: ReturnType<typeof vi.fn> }).dispatchEvent).not.toHaveBeenCalled();
    for (const event of events) {
      expect(event.target.dispatchEvent).not.toHaveBeenCalled();
      expect(event.stopImmediatePropagation).not.toHaveBeenCalled();
    }
  }));

  it.effect("走り終えると、日本語入力の道の listener も残らない", () => Effect.gen(function*() {
    const { listenersAfter } = yield* press("review", [keydown({ key: "Process", code: "KeyF", isComposing: true })]);
    expect(listenersAfter).toBe(0);
  }));
});

describe("見返しの Subscription の keys: 依存と、画面の決まり方", () => {
  const keysSubOf = (context: typeof plainContext, model: ReturnType<typeof init>) =>
    makeSubscriptions(context)(model).find((s): s is Exclude<typeof s, false> => s !== false && s.name === "keys");
  afterEach(() => vi.unstubAllGlobals());

  const runKeys = Effect.fnUntraced(function* (context: typeof plainContext, hasSelection: boolean, inits: readonly KeyInit[]) {
    const base = init(context);
    const model: ReturnType<typeof init> = hasSelection
      ? { ...base, mapSurface: { ...base.mapSurface, viewing: { ...base.mapSurface.viewing, selection: Option.some({ id: "n1", byKey: false }) } } }
      : base;
    const sub = keysSubOf(context, model)!;
    const { doc, fiber, collected } = yield* startKeyStream(() => sub.stream as Stream.Stream<typeof Message.Type>, { stubDocument: true });
    const perEvent: Array<Array<typeof Message.Type>> = [];
    for (const init of inits) {
      const event = keydown(init);
      perEvent.push(yield* fireKeyEvent(doc, event, collected));
    }
    yield* Fiber.interrupt(fiber);
    return perEvent;
  });

  it("依存は hasSelection だけ: 選んでいなければ false、ノードを選ぶと true", () => {
    const update = makeUpdate(plainContext);
    const start = update(init(plainContext), MapSurfaceMessage.MeasuredMapSurface({ width: 800, height: 600, cssNodeHeights: { root: 40, n1: 40, n2: 40, n3: 40 } })).model;
    expect(keysSubOf(plainContext, start)?.deps).toEqual([false]);
    const selected = update(start, MapSurfaceMessage.ClickedNodeButton({ nodeId: "n1", clientX: 0, clientY: 0 })).model;
    expect(Option.isSome(selected.mapSurface.viewing.selection)).toBe(true);
    expect(keysSubOf(plainContext, selected)?.deps).toEqual([true]);
  });

  it.effect("録音なしの見返しは M を受けず、録音つきの見返しは M を受ける（画面は Context の音声の有無で決まる）", () => Effect.gen(function*() {
    const inits: KeyInit[] = [{ key: "m" }, { key: "f" }];
    expect(yield* runKeys(plainContext, false, inits)).toEqual([[], [pressed("F")]]);
    expect(yield* runKeys(audioContext, false, inits)).toEqual([[pressed("M")], [pressed("F")]]);
  }));

  it.effect("hasSelection が Enter の可否に届く（ノード本体のボタンの中の Enter は、選択があるときだけ）", () => Effect.gen(function*() {
    const inits: KeyInit[] = [{ key: "Enter", target: element("button", ["map-node__button"]) }];
    expect(yield* runKeys(plainContext, false, inits)).toEqual([[]]);
    expect(yield* runKeys(plainContext, true, inits)).toEqual([[pressed("Enter")]]);
  }));
});

it.effect("キー収集は preventDefault しない通知も発生元のイベントに記録する", () => Effect.gen(function* () {
  const { perEvent } = yield* pressEach((target) => listenerStream<string>((offer) => {
    const listener = (event: Event) => offer((event as KeyboardEvent).key);
    target.addEventListener("keydown", listener);
    return () => target.removeEventListener("keydown", listener);
  }), [keydown({ key: "a" }), keydown({ key: "b" })]);
  expect(perEvent).toEqual([["a"], ["b"]]);
}));
