import { Effect, Schema } from "effect";
import { Command } from "effect/ui";
import type { SelfPauseBody } from "../../../../server/src/serverProtocol.ts";
import { postToServer } from "../serverRequest.ts";
import { MeetingMessage } from "./message.ts";

export const RequestSelfPause = Command.make(
  "RequestSelfPause",
  { args: { paused: Schema.Boolean } },
  ({ paused }) =>
    postToServer("/session/self-pause", { paused } satisfies typeof SelfPauseBody["Encoded"]).pipe(
      Effect.ignore({ log: "Debug", message: "自分の一時停止を server に送れない" }),
      Effect.as(MeetingMessage.CompletedRequestSelfPause()),
    ),
);
