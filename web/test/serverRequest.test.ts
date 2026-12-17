import { Effect, Fiber } from "effect";
import { describe, expect, it, vi } from "@effect/vitest";
import { ReframeResult } from "../../server/src/core/index.ts";
import { postJsonToServer, postToServer, ServerFetch, ServerRejected, ServerResponseInvalid } from "../src/app/serverRequest.ts";

const withFetch = <A, E>(send: typeof ServerFetch.Service, effect: Effect.Effect<A, E, never>) =>
  effect.pipe(Effect.provideService(ServerFetch, send)) as Effect.Effect<A, E>;

describe("server API 層", () => {
  it.effect("POST の path・method・JSON body を実際に組み立てる", () => Effect.gen(function*() {
    const send = vi.fn(async () => new Response(null, { status: 204 }));
    yield* withFetch(send, postToServer("/session/self-pause", { paused: true }));
    const [path, init] = send.mock.calls[0] as unknown as [string, RequestInit];
    expect(path).toBe("/session/self-pause");
    expect(init.method).toBe("POST");
    expect(init.headers).toEqual({ "content-type": "application/json" });
    expect(JSON.parse(String(init.body))).toEqual({ paused: true });
  }));

  it.effect("HTTP error は error JSON の message を写して ServerRejected になる", () => Effect.gen(function*() {
    const error = yield* Effect.flip(withFetch(async () => new Response(JSON.stringify({ error: "進行中のセッションがありません" }), { status: 409 }), postToServer("/session/reframe-voice", { active: true, at: 1 })));
    expect(error).toEqual(new ServerRejected({ status: 409, message: "進行中のセッションがありません" }));
  }));

  it.effect("成功応答の JSON は response Schema で decode する", () => Effect.gen(function*() {
    const value = { title: "整理解放", lines: [{ indent: 0, text: "論点" }, { indent: 1, text: "案" }, { indent: 2, text: "根拠" }] };
    const decoded = yield* withFetch(async () => new Response(JSON.stringify(value), { status: 200 }), postJsonToServer("/session/reframe", { instruction: "整えて" }, ReframeResult));
    expect(decoded).toEqual(value);
  }));

  it.effect("成功応答が response Schema に合わなければ ServerResponseInvalid になる", () => Effect.gen(function*() {
    const error = yield* Effect.flip(withFetch(async () => new Response(JSON.stringify({ title: "だけ" }), { status: 200 }), postJsonToServer("/session/reframe", { instruction: "整えて" }, ReframeResult)));
    expect(error).toBeInstanceOf(ServerResponseInvalid);
  }));

  it.effect("中断すると fetch に渡した AbortSignal を abort する", () => Effect.gen(function*() {
    let signal: AbortSignal | undefined;
    const send = vi.fn((_path: string, init: RequestInit) => {
      signal = init.signal ?? undefined;
      return new Promise<Response>(() => {});
    });
    const fiber = yield* Effect.forkChild(withFetch(send as typeof ServerFetch.Service, postToServer("/session/self-pause", { paused: true })));
    while (signal === undefined) yield* Effect.yieldNow;
    yield* Fiber.interrupt(fiber);
    expect(signal.aborted).toBe(true);
  }));
});
