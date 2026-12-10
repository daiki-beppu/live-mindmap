import { Option, Stream } from "effect";
import { Subscription } from "effect/ui";
import { HtmlSubscription } from "effect/ui/html";
import { snapshotAt } from "../../reviewTimeline.ts";
import { keyPressStream } from "../keys/subscription.ts";
import { subscriptions as mapSurfaceSubscriptions, idleElapsedStream } from "../mapSurface/subscription.ts";
import { reviewScreenOf, type Context } from "./context.ts";
import type { Model } from "./main.ts";
import { Message } from "./message.ts";

export const REVIEW_IDLE_MS = 10_000;

export const makeSubscriptions = (context: Context) => (model: Model) => {
  const isWaiting = model.mapSurface.camera.mode === "manual";
  const hasSelection = Option.isSome(model.mapSurface.viewing.selection);
  const surface = { ...model.mapSurface, mode: "review" as const, snapshot: snapshotAt(context.timeline, model.playback.time), speakerNames: context.timeline.speakerNames };
  const usesFramePlayback = model.playback.playing && Option.isNone(context.maybeAudioUrl);
  return [
    (usesFramePlayback || Option.isSome(surface.motion)) && HtmlSubscription.onAnimationFrame((ms) => Message.TickedFrame({ ms })),
    model.isPressingSlider && HtmlSubscription.onDocument("pointerup", () => Message.ReleasedSliderPointer()),
    model.isPressingSlider && HtmlSubscription.onDocument("pointercancel", () => Message.CancelledSliderPointer()),
    isWaiting &&
      Subscription.make("idle", [isWaiting, model.mapSurface.idleStamp], () =>
        Stream.map(idleElapsedStream({ isWaiting: true, afterMs: REVIEW_IDLE_MS }), (message) => Message.GotMapSurfaceMessage({ message })),
      ),
    Subscription.make("keys", hasSelection, (selected) =>
      keyPressStream({ screen: reviewScreenOf(context), hasSelection: () => selected }).pipe(Stream.map((m) => Message.PressedKey(m))),
    ),
    ...mapSurfaceSubscriptions(Option.some(surface), (message) => Message.GotMapSurfaceMessage({ message }), { includeAnimationFrame: false }),
  ];
};
