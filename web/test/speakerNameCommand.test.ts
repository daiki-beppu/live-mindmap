import { Effect, Layer } from "effect";
import { describe, expect, it, vi } from "@effect/vitest";
import { collectLogs } from "./debugLogs.ts";
import { fakeServerWritesLayer } from "./serverWritesFake.ts";
import { RequestSpeakerName } from "../src/app/sessionLayout/command.ts";
import { SessionLayoutMessage as Message } from "../src/app/sessionLayout/message.ts";
import { ServerRejected, ServerUnreachable } from "../src/app/serverRequest.ts";

const request = (writes: Parameters<typeof fakeServerWritesLayer>[0]) =>
  RequestSpeakerName.make({ label: "相手 B", name: "田中" }).effect.pipe(
    Effect.provide(RequestSpeakerName.layer.pipe(Layer.provideMerge(fakeServerWritesLayer(writes)))),
  );

describe("RequestSpeakerName の実行", () => {
  it.effect("label と name を domain service へ渡し、完了の Message を返す", () => Effect.gen(function*() {
    const speakerName = vi.fn(() => Effect.void);
    const result = yield* request({ speakerName });
    expect(speakerName).toHaveBeenCalledWith("相手 B", "田中");
    expect(result).toEqual(Message.CompletedRequestSpeakerName());
  }));

  it.effect("送れなかった・断られたときも、画面は変えず（名前は /ws の frame でだけ変わる）完了の Message を返す", () => Effect.gen(function*() {
    expect(yield* request({ speakerName: () => Effect.fail(new ServerUnreachable({ cause: new TypeError("network") })) })).toEqual(Message.CompletedRequestSpeakerName());
    expect(yield* request({ speakerName: () => Effect.fail(new ServerRejected({ status: 409 })) })).toEqual(Message.CompletedRequestSpeakerName());
  }));

  it.effect("失敗は Debug ログに残し、完了の Message を返す", () => Effect.gen(function*() {
    const { result, logs } = yield* collectLogs(request({ speakerName: () => Effect.fail(new ServerRejected({ status: 500 })) }));
    expect(result).toEqual(Message.CompletedRequestSpeakerName());
    expect(logs).toContainEqual({ level: "Debug", message: "話者の名前を server に送れない" });
  }));

  it.effect("成功では失敗のログを出さない", () => Effect.gen(function*() {
    const { logs } = yield* collectLogs(request({}));
    expect(logs).not.toContainEqual(expect.objectContaining({ message: "話者の名前を server に送れない" }));
  }));
});
