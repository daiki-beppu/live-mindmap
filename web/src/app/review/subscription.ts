import { Option, Stream } from "effect";
import { Subscription } from "effect/ui";
import { HtmlSubscription } from "effect/ui/html";
import { snapshotAt } from "../../../../server/src/core/reviewTimeline.ts";
import { keySubscription } from "../keys/subscription.ts";
import { subscriptions as mapSurfaceSubscriptions, idleElapsedStream } from "../mapSurface/subscription.ts";
import { reviewScreenOf, type Context } from "./context.ts";
import type { ReviewModel } from "./main.ts";
import { ReviewMessage } from "./message.ts";

export const REVIEW_IDLE_MS = 10_000;

export const makeSubscriptions = (context: Context) => (model: ReviewModel) => {
  const isWaiting = model.mapSurface.camera.mode === "manual";
  const hasSelection = Option.isSome(model.mapSurface.viewing.selection);
  const surface = { ...model.mapSurface, mode: "review" as const, snapshot: snapshotAt(context.timeline, model.playback.time), speakerNames: context.timeline.speakerNames };
  const usesFramePlayback = model.playback.playing && Option.isNone(context.maybeAudioUrl);
  return [
    (usesFramePlayback || Option.isSome(surface.motion)) && HtmlSubscription.onAnimationFrame((ms) => ReviewMessage.TickedFrame({ ms })),
    model.isPressingSlider && HtmlSubscription.onDocument("pointerup", () => ReviewMessage.ReleasedSliderPointer()),
    model.isPressingSlider && HtmlSubscription.onDocument("pointercancel", () => ReviewMessage.CancelledSliderPointer()),
    isWaiting &&
      Subscription.make("idle", [isWaiting, model.mapSurface.idleStamp], () =>
        Stream.map(idleElapsedStream({ isWaiting: true, afterMs: REVIEW_IDLE_MS }), (message) => message),
      ),
    keySubscription(reviewScreenOf(context), hasSelection),
    ...mapSurfaceSubscriptions(Option.some(surface), (message) => message, { includeAnimationFrame: false }),
  ];
};
