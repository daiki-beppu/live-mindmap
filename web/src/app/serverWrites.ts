import { Context, Effect, Layer } from "effect";
import { ReframeResult } from "../../../server/src/core/index.ts";
import type { BlindspotRejectBody, ReframeBody, ReframeVoiceBody, SelfPauseBody, SpeakerNameBody } from "../../../server/src/serverProtocol.ts";
import { postJsonToServer, postToServer, type ServerRejected, type ServerResponseInvalid, type ServerUnreachable } from "./serverRequest.ts";

export type ServerWriteError = ServerUnreachable | ServerRejected;
export type ReframeWriteError = ServerWriteError | ServerResponseInvalid;

export class ServerWrites extends Context.Service<ServerWrites, {
  readonly selfPause: (paused: boolean) => Effect.Effect<void, ServerWriteError>;
  readonly reframeVoice: (active: boolean, at: number) => Effect.Effect<void, ServerWriteError>;
  readonly reframe: (instruction: string) => Effect.Effect<ReframeResult, ReframeWriteError>;
  readonly speakerName: (label: string, name: string) => Effect.Effect<void, ServerWriteError>;
  readonly rejectBlindspot: (id: string) => Effect.Effect<void, ServerWriteError>;
}>()("live-mindmap/web/ServerWrites") {
  static readonly layer = Layer.succeed(ServerWrites, {
    selfPause: (paused) => postToServer("/session/self-pause", { paused } satisfies typeof SelfPauseBody["Encoded"]),
    reframeVoice: (active, at) => postToServer("/session/reframe-voice", { active, at } satisfies typeof ReframeVoiceBody["Encoded"]),
    reframe: (instruction) => postJsonToServer("/session/reframe", { instruction } satisfies typeof ReframeBody["Encoded"], ReframeResult),
    speakerName: (label, name) => postToServer("/session/speaker-name", { label, name } satisfies typeof SpeakerNameBody["Encoded"]),
    rejectBlindspot: (id) => postToServer("/session/blindspot-reject", { id } satisfies typeof BlindspotRejectBody["Encoded"]),
  });
}
