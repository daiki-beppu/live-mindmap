import { Effect, Option, Queue, Stream } from "effect";
import { Subscription } from "effect/ui";
import { HtmlSubscription } from "effect/ui/html";
import type { MapSurfaceModel } from "./main.ts";
import { MapSurfaceMessage } from "./message.ts";

export const idleElapsedStream = ({ isWaiting, afterMs }: { isWaiting: boolean; afterMs: number }): Stream.Stream<MapSurfaceMessage> =>
  Stream.when(Stream.fromEffect(Effect.sleep(afterMs).pipe(Effect.as(MapSurfaceMessage.ElapsedIdleTime()))), Effect.sync(() => isWaiting));

export const pointerStream = (): Stream.Stream<MapSurfaceMessage> =>
  Stream.callback<MapSurfaceMessage>((queue) =>
    Effect.acquireRelease(
      Effect.sync(() => {
        const onMove = (event: PointerEvent) => Queue.offerUnsafe(queue, MapSurfaceMessage.MovedPointer({ clientX: event.clientX, clientY: event.clientY, buttons: event.buttons }));
        const onUp = () => Queue.offerUnsafe(queue, MapSurfaceMessage.ReleasedPointer());
        const onCancel = () => Queue.offerUnsafe(queue, MapSurfaceMessage.CanceledPointer());
        document.addEventListener("pointermove", onMove);
        document.addEventListener("pointerup", onUp);
        document.addEventListener("pointercancel", onCancel);
        return () => {
          document.removeEventListener("pointermove", onMove);
          document.removeEventListener("pointerup", onUp);
          document.removeEventListener("pointercancel", onCancel);
        };
      }),
      (release) => Effect.sync(release),
    ).pipe(Effect.andThen(Effect.never)),
  );

export const subscriptions = <Msg>(
  model: Option.Option<MapSurfaceModel>,
  toMsg: (message: MapSurfaceMessage) => Msg,
  options: { includeAnimationFrame?: boolean } = {},
) => {
  const isAnimating = Option.exists(model, (m) => Option.isSome(m.motion));
  const isPressing = Option.exists(model, (m) => Option.isSome(m.pointer));
  return [
    (options.includeAnimationFrame ?? true) && isAnimating && HtmlSubscription.onAnimationFrame((deltaMs) => toMsg(MapSurfaceMessage.TickedAnimationFrame({ deltaMs }))),
    isPressing && Subscription.make("mapSurfacePointer", pointerStream().pipe(Stream.map(toMsg))),
  ];
};
