import { ServerFetch } from "../src/app/serverRequest.ts";
import { Effect } from "effect";
import { describe, expect, it, vi } from "vitest";
import { runCollectingLogs } from "./debugLogs.ts";
import { RequestSelfPause } from "../src/app/meeting/command.ts";
import { MeetingMessage as Message } from "../src/app/meeting/message.ts";

const request = (send: typeof ServerFetch.Service, paused: boolean) =>
  RequestSelfPause.make({ paused }).effect.pipe(Effect.provideService(ServerFetch, send));

describe("RequestSelfPause の実行", () => {
  for (const paused of [true, false]) {
    it(`paused:${paused} を POST /session/self-pause の JSON 本文で送り、完了の Message を返す`, async () => {
      const fetchMock = vi.fn(async () => new Response(null, { status: 204 }));

      const result = await Effect.runPromise(request(fetchMock, paused));
      expect(fetchMock).toHaveBeenCalledTimes(1);
      const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
      expect(url).toBe("/session/self-pause");
      expect(init.method).toBe("POST");
      expect(JSON.parse(String(init.body))).toEqual({ paused });
      expect(result).toEqual(Message.CompletedRequestSelfPause());
    });
  }

  it("送れなかった・断られたときも、画面は変えず完了の Message を返す", async () => {
    expect(await Effect.runPromise(request(async () => { throw new TypeError("network"); }, true))).toEqual(Message.CompletedRequestSelfPause());
    expect(await Effect.runPromise(request(async () => new Response(null, { status: 409 }), false))).toEqual(Message.CompletedRequestSelfPause());
  });

  for (const status of [409, 500]) {
    it(`status ${status} の応答は失敗として Debug ログに残し、完了の Message を返す`, async () => {
      const { result, logs } = await runCollectingLogs(request(async () => new Response(null, { status }), false));
      expect(result).toEqual(Message.CompletedRequestSelfPause());
      expect(logs).toContainEqual({ level: "Debug", message: "自分の一時停止を server に送れない" });
    });
  }

  it("2xx の応答では失敗のログを出さない", async () => {
    const { logs } = await runCollectingLogs(request(async () => new Response(null, { status: 204 }), false));
    expect(logs).not.toContainEqual(expect.objectContaining({ message: "自分の一時停止を server に送れない" }));
  });
});
