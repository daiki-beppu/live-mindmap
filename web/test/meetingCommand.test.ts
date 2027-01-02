import { Effect, Layer } from "effect";
import { describe, expect, it, vi } from "@effect/vitest";
import { collectLogs } from "./debugLogs.ts";
import { fakeServerWritesLayer } from "./serverWritesFake.ts";
import { RequestReframe, RequestReframeVoice, RequestRejectBlindspot, RequestSelfPause } from "../src/app/meeting/command.ts";
import { MeetingMessage as Message } from "../src/app/meeting/message.ts";
import { ServerRejected, ServerResponseInvalid, ServerUnreachable } from "../src/app/serverRequest.ts";

const selfPause = (writes: Parameters<typeof fakeServerWritesLayer>[0], paused: boolean) =>
  RequestSelfPause.make({ paused }).effect.pipe(
    Effect.provide(RequestSelfPause.layer.pipe(Layer.provideMerge(fakeServerWritesLayer(writes)))),
  );

describe("RequestSelfPause の実行", () => {
  for (const paused of [true, false]) {
    it.effect(`paused:${paused} を domain service へ渡し、完了の Message を返す`, () => Effect.gen(function*() {
      const selfPauseMock = vi.fn(() => Effect.void);
      const result = yield* selfPause({ selfPause: selfPauseMock }, paused);
      expect(selfPauseMock).toHaveBeenCalledWith(paused);
      expect(result).toEqual(Message.CompletedRequestSelfPause());
    }));
  }

  it.effect("送れなかった・断られたときも、画面は変えず完了の Message を返す", () => Effect.gen(function*() {
    const unreachable = { selfPause: () => Effect.fail(new ServerUnreachable({ cause: new TypeError("network") })) };
    const rejected = { selfPause: () => Effect.fail(new ServerRejected({ status: 409 })) };
    expect(yield* selfPause(unreachable, true)).toEqual(Message.CompletedRequestSelfPause());
    expect(yield* selfPause(rejected, false)).toEqual(Message.CompletedRequestSelfPause());
  }));

  it.effect("失敗は Debug ログに残し、完了の Message を返す", () => Effect.gen(function*() {
    const writes = { selfPause: () => Effect.fail(new ServerRejected({ status: 500 })) };
    const { result, logs } = yield* collectLogs(selfPause(writes, false));
    expect(result).toEqual(Message.CompletedRequestSelfPause());
    expect(logs).toContainEqual({ level: "Debug", message: "自分の一時停止を server に送れない" });
  }));

  it.effect("成功では失敗のログを出さない", () => Effect.gen(function*() {
    const { logs } = yield* collectLogs(selfPause({}, false));
    expect(logs).not.toContainEqual(expect.objectContaining({ message: "自分の一時停止を server に送れない" }));
  }));
});

describe("RequestRejectBlindspot の実行", () => {
  it.effect("提案 id を domain service へ渡し、完了の Message を返す", () => Effect.gen(function*() {
    const rejectBlindspot = vi.fn(() => Effect.void);
    const result = yield* RequestRejectBlindspot.make({ id: "bp1" }).effect.pipe(
      Effect.provide(RequestRejectBlindspot.layer.pipe(Layer.provideMerge(fakeServerWritesLayer({ rejectBlindspot })))),
    );
    expect(rejectBlindspot).toHaveBeenCalledWith("bp1");
    expect(result).toEqual(Message.CompletedRequestRejectBlindspot());
  }));

  it.effect("失敗は Debug ログに残し、完了の Message を返す", () => Effect.gen(function*() {
    const writes = fakeServerWritesLayer({ rejectBlindspot: () => Effect.fail(new ServerRejected({ status: 404 })) });
    const { result, logs } = yield* collectLogs(RequestRejectBlindspot.make({ id: "bp1" }).effect.pipe(
      Effect.provide(RequestRejectBlindspot.layer.pipe(Layer.provideMerge(writes))),
    ));
    expect(result).toEqual(Message.CompletedRequestRejectBlindspot());
    expect(logs).toContainEqual({ level: "Debug", message: "AI提案の却下を server に送れない" });
  }));
});

describe("RequestReframeVoice の実行", () => {
  it.effect("active と at を domain service へ渡し、完了の Message を返す", () => Effect.gen(function*() {
    const reframeVoice = vi.fn(() => Effect.void);
    const result = yield* RequestReframeVoice.make({ active: true, at: 12 }).effect.pipe(
      Effect.provide(RequestReframeVoice.layer.pipe(Layer.provideMerge(fakeServerWritesLayer({ reframeVoice })))),
    );
    expect(reframeVoice).toHaveBeenCalledWith(true, 12);
    expect(result).toEqual(Message.CompletedRequestReframeVoice());
  }));

  it.effect("音声指示の失敗は Debug ログに残し、完了の Message を返す", () => Effect.gen(function*() {
    const writes = fakeServerWritesLayer({ reframeVoice: () => Effect.fail(new ServerRejected({ status: 409 })) });
    const { result, logs } = yield* collectLogs(RequestReframeVoice.make({ active: false, at: 12 }).effect.pipe(
      Effect.provide(RequestReframeVoice.layer.pipe(Layer.provideMerge(writes))),
    ));
    expect(result).toEqual(Message.CompletedRequestReframeVoice());
    expect(logs).toContainEqual({ level: "Debug", message: "音声でのまとめ直し指示を server に送れない" });
  }));
});

const reframeResult = { title: "派ごとの整理", lines: [{ indent: 0, text: "A 派" }, { indent: 1, text: "利点" }, { indent: 2, text: "速い" }] };
const reframe = (writes: Parameters<typeof fakeServerWritesLayer>[0]) =>
  RequestReframe.make({ requestId: 1, instruction: "派ごとに" }).effect.pipe(
    Effect.provide(RequestReframe.layer.pipe(Layer.provideMerge(fakeServerWritesLayer(writes)))),
  );

describe("RequestReframe の実行", () => {
  it.effect("instruction を domain service へ渡し、結果の Message を返す", () => Effect.gen(function*() {
    const reframeMock = vi.fn(() => Effect.succeed(reframeResult));
    const message = yield* reframe({ reframe: reframeMock });
    expect(reframeMock).toHaveBeenCalledWith("派ごとに");
    expect(message).toEqual(Message.ReceivedReframeResult({ requestId: 1, result: reframeResult }));
  }));

  it.effect("server の error 本文を失敗の Message に写す", () => Effect.gen(function*() {
    const message = yield* reframe({ reframe: () => Effect.fail(new ServerRejected({ status: 409, message: "進行中のセッションがありません" })) });
    expect(message).toEqual(Message.FailedReframe({ requestId: 1, message: "進行中のセッションがありません" }));
  }));

  it.effect("エラー本文がなければ HTTP status を返す", () => Effect.gen(function*() {
    const message = yield* reframe({ reframe: () => Effect.fail(new ServerRejected({ status: 500 })) });
    expect(message).toEqual(Message.FailedReframe({ requestId: 1, message: "サーバーが HTTP 500 を返しました" }));
  }));

  it.effect("不正な応答の理由を失敗の Message に写す", () => Effect.gen(function*() {
    const message = yield* reframe({ reframe: () => Effect.fail(new ServerResponseInvalid({ message: "応答が不正です" })) });
    expect(message).toEqual(Message.FailedReframe({ requestId: 1, message: "応答が不正です" }));
  }));
});
