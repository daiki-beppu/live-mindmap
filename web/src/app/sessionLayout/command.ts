import { Effect, Schema } from "effect";
import { Command } from "effect/ui";
import type { SpeakerNameBody } from "../../../../server/src/serverProtocol.ts";
import { postToServer } from "../serverRequest.ts";
import { Message } from "./message.ts";

export const RequestSpeakerName = Command.make(
  "RequestSpeakerName",
  { args: { label: Schema.String, name: Schema.String } },
  ({ label, name }) =>
    postToServer("/session/speaker-name", { label, name } satisfies typeof SpeakerNameBody["Encoded"]).pipe(
      Effect.ignore({ log: "Debug", message: "話者の名前を server に送れない" }),
      Effect.as(Message.CompletedRequestSpeakerName()),
    ),
);

// autofocus は文書で最初の 1 回しか効かないので、押すたびにフォーカスを移す
export const FocusSpeakerNameInput = Command.make(
  "FocusSpeakerNameInput",
  { args: { id: Schema.String } },
  ({ id }) =>
    Effect.callback<Message>((resume) => {
      const done = () => resume(Effect.succeed(Message.CompletedFocusSpeakerNameInput()));
      const focusNow = (): boolean => {
        const el = document.getElementById(id);
        if (el instanceof HTMLElement) {
          el.focus();
          return true;
        }
        return false;
      };
      if (focusNow()) {
        done();
      } else {
        queueMicrotask(() => {
          if (focusNow()) {
            done();
          } else if (typeof requestAnimationFrame === "function") {
            requestAnimationFrame(() => {
              focusNow();
              done();
            });
          } else {
            done();
          }
        });
      }
    }),
);

export const WaitIntakeNoticeDismissal = Command.make(
  "WaitIntakeNoticeDismissal",
  { args: { version: Schema.Finite, durationMs: Schema.Finite } },
  ({ version, durationMs }) => Effect.sleep(durationMs).pipe(Effect.as(Message.DismissedIntakeNotice({ version }))),
);
