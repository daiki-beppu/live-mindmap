import { Effect, Fiber, Stream } from "effect";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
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

const observe = async (surface: FakeSurface) => {
  const got: Message[] = [];
  const runMount = (ObserveMapSurface() as unknown as { run: (node: unknown, args: unknown, changes: unknown, send: (m: Message) => Effect.Effect<void>) => Effect.Effect<void> }).run;
  const fiber = Effect.runFork(runMount(surface, {}, Stream.empty, (m) => Effect.sync(() => { got.push(m); })));
  const close = () => Effect.runPromise(Fiber.interrupt(fiber));
  try {
    await expect.poll(() => surface.listeners.some((l) => l.type === "click" && l.capture), {
      timeout: 1000,
      message: "ObserveMapSurface のイベント購読が始まる",
    }).toBe(true);
    return { got, close };
  } catch (error) {
    await close();
    throw error;
  }
};

describe("ObserveMapSurface（Mount）: CSS の高さ", () => {
  it("computed style の高さを小数のまま計測メッセージへ渡す", async () => {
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
    const { got, close } = await observe(surface);
    try {
      callbacks[1]!([{ target: node }]);
      await expect.poll(() => got).toEqual([
        { _tag: "MeasuredMapSurface", width: 800, height: 600, cssNodeHeights: { A: 63.6 } },
      ]);
    } finally {
      await close();
    }
  });
});

describe("ObserveMapSurface（Mount）: ノードのボタン上の click", () => {
  const tagsAfterClick = async (init: Partial<ClickInit>) => {
    const surface = new FakeSurface();
    const { got, close } = await observe(surface);
    try {
      const before = got.length;
      surface.click(new FakeButton("A"), { metaKey: false, ctrlKey: false, altKey: false, detail: 1, ...init });
      await expect.poll(() => got.length).toBeGreaterThan(before);
      return got.slice(before).map((m) => m._tag);
    } finally {
      await close();
    }
  };

  it("修飾キーなし: ClickedNodeButton だけが出る", async () => {
    expect(await tagsAfterClick({})).toEqual(["ClickedNodeButton"]);
  });
  it("⌘ 付き: ClickedMapSurfaceWithModifier だけが出て、ClickedNodeButton は出ない", async () => {
    expect(await tagsAfterClick({ metaKey: true })).toEqual(["ClickedMapSurfaceWithModifier"]);
  });
  it("Ctrl 付き: ⌘ 付きと同じ", async () => {
    expect(await tagsAfterClick({ ctrlKey: true })).toEqual(["ClickedMapSurfaceWithModifier"]);
  });
  it("修飾キーなし・detail 0（ポインタの無い click）: ClickedNodeButtonWithoutPointer だけが出る", async () => {
    expect(await tagsAfterClick({ detail: 0 })).toEqual(["ClickedNodeButtonWithoutPointer"]);
  });
});

describe("ObserveMapSurface（Mount）: Safari の gesture", () => {
  it("開始と連続する変化を同期して既定動作を止めて届け、累積 scale と表示面内の座標を保つ", async () => {
    const surface = new FakeSurface();
    surface.origin = { left: 120, top: 45 };
    const { got, close } = await observe(surface);
    try {
      const start = new Event("gesturestart", { cancelable: true });
      expect(surface.dispatchEvent(start)).toBe(false);
      expect(start.defaultPrevented).toBe(true);
      await expect.poll(() => got).toEqual([{ _tag: "StartedMapSurfaceGesture" }]);

      const first = Object.assign(new Event("gesturechange", { cancelable: true }), {
        scale: 1.1, clientX: 320, clientY: 195,
      });
      expect(surface.dispatchEvent(first)).toBe(false);
      expect(first.defaultPrevented).toBe(true);
      await expect.poll(() => got).toEqual([
        { _tag: "StartedMapSurfaceGesture" },
        { _tag: "ChangedMapSurfaceGesture", cumulativeScale: 1.1, x: 200, y: 150 },
      ]);

      const second = Object.assign(new Event("gesturechange", { cancelable: true }), {
        scale: 1.21, clientX: 350, clientY: 225,
      });
      expect(surface.dispatchEvent(second)).toBe(false);
      expect(second.defaultPrevented).toBe(true);
      await expect.poll(() => got).toEqual([
        { _tag: "StartedMapSurfaceGesture" },
        { _tag: "ChangedMapSurfaceGesture", cumulativeScale: 1.1, x: 200, y: 150 },
        { _tag: "ChangedMapSurfaceGesture", cumulativeScale: 1.21, x: 230, y: 180 },
      ]);
    } finally {
      await close();
    }
  });
});
