import { Effect, Fiber } from "effect";
import { describe, expect, it, vi } from "@effect/vitest";
import { ServerWrites } from "../src/app/serverWrites.ts";
import { ServerFetch, ServerRejected, ServerResponseInvalid, ServerUnreachable } from "../src/app/serverRequest.ts";

const reframeResult = { title: "整理解放", lines: [{ indent: 0, text: "論点" }, { indent: 1, text: "案" }, { indent: 2, text: "根拠" }] };

const withFetch = <A, E>(send: typeof ServerFetch.Service, run: (writes: typeof ServerWrites.Service) => Effect.Effect<A, E>) =>
  Effect.flatMap(ServerWrites, run).pipe(Effect.provide(ServerWrites.layer), Effect.provideService(ServerFetch, send));

describe("server API 層", () => {
  it.effect("4 種類の書き込みをそれぞれの宛先へ JSON で POST する", () => Effect.gen(function*() {
    const requests: Array<unknown> = [];
    const send: typeof ServerFetch.Service = async (path, init) => {
      requests.push([path, init.method, init.headers, JSON.parse(String(init.body))]);
      return Response.json(reframeResult);
    };
    yield* withFetch(send, (writes) => Effect.gen(function*() {
      yield* writes.selfPause(false);
      yield* writes.reframeVoice(true, 12);
      yield* writes.speakerName("相手 B", "田中");
      yield* writes.reframe("整えて");
    }));
    const headers = { "content-type": "application/json" };
    expect(requests).toEqual([
      ["/session/self-pause", "POST", headers, { paused: false }],
      ["/session/reframe-voice", "POST", headers, { active: true, at: 12 }],
      ["/session/speaker-name", "POST", headers, { label: "相手 B", name: "田中" }],
      ["/session/reframe", "POST", headers, { instruction: "整えて" }],
    ]);
  }));

  it.effect("通信失敗は原因を保持して ServerUnreachable になる", () => Effect.gen(function*() {
    const cause = new TypeError("network");
    const error = yield* Effect.flip(withFetch(async () => { throw cause; }, (writes) => writes.selfPause(true)));
    expect(error).toEqual(new ServerUnreachable({ cause }));
  }));

  it.effect("HTTP error は error JSON の message を写して ServerRejected になる", () => Effect.gen(function*() {
    const error = yield* Effect.flip(withFetch(async () => new Response(JSON.stringify({ error: "進行中のセッションがありません" }), { status: 409 }), (writes) => writes.reframeVoice(true, 1)));
    expect(error).toEqual(new ServerRejected({ status: 409, message: "進行中のセッションがありません" }));
  }));

  it.effect("成功応答の JSON は response Schema で decode する", () => Effect.gen(function*() {
    const decoded = yield* withFetch(async () => Response.json(reframeResult), (writes) => writes.reframe("整えて"));
    expect(decoded).toEqual(reframeResult);
  }));

  it.effect("成功応答が response Schema に合わなければ ServerResponseInvalid になる", () => Effect.gen(function*() {
    const error = yield* Effect.flip(withFetch(async () => new Response(JSON.stringify({ title: "だけ" }), { status: 200 }), (writes) => writes.reframe("整えて")));
    expect(error).toBeInstanceOf(ServerResponseInvalid);
  }));

  it.effect("中断すると fetch に渡した AbortSignal を abort する", () => Effect.gen(function*() {
    let signal: AbortSignal | undefined;
    const send = vi.fn((_path: string, init: RequestInit) => {
      signal = init.signal ?? undefined;
      return new Promise<Response>(() => {});
    });
    const fiber = yield* Effect.forkChild(withFetch(send, (writes) => writes.selfPause(true)));
    while (signal === undefined) yield* Effect.yieldNow;
    yield* Fiber.interrupt(fiber);
    expect(signal.aborted).toBe(true);
  }));
});
