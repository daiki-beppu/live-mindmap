import { Effect, Fiber, Option, Queue, Schema, type Scope } from "effect";
import { Socket } from "effect/socket";
import { describe, expect, it } from "@effect/vitest";
import type { Snapshot } from "../../server/src/core/index.ts";
import { Viewers } from "../../server/src/viewers.ts";
import { init, update } from "../src/app/liveFeed/main.ts";
import { LiveFrame, LiveFeedMessage as Message } from "../src/app/liveFeed/message.ts";

const snapshot: Snapshot = {
  nodes: [
    { id: "root", parent: null, kind: "会議", text: "定例", evidence: [] },
    { id: "n1", parent: "root", kind: "議題", text: "採用", evidence: ["r1"] },
  ],
  round: 2, changes: [], remarks: [], currentTopic: "n1",
};

const decodeFrame = Schema.decodeUnknownOption(Schema.fromJsonString(LiveFrame));

const publishedData = Effect.fnUntraced(function* (publish: (viewers: typeof Viewers.Service) => Effect.Effect<void, never, Scope.Scope>): Effect.fn.Return<string> {
  return yield* Effect.scoped(Effect.gen(function* () {
    const viewers = yield* Viewers;
    const written = yield* Queue.make<string>();
    const write: Socket.Writer["write"] = (chunk) => Socket.isCloseEvent(chunk) ? Effect.void : Queue.offer(written, typeof chunk === "string" ? chunk : new TextDecoder().decode(chunk));
    const socket = Socket.Socket.of({
      [Socket.TypeId]: Socket.TypeId,
      reader: Effect.succeed({ pull: Effect.never, upgrade: Socket.SocketUpgradeError.unsupported }),
      writer: Effect.succeed({ write, writeAll: (chunks) => Effect.forEach(chunks, write, { discard: true }) }),
    });
    yield* publish(viewers);
    const connection = yield* Effect.forkChild(viewers.connect(socket));
    const data = yield* Queue.take(written);
    yield* Fiber.interrupt(connection);
    return data;
  }).pipe(Effect.provide(Viewers.layer)));
});

describe("/ws のスナップショットのフレーム", () => {
  it.effect("保持した堂々巡りの通知は接続時の送信とwebの検証を通り、Effect UIのModelに届く", () => Effect.gen(function*() {
    const text = "「進め方」が 10 分決まっていません。何を重視して決めるかを先に確かめませんか";
    const data = yield* publishedData((viewers) => Effect.flatMap(viewers.forSession, (send) => send({ type: "discussion-notice", text })));
    const frame = Option.getOrThrow(decodeFrame(data));
    expect(update(init(), Message.ReceivedLiveFrame({ frame, receivedAt: 0 })).model.discussionNotice).toEqual(Option.some(text));
  }));
  it.effect("server が送ったスナップショットは、web の受信を通ると同じ Snapshot として Model に入る", () => Effect.gen(function*() {
    const data = yield* publishedData((viewers) => Effect.flatMap(viewers.forSession, (send) => send({ type: "snapshot", snapshot })));
    const frame = Option.getOrThrow(decodeFrame(data));
    expect(update(init(), Message.ReceivedLiveFrame({ frame, receivedAt: 0 })).model.snapshot).toEqual(Option.some(snapshot));
  }));

  it.each([
    ["未知の type を持つ", { type: "unknown", snapshot }],
    ["未知の type とスナップショットの中身を並べた", { ...snapshot, type: "unknown" }],
    ["type の無い", snapshot],
  ])("%sフレームは decode で失敗する（スナップショットとして通らない）", (_, frame) => {
    expect(decodeFrame(JSON.stringify(frame))).toEqual(Option.none());
  });
});
