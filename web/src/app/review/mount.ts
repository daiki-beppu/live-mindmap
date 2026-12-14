// 背景のタブでは rAF が止まるので timeupdate も聞く
import { Effect, Queue, Stream } from "effect";
import { Mount } from "effect/ui";
import { ReviewMessage } from "./message.ts";

type Observed = typeof ReviewMessage.cases.UpdatedAudioTime.Type | typeof ReviewMessage.cases.EndedAudio.Type;

export const ObserveAudio = Mount.makeStream("ObserveAudio", {}, (element: HTMLAudioElement) =>
  Stream.callback<Observed>((queue) =>
    Effect.acquireRelease(
      Effect.sync(() => {
        const audio = element;
        const emitTime = () => Queue.offerUnsafe(queue, ReviewMessage.UpdatedAudioTime({ time: audio.currentTime }));
        let frame: number | undefined;
        const stopFrames = () => {
          if (frame !== undefined) cancelAnimationFrame(frame);
          frame = undefined;
        };
        const tick = () => {
          emitTime();
          frame = requestAnimationFrame(tick);
        };
        const startFrames = () => {
          if (frame === undefined) frame = requestAnimationFrame(tick);
        };
        const onEnded = () => {
          stopFrames();
          Queue.offerUnsafe(queue, ReviewMessage.EndedAudio());
        };
        audio.addEventListener("timeupdate", emitTime);
        audio.addEventListener("play", startFrames);
        audio.addEventListener("playing", startFrames);
        audio.addEventListener("pause", stopFrames);
        audio.addEventListener("ended", onEnded);
        if (!audio.paused) startFrames();
        return () => {
          stopFrames();
          audio.removeEventListener("timeupdate", emitTime);
          audio.removeEventListener("play", startFrames);
          audio.removeEventListener("playing", startFrames);
          audio.removeEventListener("pause", stopFrames);
          audio.removeEventListener("ended", onEnded);
        };
      }),
      (release) => Effect.sync(release),
    ).pipe(Effect.andThen(Effect.never)),
  ),
);

const fractionAt = (element: HTMLElement, clientX: number): number => {
  const { left, width } = element.getBoundingClientRect();
  return width > 0 ? Math.min(Math.max((clientX - left) / width, 0), 1) : 0;
};

type Pointed = typeof ReviewMessage.cases.MovedSeekPointer.Type | typeof ReviewMessage.cases.LeftSeekPointer.Type;

export const ObserveSeekPointer = Mount.makeStream("ObserveSeekPointer", {}, (element: HTMLElement) =>
  Stream.callback<Pointed>((queue) =>
    Effect.acquireRelease(
      Effect.sync(() => {
        const seek = element;
        const onMove = (event: PointerEvent) => Queue.offerUnsafe(queue, ReviewMessage.MovedSeekPointer({ fraction: fractionAt(seek, event.clientX) }));
        const onLeave = () => Queue.offerUnsafe(queue, ReviewMessage.LeftSeekPointer());
        seek.addEventListener("pointermove", onMove);
        seek.addEventListener("pointerleave", onLeave);
        return () => {
          seek.removeEventListener("pointermove", onMove);
          seek.removeEventListener("pointerleave", onLeave);
        };
      }),
      (release) => Effect.sync(release),
    ).pipe(Effect.andThen(Effect.never)),
  ),
);
