import { ServerFetch } from "../src/app/serverRequest.ts";
import { Effect } from "effect";
import { describe, expect, it, vi } from "@effect/vitest";
import { collectLogs } from "./debugLogs.ts";
import { fakeServerFetchLayer } from "./serverFetchFake.ts";
import { RequestSpeakerName } from "../src/app/sessionLayout/command.ts";
import { SessionLayoutMessage as Message } from "../src/app/sessionLayout/message.ts";

const request = (send: typeof ServerFetch.Service, label: string, name: string) =>
  RequestSpeakerName.make({ label, name }).effect.pipe(Effect.provide(fakeServerFetchLayer(send)));

describe("RequestSpeakerName の実行", () => {
  it.effect("label と name を POST /session/speaker-name の JSON 本文で送り、完了の Message を返す", () => Effect.gen(function*() {
    const fetchMock = vi.fn(async () => new Response(null, { status: 204 }));


    const result = yield* (request(fetchMock, "相手 B", "田中"));

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("/session/speaker-name");
    expect(init.method).toBe("POST");
    expect(JSON.parse(String(init.body))).toEqual({ label: "相手 B", name: "田中" });
    expect(result).toEqual(Message.CompletedRequestSpeakerName());
  }));

  it.effect("送れなかった・断られたときも、画面は変えず（名前は /ws の frame でだけ変わる）完了の Message を返す", () => Effect.gen(function*() {
    expect(yield* (request(async () => { throw new TypeError("network"); }, "相手 B", "田中"))).toEqual(Message.CompletedRequestSpeakerName());
    expect(yield* (request(async () => new Response(null, { status: 409 }), "相手 B", "田中"))).toEqual(Message.CompletedRequestSpeakerName());
  }));

  for (const status of [409, 500]) {
    it.effect(`status ${status} の応答は失敗として Debug ログに残し、完了の Message を返す`, () => Effect.gen(function*() {
      const { result, logs } = yield* collectLogs(request(async () => new Response(null, { status }), "相手 B", "田中"));
      expect(result).toEqual(Message.CompletedRequestSpeakerName());
      expect(logs).toContainEqual({ level: "Debug", message: "話者の名前を server に送れない" });
    }));
  }

  it.effect("2xx の応答では失敗のログを出さない", () => Effect.gen(function*() {
    const { logs } = yield* collectLogs(request(async () => new Response(null, { status: 204 }), "相手 B", "田中"));
    expect(logs).not.toContainEqual(expect.objectContaining({ message: "話者の名前を server に送れない" }));
  }));
});
