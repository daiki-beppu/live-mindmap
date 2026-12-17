import { ServerFetch } from "../src/app/serverRequest.ts";
import { Effect } from "effect";
import { describe, expect, it, vi } from "@effect/vitest";
import { collectLogs } from "./debugLogs.ts";
import { fakeServerFetchLayer } from "./serverFetchFake.ts";
import { RequestReframe, RequestSelfPause } from "../src/app/meeting/command.ts";
import { MeetingMessage as Message } from "../src/app/meeting/message.ts";

const request = (send: typeof ServerFetch.Service, paused: boolean) =>
  RequestSelfPause.make({ paused }).effect.pipe(Effect.provide(fakeServerFetchLayer(send)));

describe("RequestSelfPause の実行", () => {
  for (const paused of [true, false]) {
    it.effect(`paused:${paused} を POST /session/self-pause の JSON 本文で送り、完了の Message を返す`, () => Effect.gen(function*() {
      const fetchMock = vi.fn(async () => new Response(null, { status: 204 }));

      const result = yield* (request(fetchMock, paused));
      expect(fetchMock).toHaveBeenCalledTimes(1);
      const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
      expect(url).toBe("/session/self-pause");
      expect(init.method).toBe("POST");
      expect(JSON.parse(String(init.body))).toEqual({ paused });
      expect(result).toEqual(Message.CompletedRequestSelfPause());
    }));
  }

  it.effect("送れなかった・断られたときも、画面は変えず完了の Message を返す", () => Effect.gen(function*() {
    expect(yield* (request(async () => { throw new TypeError("network"); }, true))).toEqual(Message.CompletedRequestSelfPause());
    expect(yield* (request(async () => new Response(null, { status: 409 }), false))).toEqual(Message.CompletedRequestSelfPause());
  }));

  for (const status of [409, 500]) {
    it.effect(`status ${status} の応答は失敗として Debug ログに残し、完了の Message を返す`, () => Effect.gen(function*() {
      const { result, logs } = yield* collectLogs(request(async () => new Response(null, { status }), false));
      expect(result).toEqual(Message.CompletedRequestSelfPause());
      expect(logs).toContainEqual({ level: "Debug", message: "自分の一時停止を server に送れない" });
    }));
  }

  it.effect("2xx の応答では失敗のログを出さない", () => Effect.gen(function*() {
    const { logs } = yield* collectLogs(request(async () => new Response(null, { status: 204 }), false));
    expect(logs).not.toContainEqual(expect.objectContaining({ message: "自分の一時停止を server に送れない" }));
  }));
});

const reframeRequest = (send: typeof ServerFetch.Service, instruction: string) =>
  RequestReframe.make({ requestId: 1, instruction }).effect.pipe(Effect.provide(fakeServerFetchLayer(send)));

describe("RequestReframe の実行", () => {
  const result = { title: "派ごとの整理", lines: [{ indent: 0, text: "A 派" }, { indent: 1, text: "利点" }, { indent: 2, text: "速い" }] };

  it.effect("観点を POST /session/reframe の JSON 本文で送り、結果の Message を返す", () => Effect.gen(function*() {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify(result), { status: 200, headers: { "content-type": "application/json" } }));

    const message = yield* (reframeRequest(fetchMock, "派ごとに、利点と欠点を並べて"));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("/session/reframe");
    expect(init.method).toBe("POST");
    expect(JSON.parse(String(init.body))).toEqual({ instruction: "派ごとに、利点と欠点を並べて" });
    expect(message).toEqual(Message.ReceivedReframeResult({ requestId: 1, result }));
  }));

  it.effect("サーバーの error 本文を失敗の Message に写す", () => Effect.gen(function*() {
    const message = yield* (reframeRequest(async () => new Response(JSON.stringify({ error: "進行中のセッションがありません" }), { status: 409 }), "派ごとに"));
    expect(message).toEqual(Message.FailedReframe({ requestId: 1, message: "進行中のセッションがありません" }));
  }));

  it.effect("応答が結果の形でなければ失敗の Message を返す", () => Effect.gen(function*() {
    const message = yield* (reframeRequest(async () => new Response(JSON.stringify({ title: "だけ" }), { status: 200 }), "派ごとに"));
    expect(message._tag).toBe("FailedReframe");
  }));
});
