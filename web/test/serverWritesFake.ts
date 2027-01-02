import { Effect, Layer } from "effect";
import { ServerWrites } from "../src/app/serverWrites.ts";

export const fakeServerWritesLayer = (overrides: Partial<typeof ServerWrites.Service> = {}) =>
  Layer.succeed(ServerWrites, {
    selfPause: () => Effect.void,
    reframeVoice: () => Effect.void,
    reframe: () => Effect.die(new Error("reframe の fake が未定義です")),
    speakerName: () => Effect.void,
    rejectBlindspot: () => Effect.void,
    ...overrides,
  });
