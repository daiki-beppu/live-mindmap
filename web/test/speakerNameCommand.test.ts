import { ServerFetch } from "../src/app/serverRequest.ts";
import { Effect } from "effect";
import { describe, expect, it, vi } from "vitest";
import { runCollectingLogs } from "./debugLogs.ts";
import { RequestSpeakerName } from "../src/app/sessionLayout/command.ts";
import { SessionLayoutMessage as Message } from "../src/app/sessionLayout/message.ts";

const request = (send: typeof ServerFetch.Service, label: string, name: string) =>
  RequestSpeakerName.make({ label, name }).effect.pipe(Effect.provideService(ServerFetch, send));

describe("RequestSpeakerName の実行", () => {
  it("label と name を POST /session/speaker-name の JSON 本文で送り、完了の Message を返す", async () => {
    const fetchMock = vi.fn(async () => new Response(null, { status: 204 }));


    const result = await Effect.runPromise(request(fetchMock, "相手 B", "田中"));

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("/session/speaker-name");
    expect(init.method).toBe("POST");
    expect(JSON.parse(String(init.body))).toEqual({ label: "相手 B", name: "田中" });
    expect(result).toEqual(Message.CompletedRequestSpeakerName());
  });

  it("送れなかった・断られたときも、画面は変えず（名前は /ws の frame でだけ変わる）完了の Message を返す", async () => {
    expect(await Effect.runPromise(request(async () => { throw new TypeError("network"); }, "相手 B", "田中"))).toEqual(Message.CompletedRequestSpeakerName());
    expect(await Effect.runPromise(request(async () => new Response(null, { status: 409 }), "相手 B", "田中"))).toEqual(Message.CompletedRequestSpeakerName());
  });

  for (const status of [409, 500]) {
    it(`status ${status} の応答は失敗として Debug ログに残し、完了の Message を返す`, async () => {
      const { result, logs } = await runCollectingLogs(request(async () => new Response(null, { status }), "相手 B", "田中"));
      expect(result).toEqual(Message.CompletedRequestSpeakerName());
      expect(logs).toContainEqual({ level: "Debug", message: "話者の名前を server に送れない" });
    });
  }

  it("2xx の応答では失敗のログを出さない", async () => {
    const { logs } = await runCollectingLogs(request(async () => new Response(null, { status: 204 }), "相手 B", "田中"));
    expect(logs).not.toContainEqual(expect.objectContaining({ message: "話者の名前を server に送れない" }));
  });
});
