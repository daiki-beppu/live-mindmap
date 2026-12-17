import { Effect, Schema } from "effect";
import { Command } from "effect/ui";
import { ServerWrites } from "../serverWrites.ts";
import { SessionLayoutMessage } from "./message.ts";

export class RequestSpeakerName extends Command.Service<RequestSpeakerName>()(
  "RequestSpeakerName",
  { args: { label: Schema.String, name: Schema.String }, success: SessionLayoutMessage },
) {
  static readonly layer = this.toLayer(Effect.gen(function* () {
    const writes = yield* ServerWrites;
    return ({ label, name }: { readonly label: string; readonly name: string }) =>
      writes.speakerName(label, name).pipe(
        Effect.ignore({ log: "Debug", message: "話者の名前を server に送れない" }),
        Effect.as(SessionLayoutMessage.CompletedRequestSpeakerName()),
      );
  }));
}

export const WaitIntakeNoticeDismissal = Command.make(
  "WaitIntakeNoticeDismissal",
  { args: { version: Schema.Finite, durationMs: Schema.Finite } },
  ({ version, durationMs }) => Effect.sleep(durationMs).pipe(Effect.as(SessionLayoutMessage.DismissedIntakeNotice({ version }))),
);
