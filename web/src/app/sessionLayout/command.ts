import { Effect, Schema } from "effect";
import { Command } from "effect/ui";
import type { SpeakerNameBody } from "../../../../server/src/serverProtocol.ts";
import { postToServer } from "../serverRequest.ts";
import { SessionLayoutMessage } from "./message.ts";

export const RequestSpeakerName = Command.make(
  "RequestSpeakerName",
  { args: { label: Schema.String, name: Schema.String } },
  ({ label, name }) =>
    postToServer("/session/speaker-name", { label, name } satisfies typeof SpeakerNameBody["Encoded"]).pipe(
      Effect.ignore({ log: "Debug", message: "話者の名前を server に送れない" }),
      Effect.as(SessionLayoutMessage.CompletedRequestSpeakerName()),
    ),
);

export const WaitIntakeNoticeDismissal = Command.make(
  "WaitIntakeNoticeDismissal",
  { args: { version: Schema.Finite, durationMs: Schema.Finite } },
  ({ version, durationMs }) => Effect.sleep(durationMs).pipe(Effect.as(SessionLayoutMessage.DismissedIntakeNotice({ version }))),
);
