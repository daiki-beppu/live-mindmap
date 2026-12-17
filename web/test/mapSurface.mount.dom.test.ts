import { Deferred, Effect, Fiber, Queue, Stream } from "effect";
import { afterEach, beforeEach, describe, expect, it, vi } from "@effect/vitest";
import { MAP_NODE_BUTTON_CLASS } from "../src/enterFold.ts";
import { ObserveMapSurface } from "../src/app/mapSurface/mount.ts";
import type { MapSurfaceMessage as Message } from "../src/app/mapSurface/message.ts";

type Listener = { handler: (event: unknown) => void; capture: boolean };
type ClickInit = { metaKey: boolean; ctrlKey: boolean; altKey: boolean; detail: number };

class FakeElement {}

class FakeButton extends FakeElement {
  readonly nodeId: string;
  constructor(nodeId: string) {
    super();
    this.nodeId = nodeId;
  }
  closest(selector: string): unknown {
    if (selector === `.${MAP_NODE_BUTTON_CLASS}`) return this;
    if (selector === "[data-node-id]") return { dataset: { nodeId: this.nodeId } };
    return null;
  }
}

class FakeSurface {
  listeners: Array<Listener & { type: string }> = [];
  nodes: FakeElement[] = [];
  offsetWidth = 800;
  offsetHeight = 600;
  origin = { left: 0, top: 0 };
  addEventListener(type: string, handler: (event: unknown) => void, options?: boolean | { capture?: boolean }) {
    const capture = typeof options === "boolean" ? options : (options?.capture ?? false);
    this.listeners.push({ type, handler, capture });
  }
  removeEventListener(type: string, handler: (event: unknown) => void, options?: boolean | { capture?: boolean }) {
    const capture = typeof options === "boolean" ? options : (options?.capture ?? false);
    this.listeners = this.listeners.filter((l) => !(l.type === type && l.handler === handler && l.capture === capture));
  }
  getBoundingClientRect() {
    return this.origin;
  }
  querySelectorAll() {
    return this.nodes;
  }
  dispatchEvent(event: Event) {
    for (const listener of [...this.listeners]) {
      if (listener.type === event.type) listener.handler(event);
    }
    return !event.defaultPrevented;
  }
  click(target: unknown, init: ClickInit) {
    let stopped = false;
    const event = { target, clientX: 10, clientY: 20, ...init, stopPropagation: () => { stopped = true; } };
    for (const l of [...this.listeners]) if (l.type === "click" && l.capture) l.handler(event);
    if (stopped) return;
    for (const l of [...this.listeners]) if (l.type === "click" && !l.capture) l.handler(event);
  }
}

beforeEach(() => {
  vi.stubGlobal("Element", FakeElement);
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal("MutationObserver", class { observe() {} disconnect() {} });
});
afterEach(() => vi.unstubAllGlobals());

type Collector<A> = A[] & { queue: Queue.Queue<A>; taken: number };

const makeCollector = Effect.fnUntraced(function* <A>(): Effect.fn.Return<Collector<A>> {
  const queue = yield* Queue.make<A>();
  const collected = [] as unknown as Collector<A>;
  Object.defineProperty(collected, "queue", { value: queue });
  Object.defineProperty(collected, "taken", { value: 0, writable: true });
  return collected;
});

const waitForMessages = Effect.fnUntraced(function* <A>(collected: Collector<A>, count: number) {
  while (collected.taken < count) {
    yield* Queue.take(collected.queue);
    collected.taken += 1;
  }
});

const observe = Effect.fnUntraced(function* (surface: FakeSurface) {
  const got = yield* makeCollector<Message>();
  const registered = yield* Deferred.make<void>();
  const addEventListener = surface.addEventListener.bind(surface);
  surface.addEventListener = (type, handler, options) => {
    addEventListener(type, handler, options);
    const capture = typeof options === "boolean" ? options : (options?.capture ?? false);
    if (type === "gesturechange") Deferred.doneUnsafe(registered, Effect.void);
  };
  const runMount = (ObserveMapSurface() as unknown as { run: (node: unknown, args: unknown, changes: unknown, send: (m: Message) => Effect.Effect<void>) => Effect.Effect<void> }).run;
  const fiber = yield* Effect.forkChild(runMount(surface, {}, Stream.empty, (m) => Effect.sync(() => { got.push(m); }).pipe(Effect.andThen(Queue.offer(got.queue, m)))));
  yield* Deferred.await(registered);
  return { got, close: Fiber.interrupt(fiber) };
});

describe("ObserveMapSurface（Mount）: CSS の高さ", () => {
  it.live("computed style の高さを小数のまま計測メッセージへ渡す", () => Effect.gen(function*() {
    const callbacks: Array<(entries: Array<{ target: FakeElement }>) => void> = [];
    vi.stubGlobal("ResizeObserver", class {
      constructor(callback: (entries: Array<{ target: FakeElement }>) => void) { callbacks.push(callback); }
      observe() {}
      unobserve() {}
      disconnect() {}
    });
    vi.stubGlobal("getComputedStyle", () => ({ height: "63.6px" }));
    const surface = new FakeSurface();
    const node = Object.assign(new FakeElement(), { dataset: { nodeId: "A" }, isConnected: true, offsetHeight: 64 });
    surface.nodes = [node];
    const { got, close } = yield* observe(surface);
    try {
      callbacks[1]!([{ target: node }]);
      yield* waitForMessages(got, 1);
      expect(got).toEqual([
        { _tag: "MeasuredMapSurface", width: 800, height: 600, cssNodeHeights: { A: 63.6 } },
      ]);
    } finally {
      yield* close;
    }
  }));
});

describe("ObserveMapSurface（Mount）: ノードのボタン上の click", () => {
  const tagsAfterClick = Effect.fnUntraced(function* (init: Partial<ClickInit>) {
    const surface = new FakeSurface();
    const { got, close } = yield* observe(surface);
    const before = got.length;
    surface.click(new FakeButton("A"), { metaKey: false, ctrlKey: false, altKey: false, detail: 1, ...init });
    yield* waitForMessages(got, before + 1);
    const tags = got.slice(before).map((m) => m._tag);
    yield* close;
    return tags;
  });

  it.live("修飾キーなし: ClickedNodeButton だけが出る", () => Effect.gen(function*() {
    expect(yield* tagsAfterClick({})).toEqual(["ClickedNodeButton"]);
  }));
  it.live("⌘ 付き: ClickedMapSurfaceWithModifier だけが出て、ClickedNodeButton は出ない", () => Effect.gen(function*() {
    expect(yield* tagsAfterClick({ metaKey: true })).toEqual(["ClickedMapSurfaceWithModifier"]);
  }));
  it.live("Ctrl 付き: ⌘ 付きと同じ", () => Effect.gen(function*() {
    expect(yield* tagsAfterClick({ ctrlKey: true })).toEqual(["ClickedMapSurfaceWithModifier"]);
  }));
  it.live("修飾キーなし・detail 0（ポインタの無い click）: ClickedNodeButtonWithoutPointer だけが出る", () => Effect.gen(function*() {
    expect(yield* tagsAfterClick({ detail: 0 })).toEqual(["ClickedNodeButtonWithoutPointer"]);
  }));
});

describe("ObserveMapSurface（Mount）: Safari の gesture", () => {
  it.live("開始と連続する変化を同期して既定動作を止めて届け、累積 scale と表示面内の座標を保つ", () => Effect.gen(function*() {
    const surface = new FakeSurface();
    surface.origin = { left: 120, top: 45 };
    const { got, close } = yield* observe(surface);
    try {
      const start = new Event("gesturestart", { cancelable: true });
      expect(surface.dispatchEvent(start)).toBe(false);
      expect(start.defaultPrevented).toBe(true);
      yield* waitForMessages(got, 1);
      expect(got).toEqual([{ _tag: "StartedMapSurfaceGesture" }]);

      const first = Object.assign(new Event("gesturechange", { cancelable: true }), {
        scale: 1.1, clientX: 320, clientY: 195,
      });
      expect(surface.dispatchEvent(first)).toBe(false);
      expect(first.defaultPrevented).toBe(true);
      yield* waitForMessages(got, 2);
      expect(got).toEqual([
        { _tag: "StartedMapSurfaceGesture" },
        { _tag: "ChangedMapSurfaceGesture", cumulativeScale: 1.1, x: 200, y: 150 },
      ]);

      const second = Object.assign(new Event("gesturechange", { cancelable: true }), {
        scale: 1.21, clientX: 350, clientY: 225,
      });
      expect(surface.dispatchEvent(second)).toBe(false);
      expect(second.defaultPrevented).toBe(true);
      yield* waitForMessages(got, 3);
      expect(got).toEqual([
        { _tag: "StartedMapSurfaceGesture" },
        { _tag: "ChangedMapSurfaceGesture", cumulativeScale: 1.1, x: 200, y: 150 },
        { _tag: "ChangedMapSurfaceGesture", cumulativeScale: 1.21, x: 230, y: 180 },
      ]);
    } finally {
      yield* close;
    }
  }));
});
