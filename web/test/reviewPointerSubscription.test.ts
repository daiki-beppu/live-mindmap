import { Option } from "effect";
import { describe, expect, it } from "vitest";
import { Message as MapSurfaceMessage } from "../src/app/mapSurface/message.ts";
import { makeSubscriptions } from "../src/app/review/subscription.ts";
import { Message } from "../src/app/review/message.ts";
import { plainContext, plainUpdate, stateAt } from "./reviewHarness.ts";

const subscriptions = makeSubscriptions(plainContext);
const surface = (message: MapSurfaceMessage) => Message.GotMapSurfaceMessage({ message });

const activeSubs = (model: ReturnType<typeof stateAt>) =>
  subscriptions(model).filter((s): s is Exclude<typeof s, false> => Boolean(s));

const pressing = (model: ReturnType<typeof stateAt>): string[] =>
  activeSubs(model)
    .filter((s) => s.name === "mapSurfacePointer" || s.key.includes("pointerup"))
    .map((s) => (s.name === "mapSurfacePointer" ? "mapSurfacePointer" : "sliderRelease"));

describe("見返しの表示面のポインタの Subscription", () => {
  it("何も無い所を押した間だけ、表示面のポインタの Subscription が開く（スライダーを押した間の文書の pointerup とは別）", () => {
    const start = stateAt(plainContext, 100);
    expect(pressing(start)).toEqual([]);
    const pressed = plainUpdate(start, surface(MapSurfaceMessage.PressedMapSurface({ clientX: 100, clientY: 100, button: 0, ctrlKey: false, insideNoPan: false }))).model;
    expect(pressing(pressed)).toEqual(["mapSurfacePointer"]);
    const released = plainUpdate(pressed, surface(MapSurfaceMessage.ReleasedPointer())).model;
    expect(pressing(released)).toEqual([]);
  });

  it("スライダーを押している間は、表示面のポインタの Subscription を開かない", () => {
    const pressedSlider = plainUpdate(stateAt(plainContext, 100), Message.PressedSliderPointer()).model;
    expect(pressing(pressedSlider)).toEqual(["sliderRelease"]);
  });

  const motionActive = (model: ReturnType<typeof stateAt>): boolean =>
    activeSubs(model).some((s) => s.name === "effect/ui/html/animationFrame");

  const measuredAt = (time: number, playing = false) =>
    plainUpdate(stateAt(plainContext, time, { playing }), surface(MapSurfaceMessage.MeasuredMapSurface({ width: 800, height: 600, cssNodeHeights: { root: 40, n1: 40, n2: 40, n3: 40 } }))).model;

  it("補間している間（motion が Some）だけ、表示面の animationFrame の Subscription が開き、Tick 合計 500 の後に閉じる", () => {
    const measured = measuredAt(100);
    expect(motionActive(measured)).toBe(false);
    const moved = plainUpdate(measured, Message.ClickedNext()).model;
    expect(Option.isSome(moved.mapSurface.motion)).toBe(true);
    expect(motionActive(moved)).toBe(true);
    const half = plainUpdate(moved, surface(MapSurfaceMessage.TickedAnimationFrame({ deltaMs: 250 }))).model;
    expect(motionActive(half)).toBe(true);
    const done = plainUpdate(half, surface(MapSurfaceMessage.TickedAnimationFrame({ deltaMs: 250 }))).model;
    expect(motionActive(done)).toBe(false);
  });

  it("再生と補間が同時でも animationFrame の Subscription は 1 つだけで、TickedFrame が時刻と補間を進める", () => {
    const measured = measuredAt(100, true);
    const moved = plainUpdate(measured, Message.ClickedNext()).model;
    expect(Option.isSome(moved.mapSurface.motion)).toBe(true);
    const frameSubs = activeSubs(moved).filter((s) => s.name === "effect/ui/html/animationFrame");
    expect(frameSubs).toHaveLength(1);

    const ticked = plainUpdate(moved, Message.TickedFrame({ ms: 250 })).model;
    expect(ticked.playback.time).toBeGreaterThan(moved.playback.time);
    expect(Option.getOrThrow(ticked.mapSurface.motion).elapsedMs).toBe(250);
  });
});
