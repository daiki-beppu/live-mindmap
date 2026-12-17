import { getEventListeners } from "node:events";
import { Effect, Fiber, Stream } from "effect";
import { afterEach, beforeEach, describe, expect, it, vi } from "@effect/vitest";
import { ReleaseFocus, ReleaseFocusAfterMenuClose } from "../src/app/review/command.ts";
import { init } from "../src/app/review/main.ts";
import { ReviewMessage as Message } from "../src/app/review/message.ts";
import { ObserveSeekPointer } from "../src/app/review/mount.ts";
import { makeSubscriptions } from "../src/app/review/subscription.ts";
import { audioContext } from "./reviewHarness.ts";

describe("ReleaseFocus（Command）: 今フォーカスのある要素から外す", () => {
  class FakeHTMLElement {
    blurCalls = 0;
    blur() {
      this.blurCalls += 1;
    }
  }
  let active: FakeHTMLElement | null;
  beforeEach(() => {
    active = new FakeHTMLElement();
    vi.stubGlobal("HTMLElement", FakeHTMLElement);
    vi.stubGlobal("document", {
      get activeElement() {
        return active;
      },
    });
  });
  afterEach(() => vi.unstubAllGlobals());

  const effectOfCommand = (command: unknown) => (command as { effect: Effect.Effect<unknown> }).effect;

  it.live("フォーカスのある要素の blur() を呼び、CompletedReleaseFocus を返す", () => Effect.gen(function*() {
    const element = active!;
    expect(yield* effectOfCommand(ReleaseFocus.make())).toEqual(Message.CompletedReleaseFocus());
    expect(element.blurCalls).toBe(1);
  }));

  it.live("フォーカスのある要素が無くても（activeElement が null）、何もせず CompletedReleaseFocus を返す", () => Effect.gen(function*() {
    active = null;
    expect(yield* effectOfCommand(ReleaseFocus.make())).toEqual(Message.CompletedReleaseFocus());
  }));
});

describe("ObserveSeekPointer（Mount）: ポインタの位置をシークバーの左端からの割合にする", () => {
  class FakeSeekRoot extends EventTarget {
    rect = { left: 100, width: 400, right: 500, top: 0, bottom: 16, height: 16, x: 100, y: 0 };
    getBoundingClientRect() {
      return this.rect;
    }
    querySelector() {
      return this;
    }
    closest() {
      return this;
    }
  }
  const at = (type: string, clientX: number) => Object.assign(new Event(type, { bubbles: true }), { clientX, clientY: 4 });
  const flush = Effect.yieldNow;

  const observe = Effect.fnUntraced(function* (root: FakeSeekRoot) {
    const got: Array<{ _tag: string; fraction?: number }> = [];
    const runMount = (ObserveSeekPointer() as unknown as { run: (node: unknown, args: unknown, changes: unknown, send: (m: { _tag: string; fraction?: number }) => Effect.Effect<void>) => Effect.Effect<void> }).run;
    const fiber = yield* Effect.forkChild(runMount(root, {}, Stream.empty, (message) => Effect.sync(() => { got.push(message); })));
    yield* flush;
    return { got, close: Fiber.interrupt(fiber) };
  });
  const distinct = (got: Array<{ _tag: string; fraction?: number }>) => [...new Set(got.map((m) => JSON.stringify(m)))].map((json) => JSON.parse(json) as { _tag: string; fraction?: number });
  const move = Effect.fnUntraced(function* (root: FakeSeekRoot, clientX: number, got: Array<{ _tag: string; fraction?: number }>) {
    root.dispatchEvent(at("pointermove", clientX));
    root.dispatchEvent(at("mousemove", clientX));
    yield* flush;
    return distinct(got.splice(0));
  });

  it.live("要素の上のポインタの位置を MovedSeekPointer の fraction（0〜1）にする: 左端 100・幅 400 の 300 は 0.5", () => Effect.gen(function*() {
    const root = new FakeSeekRoot();
    const { got } = yield* observe(root);
    expect(yield* move(root, 300, got)).toEqual([Message.MovedSeekPointer({ fraction: 0.5 })]);
    expect(yield* move(root, 200, got)).toEqual([Message.MovedSeekPointer({ fraction: 0.25 })]);
  }));

  it.live("両端の外は 0 と 1 に収める", () => Effect.gen(function*() {
    const root = new FakeSeekRoot();
    const { got } = yield* observe(root);
    expect(yield* move(root, 20, got)).toEqual([Message.MovedSeekPointer({ fraction: 0 })]);
    expect(yield* move(root, 900, got)).toEqual([Message.MovedSeekPointer({ fraction: 1 })]);
  }));

  it.live("幅が 0 の要素でも NaN を出さない（0〜1 の有限な値）", () => Effect.gen(function*() {
    const root = new FakeSeekRoot();
    root.rect = { ...root.rect, width: 0, right: 100 };
    const { got } = yield* observe(root);
    const [only] = yield* move(root, 100, got);
    expect(only!._tag).toBe("MovedSeekPointer");
    expect(Number.isFinite(only!.fraction)).toBe(true);
    expect(only!.fraction).toBeGreaterThanOrEqual(0);
    expect(only!.fraction).toBeLessThanOrEqual(1);
  }));

  it.live("ポインタが要素から出たら LeftSeekPointer を出す", () => Effect.gen(function*() {
    const root = new FakeSeekRoot();
    const { got } = yield* observe(root);
    root.dispatchEvent(at("pointerleave", 0));
    root.dispatchEvent(at("mouseleave", 0));
    yield* flush;
    expect(distinct(got)).toEqual([Message.LeftSeekPointer()]);
  }));

  it.live("乗せる → 離す → また乗せる、と同じ Mount の上で続けて受ける", () => Effect.gen(function*() {
    const root = new FakeSeekRoot();
    const { got } = yield* observe(root);
    expect(yield* move(root, 300, got)).toEqual([Message.MovedSeekPointer({ fraction: 0.5 })]);
    root.dispatchEvent(at("pointerleave", 0));
    root.dispatchEvent(at("mouseleave", 0));
    yield* flush;
    expect(distinct(got.splice(0))).toEqual([Message.LeftSeekPointer()]);
    expect(yield* move(root, 500, got)).toEqual([Message.MovedSeekPointer({ fraction: 1 })]);
  }));

  it.live("Mount が外れたら（release）、リスナーを外して、その後のイベントは受けない", () => Effect.gen(function*() {
    const root = new FakeSeekRoot();
    const { got, close } = yield* observe(root);
    yield* close;
    for (const type of ["pointermove", "pointerleave"]) {
      expect(getEventListeners(root, type), type).toHaveLength(0);
    }
    root.dispatchEvent(at("pointermove", 300));
    root.dispatchEvent(at("mousemove", 300));
    root.dispatchEvent(at("pointerleave", 0));
    yield* flush;
    expect(got).toEqual([]);
  }));
});

describe("ReleaseFocusAfterMenuClose（Command）: Menu が閉じるときの FocusButton のあとにフォーカスを外す", () => {
  class FakeHTMLElement {
    focus() {
      active = this;
    }
    blur() {
      if (active === this) active = null;
    }
  }
  let active: FakeHTMLElement | null;
  let frames: Array<() => void>;
  const button = new FakeHTMLElement();
  beforeEach(() => {
    active = null;
    frames = [];
    vi.stubGlobal("HTMLElement", FakeHTMLElement);
    vi.stubGlobal("document", {
      get activeElement() {
        return active;
      },
      querySelector: () => button,
    });
    vi.stubGlobal("requestAnimationFrame", (callback: () => void) => frames.push(callback));
    vi.stubGlobal("cancelAnimationFrame", () => {});
  });
  afterEach(() => vi.unstubAllGlobals());

  const flush = Effect.yieldNow;
  const drain = Effect.fnUntraced(function* (): Effect.fn.Return<void> {
    yield* flush;
    while (frames.length > 0) {
      frames.shift()!();
      yield* flush;
    }
  });
  const runBoth = Effect.fnUntraced(function* (...effects: Array<Effect.Effect<unknown, never, never>>) {
    const fibers: Array<Fiber.Fiber<unknown>> = [];
    for (const effect of effects) fibers.push(yield* Effect.forkChild(effect));
    yield* drain();
    for (const fiber of fibers) yield* Fiber.await(fiber);
  });
  const focusButton = Effect.sync(() => button.focus());
  const effectOf = (cmd: unknown) => (cmd as { effect: Effect.Effect<unknown, never, never> }).effect;

  it.live("FocusButton と並べて走らせると、どちらを先に起こしても、最後はボタンにフォーカスが残らない", () => Effect.gen(function*() {
    yield* runBoth(focusButton, effectOf(ReleaseFocusAfterMenuClose.make()));
    expect(active).toBeNull();
    yield* runBoth(effectOf(ReleaseFocusAfterMenuClose.make()), focusButton);
    expect(active).toBeNull();
  }));

  it.live("即時に外す ReleaseFocus だと、あとから FocusButton がボタンにフォーカスを戻す（この Command が必要な理由）", () => Effect.gen(function*() {
    yield* runBoth(effectOf(ReleaseFocus.make()), focusButton);
    expect(active).toBe(button);
  }));

  it.live("結果は CompletedReleaseFocusAfterMenuClose", () => Effect.gen(function*() {
    const fiber = yield* Effect.forkChild(effectOf(ReleaseFocusAfterMenuClose.make()));
    yield* drain();
    expect(yield* Fiber.join(fiber)).toEqual(Message.CompletedReleaseFocusAfterMenuClose());
  }));
});

describe("sliderRelease（Subscription）: 押している間だけ pointerup / pointercancel を購読する", () => {
  const subsOf = (isPressingSlider: boolean) =>
    makeSubscriptions(audioContext)({ ...init(audioContext), isPressingSlider }).filter((s): s is Exclude<typeof s, false> => Boolean(s));

  it("押している間は pointerup と pointercancel の Subscription が開く", () => {
    const keys = subsOf(true).map((s) => s.key);
    expect(keys.some((k) => k.includes("pointerup"))).toBe(true);
    expect(keys.some((k) => k.includes("pointercancel"))).toBe(true);
  });

  it("押していない間は、どちらも開かない", () => {
    const keys = subsOf(false).map((s) => s.key);
    expect(keys.some((k) => k.includes("pointerup"))).toBe(false);
    expect(keys.some((k) => k.includes("pointercancel"))).toBe(false);
  });
});
