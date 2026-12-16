import { getEventListeners } from "node:events";
import { Effect, Fiber, Stream } from "effect";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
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

  const run = (command: unknown) => Effect.runPromise((command as { effect: Effect.Effect<unknown> }).effect);

  it("フォーカスのある要素の blur() を呼び、CompletedReleaseFocus を返す", async () => {
    const element = active!;
    expect(await run(ReleaseFocus.make())).toEqual(Message.CompletedReleaseFocus());
    expect(element.blurCalls).toBe(1);
  });

  it("フォーカスのある要素が無くても（activeElement が null）、何もせず CompletedReleaseFocus を返す", async () => {
    active = null;
    expect(await run(ReleaseFocus.make())).toEqual(Message.CompletedReleaseFocus());
  });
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
  const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

  const observe = async (root: FakeSeekRoot) => {
    const got: Array<{ _tag: string; fraction?: number }> = [];
    const runMount = (ObserveSeekPointer() as unknown as { run: (node: unknown, args: unknown, changes: unknown, send: (m: { _tag: string; fraction?: number }) => Effect.Effect<void>) => Effect.Effect<void> }).run;
    const fiber = Effect.runFork(runMount(root, {}, Stream.empty, (message) => Effect.sync(() => { got.push(message); })));
    let closing: Promise<void> | undefined;
    const close = () => closing ??= Effect.runPromise(Fiber.interrupt(fiber));
    onTestFinished(close);
    await flush();
    return { got, close };
  };
  const distinct = (got: Array<{ _tag: string; fraction?: number }>) => [...new Set(got.map((m) => JSON.stringify(m)))].map((json) => JSON.parse(json) as { _tag: string; fraction?: number });
  const move = async (root: FakeSeekRoot, clientX: number, got: Array<{ _tag: string; fraction?: number }>) => {
    root.dispatchEvent(at("pointermove", clientX));
    root.dispatchEvent(at("mousemove", clientX));
    await flush();
    return distinct(got.splice(0));
  };

  it("要素の上のポインタの位置を MovedSeekPointer の fraction（0〜1）にする: 左端 100・幅 400 の 300 は 0.5", async () => {
    const root = new FakeSeekRoot();
    const { got } = await observe(root);
    expect(await move(root, 300, got)).toEqual([Message.MovedSeekPointer({ fraction: 0.5 })]);
    expect(await move(root, 200, got)).toEqual([Message.MovedSeekPointer({ fraction: 0.25 })]);
  });

  it("両端の外は 0 と 1 に収める", async () => {
    const root = new FakeSeekRoot();
    const { got } = await observe(root);
    expect(await move(root, 20, got)).toEqual([Message.MovedSeekPointer({ fraction: 0 })]);
    expect(await move(root, 900, got)).toEqual([Message.MovedSeekPointer({ fraction: 1 })]);
  });

  it("幅が 0 の要素でも NaN を出さない（0〜1 の有限な値）", async () => {
    const root = new FakeSeekRoot();
    root.rect = { ...root.rect, width: 0, right: 100 };
    const { got } = await observe(root);
    const [only] = await move(root, 100, got);
    expect(only!._tag).toBe("MovedSeekPointer");
    expect(Number.isFinite(only!.fraction)).toBe(true);
    expect(only!.fraction).toBeGreaterThanOrEqual(0);
    expect(only!.fraction).toBeLessThanOrEqual(1);
  });

  it("ポインタが要素から出たら LeftSeekPointer を出す", async () => {
    const root = new FakeSeekRoot();
    const { got } = await observe(root);
    root.dispatchEvent(at("pointerleave", 0));
    root.dispatchEvent(at("mouseleave", 0));
    await flush();
    expect(distinct(got)).toEqual([Message.LeftSeekPointer()]);
  });

  it("乗せる → 離す → また乗せる、と同じ Mount の上で続けて受ける", async () => {
    const root = new FakeSeekRoot();
    const { got } = await observe(root);
    expect(await move(root, 300, got)).toEqual([Message.MovedSeekPointer({ fraction: 0.5 })]);
    root.dispatchEvent(at("pointerleave", 0));
    root.dispatchEvent(at("mouseleave", 0));
    await flush();
    expect(distinct(got.splice(0))).toEqual([Message.LeftSeekPointer()]);
    expect(await move(root, 500, got)).toEqual([Message.MovedSeekPointer({ fraction: 1 })]);
  });

  it("Mount が外れたら（release）、リスナーを外して、その後のイベントは受けない", async () => {
    const root = new FakeSeekRoot();
    const { got, close } = await observe(root);
    await close();
    for (const type of ["pointermove", "pointerleave"]) {
      expect(getEventListeners(root, type), type).toHaveLength(0);
    }
    root.dispatchEvent(at("pointermove", 300));
    root.dispatchEvent(at("mousemove", 300));
    root.dispatchEvent(at("pointerleave", 0));
    await flush();
    expect(got).toEqual([]);
  });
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

  const flush = () => new Promise((resolve) => setTimeout(resolve, 0));
  const drain = async () => {
    await flush();
    while (frames.length > 0) {
      frames.shift()!();
      await flush();
    }
  };
  const runBoth = async (...effects: Array<Effect.Effect<unknown, never, never>>) => {
    const fibers = effects.map((effect) => Effect.runFork(effect));
    await drain();
    await Promise.all(fibers.map((fiber) => Effect.runPromise(Fiber.await(fiber))));
  };
  const focusButton = Effect.sync(() => button.focus());
  const effectOf = (cmd: unknown) => (cmd as { effect: Effect.Effect<unknown, never, never> }).effect;

  it("FocusButton と並べて走らせると、どちらを先に起こしても、最後はボタンにフォーカスが残らない", async () => {
    await runBoth(focusButton, effectOf(ReleaseFocusAfterMenuClose.make()));
    expect(active).toBeNull();
    await runBoth(effectOf(ReleaseFocusAfterMenuClose.make()), focusButton);
    expect(active).toBeNull();
  });

  it("即時に外す ReleaseFocus だと、あとから FocusButton がボタンにフォーカスを戻す（この Command が必要な理由）", async () => {
    await runBoth(effectOf(ReleaseFocus.make()), focusButton);
    expect(active).toBe(button);
  });

  it("結果は CompletedReleaseFocusAfterMenuClose", async () => {
    const fiber = Effect.runFork(effectOf(ReleaseFocusAfterMenuClose.make()));
    await drain();
    expect(await Effect.runPromise(Fiber.join(fiber))).toEqual(Message.CompletedReleaseFocusAfterMenuClose());
  });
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
