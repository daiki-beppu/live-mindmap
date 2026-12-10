import { Effect, Option, Queue, Stream } from "effect";
import { Subscription } from "effect/ui";
import { HtmlSubscription } from "effect/ui/html";
import type { Model } from "./main.ts";
import { Message } from "./message.ts";

export const idleElapsedStream = ({ isWaiting, afterMs }: { isWaiting: boolean; afterMs: number }): Stream.Stream<Message> =>
  Stream.when(Stream.fromEffect(Effect.sleep(afterMs).pipe(Effect.as(Message.ElapsedIdleTime()))), Effect.sync(() => isWaiting));

export const pointerStream = (): Stream.Stream<Message> =>
  Stream.callback<Message>((queue) =>
    Effect.acquireRelease(
      Effect.sync(() => {
        const onMove = (event: PointerEvent) => Queue.offerUnsafe(queue, Message.MovedPointer({ clientX: event.clientX, clientY: event.clientY, buttons: event.buttons }));
        const onUp = () => Queue.offerUnsafe(queue, Message.ReleasedPointer());
        const onCancel = () => Queue.offerUnsafe(queue, Message.CanceledPointer());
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
  model: Option.Option<Model>,
  toMsg: (message: Message) => Msg,
  options: { includeAnimationFrame?: boolean } = {},
) => {
  const isAnimating = Option.exists(model, (m) => Option.isSome(m.motion));
  const isPressing = Option.exists(model, (m) => Option.isSome(m.pointer));
  return [
    (options.includeAnimationFrame ?? true) && isAnimating && HtmlSubscription.onAnimationFrame((deltaMs) => toMsg(Message.TickedAnimationFrame({ deltaMs }))),
    isPressing && Subscription.make("mapSurfacePointer", pointerStream().pipe(Stream.map(toMsg))),
  ];
};
