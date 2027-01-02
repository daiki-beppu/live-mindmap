import { Effect, Schema } from "effect";
import { Command } from "effect/ui";
import { ServerWrites } from "../serverWrites.ts";
import { MeetingMessage } from "./message.ts";

export class RequestSelfPause extends Command.Service<RequestSelfPause>()(
  "RequestSelfPause",
  { args: { paused: Schema.Boolean }, success: MeetingMessage },
) {
  static readonly layer = this.toLayer(Effect.gen(function* () {
    const writes = yield* ServerWrites;
    return ({ paused }: { readonly paused: boolean }) =>
      writes.selfPause(paused).pipe(
        Effect.ignore({ log: "Debug", message: "自分の一時停止を server に送れない" }),
        Effect.as(MeetingMessage.CompletedRequestSelfPause()),
      );
  }));
}

const failureText = (error: { readonly _tag: string; readonly message?: string; readonly status?: number }): string => {
  if (error._tag === "ServerUnreachable") return "サーバーに届きません";
  if (error._tag === "ServerRejected") return error.message || `サーバーが HTTP ${error.status} を返しました`;
  return error.message ?? "まとめ直しに失敗しました";
};

export class RequestReframeVoice extends Command.Service<RequestReframeVoice>()(
  "RequestReframeVoice",
  { args: { active: Schema.Boolean, at: Schema.Finite }, success: MeetingMessage },
) {
  static readonly layer = this.toLayer(Effect.gen(function* () {
    const writes = yield* ServerWrites;
    return ({ active, at }: { readonly active: boolean; readonly at: number }) =>
      writes.reframeVoice(active, at).pipe(
        Effect.ignore({ log: "Debug", message: "音声でのまとめ直し指示を server に送れない" }),
        Effect.as(MeetingMessage.CompletedRequestReframeVoice()),
      );
  }));
}

export class RequestRejectBlindspot extends Command.Service<RequestRejectBlindspot>()(
  "RequestRejectBlindspot",
  { args: { id: Schema.String }, success: MeetingMessage },
) {
  static readonly layer = this.toLayer(Effect.gen(function* () {
    const writes = yield* ServerWrites;
    return ({ id }: { readonly id: string }) =>
      writes.rejectBlindspot(id).pipe(
        Effect.ignore({ log: "Debug", message: "AI提案の却下を server に送れない" }),
        Effect.as(MeetingMessage.CompletedRequestRejectBlindspot()),
      );
  }));
}

export class RequestReframe extends Command.Service<RequestReframe>()(
  "RequestReframe",
  { args: { requestId: Schema.Finite, instruction: Schema.String }, success: MeetingMessage },
) {
  static readonly layer = this.toLayer(Effect.gen(function* () {
    const writes = yield* ServerWrites;
    return ({ requestId, instruction }: { readonly requestId: number; readonly instruction: string }) =>
      writes.reframe(instruction).pipe(
        Effect.map((result) => MeetingMessage.ReceivedReframeResult({ requestId, result })),
        Effect.catch((error) => Effect.succeed(MeetingMessage.FailedReframe({ requestId, message: failureText(error) }))),
      );
  }));
}
