import { Effect, Schema } from "effect";
import { Command } from "effect/ui";
import { ReframeResult } from "../../../../server/src/core/index.ts";
import type { ReframeBody, ReframeVoiceBody, SelfPauseBody } from "../../../../server/src/serverProtocol.ts";
import { postJsonToServer, postToServer } from "../serverRequest.ts";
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

const failureText = (error: { readonly _tag: string; readonly message?: string; readonly status?: number }): string => {
  if (error._tag === "ServerUnreachable") return "サーバーに届きません";
  if (error._tag === "ServerRejected") return error.message ?? `サーバーが HTTP ${error.status} を返しました`;
  return error.message ?? "まとめ直しに失敗しました";
};

export const RequestReframeVoice = Command.make(
  "RequestReframeVoice",
  { args: { active: Schema.Boolean, at: Schema.Finite } },
  ({ active, at }) =>
    postToServer("/session/reframe-voice", { active, at } satisfies typeof ReframeVoiceBody["Encoded"]).pipe(
      Effect.ignore({ log: "Debug", message: "音声でのまとめ直し指示を server に送れない" }),
      Effect.as(MeetingMessage.CompletedRequestReframeVoice()),
    ),
);

export const RequestReframe = Command.make(
  "RequestReframe",
  { args: { requestId: Schema.Number, instruction: Schema.String } },
  ({ requestId, instruction }) =>
    postJsonToServer("/session/reframe", { instruction } satisfies typeof ReframeBody["Encoded"], ReframeResult).pipe(
      Effect.map((result) => MeetingMessage.ReceivedReframeResult({ requestId, result })),
      Effect.catch((error) => Effect.succeed(MeetingMessage.FailedReframe({ requestId, message: failureText(error) }))),
    ),
);
