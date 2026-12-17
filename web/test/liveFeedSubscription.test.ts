import { Clock, Effect, Fiber, Layer, Logger, Queue, Stream } from "effect";
import { TestClock } from "effect/testing";
import { afterEach, beforeEach, describe, expect, it, vi } from "@effect/vitest";
import type { Snapshot } from "../../server/src/core/index.ts";
import { LiveFeedMessage as Message } from "../src/app/liveFeed/message.ts";
import { init, update } from "../src/app/liveFeed/main.ts";
import { captionDeadlineStream, liveFeedStream, LiveFeedBrowser, RECONNECT_MS } from "../src/app/liveFeed/subscription.ts";
import { spokenBubble, spokenFrame } from "./fixtures/captions.ts";

class FakeWebSocket {
  static instances: FakeWebSocket[] = [];
  onopen: ((e?: unknown) => void) | null = null;
  onmessage: ((e: { data: string }) => void) | null = null;
  onclose: ((e?: unknown) => void) | null = null;
  close = vi.fn();
  readonly url: string;
  constructor(url: string) {
    this.url = url;
    FakeWebSocket.instances.push(this);
  }
  open() {
    this.onopen?.();
  }
  receive(data: string) {
    this.onmessage?.({ data });
  }
  drop() {
    this.onclose?.();
  }
}

const node = (id: string, parent: string | null) => ({ id, parent, kind: parent === null ? ("会議" as const) : ("議題" as const), text: id, evidence: parent ? ["r1"] : [] });
const snapshot: Snapshot = { nodes: [node("root", null), node("A", "root")], round: 1, changes: [], remarks: [] };

const sockets = () => FakeWebSocket.instances;
let testLocation = { protocol: "http:", host: "localhost:1" };

type Collector<A> = A[] & { queue: Queue.Queue<A>; taken: number };

const makeCollector = Effect.fnUntraced(function* <A>(): Effect.fn.Return<Collector<A>> {
  const queue = yield* Queue.make<A>();
  const collected = [] as unknown as Collector<A>;
  Object.defineProperty(collected, "queue", { value: queue });
  Object.defineProperty(collected, "taken", { value: 0, writable: true });
  return collected;
});

const waitForMessages = Effect.fnUntraced(function* <A>(collected: Collector<A>, count: number) {
  while (collected.taken < count) {
    yield* Queue.take(collected.queue);
    collected.taken += 1;
  }
});

const waitForReconnectTimer = Effect.gen(function* () {
  yield* TestClock.adjust(0);
  const clock = yield* TestClock.testClockWith(Effect.succeed);
  const deadline = (yield* Clock.currentTimeMillis) + RECONNECT_MS;
  const pending = () => clock.stateUnsafe().sleeps.some(([at]) => at === deadline);
  if (!pending()) return yield* Effect.die(new Error("再接続タイマーの登録"));
  return pending;
});

type LiveFeedHarness = {
  readonly collected: Collector<typeof Message.Type>;
  readonly fiber: Fiber.Fiber<void, unknown>;
  readonly connections: Queue.Queue<FakeWebSocket>;
};

const startLiveFeed = Effect.fnUntraced(function* (stream: Stream.Stream<typeof Message.Type, never, LiveFeedBrowser>): Effect.fn.Return<LiveFeedHarness, never, import("effect/Scope").Scope> {
  const connections = yield* Queue.make<FakeWebSocket>();
  const browserLayer = Layer.succeed(LiveFeedBrowser, {
    url: () => `${testLocation.protocol === "https:" ? "wss" : "ws"}://${testLocation.host}/ws`,
    openSocket: (url) => {
      const socket = new FakeWebSocket(url);
      Queue.offerUnsafe(connections, socket);
      return socket as unknown as WebSocket;
    },
  });
  const collected = yield* makeCollector<typeof Message.Type>();
  const fiber = yield* Effect.forkChild(
    Stream.runForEach(stream, (m) => Effect.sync(() => void collected.push(m)).pipe(Effect.andThen(Queue.offer(collected.queue, m)))).pipe(Effect.provide(browserLayer)),
  );
  yield* Queue.take(connections);
  return { collected, fiber, connections };
});

const run = Effect.fnUntraced(function* <A>(body: (collected: Collector<typeof Message.Type>, fiber: Fiber.Fiber<void, unknown>, connections: Queue.Queue<FakeWebSocket>) => Effect.Effect<A, never, import("effect/Scope").Scope>): Effect.fn.Return<A, never, import("effect/Scope").Scope> {
  const { collected, fiber, connections } = yield* startLiveFeed(liveFeedStream);
  return yield* body(collected, fiber, connections).pipe(Effect.ensuring(Fiber.interrupt(fiber)));
});

beforeEach(() => {
  FakeWebSocket.instances = [];
  testLocation = { protocol: "http:", host: "localhost:1" };
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("接続先", () => {
  it.effect.each([
    ["http:", "ws://localhost:1/ws"] as const,
    ["https:", "wss://localhost:1/ws"] as const,
  ])("location.protocol が %s なら %s につなぐ（同じホストの /ws）", ([protocol, url]) => Effect.gen(function*() {
    testLocation = { protocol, host: "localhost:1" };
    yield* run(() => Effect.sync(() => expect(sockets().map((s) => s.url)).toEqual([url])));
  }));
});

describe("事実を Message にする", () => {
  it.effect("open は ConnectedLiveFeed、close は DisconnectedLiveFeed になる", () => Effect.gen(function*() {
    yield* run((collected) =>
      Effect.gen(function* () {
        sockets()[0]!.open();
        yield* waitForMessages(collected, 1);
        expect(collected).toEqual([Message.ConnectedLiveFeed()]);
        sockets()[0]!.drop();
        yield* waitForMessages(collected, 2);
        yield* waitForReconnectTimer;
        expect(collected).toEqual([Message.ConnectedLiveFeed(), Message.DisconnectedLiveFeed()]);
      }),
    );
  }));

  it.effect("server が送る 8 種類の type の frame を decode して ReceivedLiveFrame にする", () => Effect.gen(function*() {
    const frames = [
      { type: "snapshot", snapshot },
      { type: "captions", bubbles: [{ id: "c1", track: "相手", speaker: "相手 A", label: "仮", start: 1, end: 2, text: "こんにち", settledLength: 0 }] },
      { type: "intake", status: "interrupted" },
      { type: "screen-notice", text: "共有画面は使っていません" },
      { type: "tap-notice", text: null },
      { type: "diff-update", state: { status: "paused", reason: "ChatGPT の利用上限" } },
      { type: "session-mode", local: true },
      { type: "self-pause", paused: true, reason: "自動" },
    ] as const;
    yield* run((collected) =>
      Effect.gen(function* () {
        sockets()[0]!.open();
        for (const f of frames) sockets()[0]!.receive(JSON.stringify(f));
        yield* waitForMessages(collected, frames.length + 1);
        expect(collected).toEqual([Message.ConnectedLiveFeed(), ...frames.map((frame) => Message.ReceivedLiveFrame({ frame, receivedAt: 0 }))]);
      }),
    );
  }));

  it.effect("frame を受けた時刻は、Subscription が Clock から付ける（接続や切断の事実には付けない）", () => Effect.gen(function*() {
    yield* run((collected) =>
      Effect.gen(function* () {
        sockets()[0]!.open();
        yield* TestClock.adjust(500);
        sockets()[0]!.receive(JSON.stringify({ type: "intake", status: "stopped" }));
        yield* waitForMessages(collected, 2);
        yield* TestClock.adjust(250);
        sockets()[0]!.receive(JSON.stringify({ type: "intake", status: "running" }));
        yield* waitForMessages(collected, 3);
        expect(collected).toEqual([
          Message.ConnectedLiveFeed(),
          Message.ReceivedLiveFrame({ frame: { type: "intake", status: "stopped" }, receivedAt: 500 }),
          Message.ReceivedLiveFrame({ frame: { type: "intake", status: "running" }, receivedAt: 750 }),
        ]);
      }),
    );
  }));

  it.effect("type が snapshot でない frame は、スナップショットを持っていても、スナップショットとして扱わない（知らない type・不正な payload）", () => Effect.gen(function*() {
    yield* run((collected) =>
      Effect.gen(function* () {
        const ws = sockets()[0]!;
        ws.open();
        ws.receive(JSON.stringify({ type: "snapshot", snapshot }));
        ws.receive(JSON.stringify({ type: "future-frame", snapshot }));
        ws.receive(JSON.stringify({ type: "captions", bubbles: "x", snapshot }));
        ws.receive(JSON.stringify({ type: "intake", status: "stopped" }));
        yield* waitForMessages(collected, 3);
        expect(collected).toEqual([
          Message.ConnectedLiveFeed(),
          Message.ReceivedLiveFrame({ frame: { type: "snapshot", snapshot }, receivedAt: 0 }),
          Message.ReceivedLiveFrame({ frame: { type: "intake", status: "stopped" }, receivedAt: 0 }),
        ]);
        expect(sockets()).toHaveLength(1);
      }),
    );
  }));

  it.effect("壊れた JSON・知らない type・形の合わない frame は Message にせず、その後の frame は届き続ける（画面を止めない）", () => Effect.gen(function*() {
    yield* run((collected) =>
      Effect.gen(function* () {
        const ws = sockets()[0]!;
        ws.open();
        ws.receive("これは JSON ではない");
        ws.receive(JSON.stringify({ type: "future-frame", x: 1 }));
        ws.receive(JSON.stringify({ type: "captions", bubbles: [{ id: "c", track: "他人", label: "なし", start: 0, end: 1, text: "x" }] }));
        ws.receive(JSON.stringify({ type: "intake", status: "unknown-status" }));
        ws.receive(JSON.stringify({ type: "self-pause", paused: "yes" }));
        ws.receive(JSON.stringify({ type: "self-pause" }));
        ws.receive(JSON.stringify({ type: "self-pause", paused: true }));
        ws.receive(JSON.stringify({ type: "self-pause", paused: true, reason: "判定できない" }));
        ws.receive(JSON.stringify({ type: "intake", status: "stopped" }));
        yield* waitForMessages(collected, 2);
        expect(collected).toEqual([Message.ConnectedLiveFeed(), Message.ReceivedLiveFrame({ frame: { type: "intake", status: "stopped" }, receivedAt: 0 })]);
        expect(sockets()).toHaveLength(1);
      }),
    );
  }));
});

type LogEntry = ReturnType<typeof Logger.formatStructured.log>;

const runPage = Effect.fnUntraced(function* (body: (messages: Collector<typeof Message.Type>, logs: LogEntry[], connections: Queue.Queue<FakeWebSocket>) => Effect.Effect<void, never, import("effect/Scope").Scope>) {
  vi.resetModules();
  const { liveFeedStream: pageStream } = yield* Effect.promise(() => import("../src/app/liveFeed/subscription.ts"));
  const logs: LogEntry[] = [];
  const logger = Logger.map(Logger.formatStructured, (entry) => void logs.push(entry));
  const { collected, fiber, connections } = yield* startLiveFeed(pageStream).pipe(Effect.provide(Logger.layer([logger])));
  yield* body(collected, logs, connections).pipe(Effect.ensuring(Fiber.interrupt(fiber)), Effect.provide(Logger.layer([logger])));
});

const warningSentence = (type: string) => `読めない画面の更新「${type}」を読み飛ばしました。server と画面の版がずれています。画面を読み込み直してください`;
const warningText = (entry: LogEntry) => JSON.stringify({ message: entry.message, cause: entry.cause, annotations: entry.annotations });
const flushFrames = Effect.fnUntraced(function* (messages: Collector<typeof Message.Type>, status: "stopped" | "running") {
  sockets().at(-1)!.receive(JSON.stringify({ type: "intake", status }));
  for (;;) {
    yield* Queue.take(messages.queue);
    messages.taken += 1;
    const message = messages[messages.taken - 1]!;
    if (message._tag === "ReceivedLiveFrame" && message.frame.type === "intake" && message.frame.status === status) return;
  }
});

describe("読めない frame の警告", () => {
  it.effect.each([
    {
      type: "captions",
      frame: { type: "captions", bubbles: [{ ...spokenBubble("字幕本文の秘密"), track: "不正値の秘密" }] },
      path: "track",
      secrets: ["字幕本文の秘密", "不正値の秘密"],
    },
    {
      type: "snapshot",
      frame: { type: "snapshot", snapshot: { ...snapshot, nodes: [{ ...node("root", null), text: "マップ本文の秘密" }], round: "不正値の秘密" } },
      path: "round",
      secrets: ["マップ本文の秘密", "不正値の秘密"],
    },
  ])("$type の不正な payload は type と失敗位置だけを Warning に出し、本文を出さない", ({ type, frame, path, secrets }) => Effect.gen(function*() {
    yield* runPage((messages, logs) =>
      Effect.gen(function* () {
        sockets()[0]!.open();
        sockets()[0]!.receive(JSON.stringify(frame));
        yield* flushFrames(messages, "stopped");
        expect(logs).toHaveLength(1);
        expect(logs[0]!.level).toBe("WARN");
        expect(warningText(logs[0]!)).toContain(warningSentence(type));
        expect(warningText(logs[0]!)).toContain(path);
        for (const entry of logs) {
          for (const secret of secrets) expect(warningText(entry)).not.toContain(secret);
        }
      }),
    );
  }));

  it.effect("最上位の type ごとに一度だけ警告し、payload 内の type で分類しない", () => Effect.gen(function*() {
    yield* runPage((messages, logs) =>
      Effect.gen(function* () {
        const ws = sockets()[0]!;
        ws.open();
        yield* flushFrames(messages, "running");
        expect(logs).toEqual([]);
        ws.receive(JSON.stringify({ type: "future-a", payload: { type: "future-b", text: "未知の本文の秘密" } }));
        ws.receive(JSON.stringify({ type: "future-a", payload: { text: "別の本文の秘密" } }));
        ws.receive(JSON.stringify({ type: "future-b" }));
        yield* flushFrames(messages, "stopped");
        expect(logs).toHaveLength(2);
        expect(warningText(logs[0]!)).toContain(warningSentence("future-a"));
        expect(warningText(logs[1]!)).toContain(warningSentence("future-b"));
        for (const entry of logs) {
          expect(entry.level).toBe("WARN");
          expect(warningText(entry)).toContain("$");
          expect(warningText(entry)).not.toContain("未知の本文の秘密");
          expect(warningText(entry)).not.toContain("別の本文の秘密");
        }
      }),
    );
  }));

  it.effect("type を読めない入力は一組で一度だけ警告し、実際の文字列 type と衝突しない", () => Effect.gen(function*() {
    yield* runPage((messages, logs) =>
      Effect.gen(function* () {
        const ws = sockets()[0]!;
        ws.open();
        yield* flushFrames(messages, "running");
        for (const data of [
          '{"type": "壊れた本文の秘密"',
          JSON.stringify({ payload: { type: "future-a" } }),
          JSON.stringify({ type: 7 }),
          JSON.stringify({ type: null }),
          JSON.stringify([{ type: "future-b" }]),
          "null",
          "42",
          JSON.stringify("本文中の type の秘密"),
        ]) ws.receive(data);
        yield* flushFrames(messages, "stopped");
        expect(logs).toHaveLength(1);
        const entry = logs[0]!;
        expect(entry.level).toBe("WARN");
        const text = warningText(entry);
        const match = /読めない画面の更新「([^」]*)」を読み飛ばしました。server と画面の版がずれています。画面を読み込み直してください/.exec(text);
        expect(match).not.toBeNull();
        expect(text.replace(match![0], "")).toMatch(/\$|root|ルート|\[\]|\//);
        for (const secret of ["壊れた本文の秘密", "本文中の type の秘密", "future-a", "future-b"]) expect(text).not.toContain(secret);
        ws.receive(JSON.stringify({ type: match![1] }));
        yield* flushFrames(messages, "running");
        expect(logs).toHaveLength(2);
        expect(warningText(logs[1]!)).toContain(warningSentence(match![1]!));
      }),
    );
  }));

  it.effect("同じページでつなぎ直しても既知の type と type 不明の警告を増やさず、新しい type は警告する", () => Effect.gen(function*() {
    yield* runPage((messages, logs, connections) =>
      Effect.gen(function* () {
        const first = sockets()[0]!;
        first.open();
        first.receive(JSON.stringify({ type: "captions", bubbles: "bad" }));
        first.receive("{");
        yield* flushFrames(messages, "stopped");
        const before = [...logs];
        first.drop();
        yield* waitForMessages(messages, 3);
        yield* waitForReconnectTimer;
        expect(first.close).toHaveBeenCalled();
        yield* TestClock.adjust(RECONNECT_MS);
        yield* Queue.take(connections);
        const second = sockets()[1]!;
        second.open();
        second.receive(JSON.stringify({ type: "captions", bubbles: null }));
        second.receive(JSON.stringify({ type: false }));
        second.receive(JSON.stringify({ type: "future-after-reconnect" }));
        yield* flushFrames(messages, "running");
        expect(before).toHaveLength(2);
        expect(logs.slice(0, 2)).toEqual(before);
        expect(logs).toHaveLength(3);
        expect(warningText(logs[2]!)).toContain(warningSentence("future-after-reconnect"));
        expect(second.close).not.toHaveBeenCalled();
      }),
    );
  }));

  it.effect("不正な更新を画面に通知せず既存のマップと字幕を保ち、同じ接続で後続の正常更新を届ける", () => Effect.gen(function*() {
    yield* runPage((messages) =>
      Effect.gen(function* () {
        const ws = sockets()[0]!;
        ws.open();
        const frames = [{ type: "snapshot", snapshot }, spokenFrame("表示済みの字幕")] as const;
        for (const frame of frames) ws.receive(JSON.stringify(frame));
        yield* waitForMessages(messages, 3);
        const before = messages.reduce((model, m) => update(model, m).model, init());
        ws.receive(JSON.stringify({ type: "captions", bubbles: "bad" }));
        ws.receive(JSON.stringify({ type: "snapshot", snapshot: "bad" }));
        ws.receive(JSON.stringify({ type: "future-frame", text: "通知してはいけない" }));
        ws.receive("{");
        yield* flushFrames(messages, "stopped");
        expect(messages).toEqual([
          Message.ConnectedLiveFeed(),
          ...frames.map((frame) => Message.ReceivedLiveFrame({ frame, receivedAt: 0 })),
          Message.ReceivedLiveFrame({ frame: { type: "intake", status: "stopped" }, receivedAt: 0 }),
        ]);
        expect(messages.reduce((model, m) => update(model, m).model, init())).toEqual({ ...before, intake: "stopped" });
        expect(sockets()).toHaveLength(1);
        expect(ws.close).not.toHaveBeenCalled();
      }),
    );
  }));
});

describe("1 秒後のつなぎ直し", () => {
  it.effect("切れた直後は新しくつながず、RECONNECT_MS（1,000 ms）ちょうどでつなぎ直す。つなぎ直した先の事実も届く", () => Effect.gen(function*() {
    expect(RECONNECT_MS).toBe(1000);
    yield* run((collected, _fiber, connections) =>
      Effect.gen(function* () {
        sockets()[0]!.open();
        sockets()[0]!.drop();
        yield* waitForMessages(collected, 2);
        yield* waitForReconnectTimer;
        expect(sockets()).toHaveLength(1);

        yield* TestClock.adjust(RECONNECT_MS - 1);
        expect(sockets()).toHaveLength(1);

        yield* TestClock.adjust(1);
        yield* Queue.take(connections);
        expect(sockets()[1]!.url).toBe(sockets()[0]!.url);

        sockets()[1]!.open();
        sockets()[1]!.receive(JSON.stringify({ type: "session-mode", local: true }));
        yield* waitForMessages(collected, 4);
        expect(collected).toEqual([
          Message.ConnectedLiveFeed(),
          Message.DisconnectedLiveFeed(),
          Message.ConnectedLiveFeed(),
          Message.ReceivedLiveFrame({ frame: { type: "session-mode", local: true }, receivedAt: RECONNECT_MS }),
        ]);
      }),
    );
  }));

  it.effect("切れるたびにつなぎ直す（2 回続けて切れても、そのたびに 1,000 ms 後）", () => Effect.gen(function*() {
    yield* run((collected, _fiber, connections) =>
      Effect.gen(function* () {
        sockets()[0]!.drop();
        yield* waitForMessages(collected, 1);
        yield* waitForReconnectTimer;
        yield* TestClock.adjust(RECONNECT_MS);
        yield* Queue.take(connections);

        sockets()[1]!.drop();
        yield* waitForMessages(collected, 2);
        yield* waitForReconnectTimer;
        yield* TestClock.adjust(RECONNECT_MS - 1);
        expect(sockets()).toHaveLength(2);
        yield* TestClock.adjust(1);
        yield* Queue.take(connections);
      }),
    );
  }));

  it.effect("つながっている間は、時間が経っても新しくつながない", () => Effect.gen(function*() {
    yield* run((collected) =>
      Effect.gen(function* () {
        sockets()[0]!.open();
        yield* waitForMessages(collected, 1);
        yield* TestClock.adjust(RECONNECT_MS * 5);
        expect(sockets()).toHaveLength(1);
      }),
    );
  }));
});

describe("止めたとき", () => {
  it.effect("つながっている最中に止めると socket を閉じ、その後に切れても、時間が経っても、つなぎ直さない", () => Effect.gen(function*() {
    yield* run((collected, fiber) =>
      Effect.gen(function* () {
        sockets()[0]!.open();
        yield* waitForMessages(collected, 1);
        yield* Fiber.interrupt(fiber);
        expect(sockets()[0]!.close).toHaveBeenCalled();

        sockets()[0]!.drop();
        yield* TestClock.adjust(RECONNECT_MS * 5);
        expect(sockets()).toHaveLength(1);
        expect(collected).toEqual([Message.ConnectedLiveFeed()]);
      }),
    );
  }));

  it.effect("切れて待っている最中に止めると、つなぎ直しは予約されたままにならない", () => Effect.gen(function*() {
    yield* run((collected, fiber) =>
      Effect.gen(function* () {
        sockets()[0]!.drop();
        yield* waitForMessages(collected, 1);
        const pending = yield* waitForReconnectTimer;
        yield* Fiber.interrupt(fiber);
        expect(pending()).toBe(false);

        yield* TestClock.adjust(RECONNECT_MS * 5);
        expect(sockets()).toHaveLength(1);
      }),
    );
  }));
});

describe("字幕の期限", () => {
  const collect = Effect.fnUntraced(function* (deadline: number | null) {
    const collected = yield* makeCollector<typeof Message.Type>();
    const clock = yield* TestClock.testClockWith(Effect.succeed);
    const fiber = yield* Effect.forkChild(
      Stream.runForEach(captionDeadlineStream(deadline), (m) => Effect.sync(() => void collected.push(m)).pipe(Effect.andThen(Queue.offer(collected.queue, m)))),
    );
    if (deadline === null) {
      yield* Fiber.join(fiber);
    } else {
      yield* TestClock.adjust(0);
      if (!clock.stateUnsafe().sleeps.some(([at]) => at === deadline)) return yield* Effect.die(new Error("字幕期限の登録"));
    }
    const before = [...collected];
    yield* TestClock.adjust(999);
    const almost = [...collected];
    yield* TestClock.adjust(1);
    if (deadline !== null) yield* waitForMessages(collected, 1);
    yield* Fiber.interrupt(fiber);
    return { before, almost, after: [...collected] };
  });

  it.effect("期限の時刻まで待って、来た時刻つきで 1 回だけ届ける", () => Effect.gen(function*() {
    const { before, almost, after } = yield* collect(1000);

    expect(before).toEqual([]);
    expect(almost).toEqual([]);
    expect(after).toEqual([Message.ReachedCaptionDeadline({ at: 1000 })]);
  }));

  it.effect("期限が無ければ何も届けない", () => Effect.gen(function*() {
    expect((yield* collect(null)).after).toEqual([]);
  }));
});
