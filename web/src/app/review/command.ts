import { Effect, Schema } from "effect";
import { Command } from "effect/ui";
import { ReviewMessage } from "./message.ts";

export const REVIEW_AUDIO_ID = "review-audio";

const audioElement = Effect.sync(() => document.getElementById(REVIEW_AUDIO_ID) as HTMLAudioElement | null);

class AudioNotPlayed extends Schema.TaggedError<AudioNotPlayed>()("AudioNotPlayed", { isAborted: Schema.Boolean }) {}

// AbortError は別の play()/pause() に割り込まれただけで、鳴らせなかったのではない
export const PlayAudio = Command.make("PlayAudio", {}, () =>
  Effect.flatMap(audioElement, (audio) =>
    audio === null
      ? Effect.succeed(ReviewMessage.FailedPlayAudio({ isAborted: false }))
      : Effect.tryPromise({
          try: () => audio.play(),
          catch: (error) => new AudioNotPlayed({ isAborted: error instanceof DOMException && error.name === "AbortError" }),
        }).pipe(
          Effect.as(ReviewMessage.SucceededPlayAudio()),
          Effect.catch(({ isAborted }) => Effect.succeed(ReviewMessage.FailedPlayAudio({ isAborted }))),
        ),
  ),
);

export const PauseAudio = Command.make("PauseAudio", {}, () =>
  audioElement.pipe(
    Effect.map((audio) => {
      audio?.pause();
      return ReviewMessage.CompletedPauseAudio();
    }),
  ),
);

export const SeekAudio = Command.make("SeekAudio", { args: { time: Schema.Finite } }, ({ time }) =>
  audioElement.pipe(
    Effect.map((audio) => {
      if (audio !== null) audio.currentTime = time;
      return ReviewMessage.CompletedSeekAudio();
    }),
  ),
);

// defaultPlaybackRate も揃えるのは、src を差し替えたときに速さが戻らないようにするため
export const WriteAudioSettings = Command.make(
  "WriteAudioSettings",
  { args: { rate: Schema.Finite, muted: Schema.Boolean, volume: Schema.Finite } },
  ({ rate, muted, volume }) =>
    audioElement.pipe(
      Effect.map((audio) => {
        if (audio !== null) {
          audio.preservesPitch = true;
          audio.defaultPlaybackRate = rate;
          audio.playbackRate = rate;
          audio.muted = muted;
          audio.volume = volume;
        }
        return ReviewMessage.CompletedWriteAudioSettings();
      }),
    ),
);

const releaseFocus = Effect.sync(() => {
  const active = document.activeElement;
  if (active instanceof HTMLElement) active.blur();
});

export const ReleaseFocus = Command.make("ReleaseFocus", {}, () => releaseFocus.pipe(Effect.as(ReviewMessage.CompletedReleaseFocus())));

const waitNextFrame = Effect.callback<void>((resume) => {
  const id = requestAnimationFrame(() => resume(Effect.void));
  return Effect.sync(() => cancelAnimationFrame(id));
});

// Menu は閉じるときにボタンへフォーカスを戻すため、次の描画を待ってから最後にフォーカスを外す
export const ReleaseFocusAfterMenuClose = Command.make("ReleaseFocusAfterMenuClose", {}, () =>
  waitNextFrame.pipe(Effect.andThen(releaseFocus), Effect.as(ReviewMessage.CompletedReleaseFocusAfterMenuClose())),
);
