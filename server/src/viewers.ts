import { Array as Arr, Context, Effect, FiberSet, Layer, PubSub, type Scope } from "effect";
import { Socket } from "effect/socket";
import type { ViewerFrame as ViewerFrameSchema } from "./core/index.ts";

const FEED_END = Symbol("live-mindmap/server/Viewers/end");
type Payload = { readonly data: string; readonly interactive?: string };
type Feed = Payload | typeof FEED_END;

export type ViewerFrame = ViewerFrameSchema;
export type SendFrame<F extends ViewerFrame = ViewerFrame> = (frame: F) => Effect.Effect<void>;
export type NotIntakeFrame = Exclude<ViewerFrame, { type: "intake" }>;

const END_FRAMES: {
  readonly [F in ViewerFrame as F["type"]]: F | "keep";
} = {
  snapshot: "keep",
  captions: { type: "captions", bubbles: [] },
  intake: { type: "intake", status: "none" },
  "screen-notice": { type: "screen-notice", text: null },
  "discussion-notice": { type: "discussion-notice", text: null },
  "tap-notice": { type: "tap-notice", text: null },
  "self-pause": { type: "self-pause", paused: false },
  "diff-update": { type: "diff-update", state: null },
  "session-mode": { type: "session-mode", local: false, session: null },
  "speaker-names": "keep",
  reframe: { type: "reframe", status: "none" },
};

const retainedFrames = (retained: ReadonlyMap<string, Payload>): Payload[] => Object.keys(END_FRAMES).flatMap((kind) => {
  const data = retained.get(kind);
  return data === undefined ? [] : [data];
});

export class Viewers extends Context.Service<Viewers, {
  forSession: Effect.Effect<SendFrame, never, Scope.Scope>;
  connect: (socket: Socket.Socket, interactive?: boolean) => Effect.Effect<void, Socket.SocketError>;
  drained: Effect.Effect<void>;
}>()("live-mindmap/server/Viewers") {
  static readonly layer: Layer.Layer<Viewers> = Layer.effect(Viewers)(Effect.gen(function* () {
    const retained = new Map<string, Payload>();
    const updates = yield* PubSub.unbounded<Feed>();
    const connections = yield* FiberSet.make();

    const publish = (frame: ViewerFrame) => {
      const data: Payload = frame.type === "session-mode" && frame.session != null
        ? { data: JSON.stringify(frame), interactive: JSON.stringify({ ...frame, canRejectBlindspots: true }) }
        : { data: JSON.stringify(frame) };
      retained.set(frame.type, data);
      PubSub.publishUnsafe(updates, data);
    };

    const forSession = Effect.gen(function* () {
      const sent = new Set<string>();
      yield* Effect.addFinalizer(() => Effect.sync(() => {
        for (const [kind, frame] of Object.entries(END_FRAMES)) {
          if (sent.has(kind) && frame !== "keep") publish(frame);
        }
      }));
      return (frame: ViewerFrame) => Effect.sync(() => {
        sent.add(frame.type);
        publish(frame);
      });
    });

    const deliver = Effect.fnUntraced(function* (subscription: PubSub.Subscription<Feed>, writer: Socket.Writer, encode: (frame: Payload) => string) {
      for (;;) {
        const taken = yield* PubSub.takeAll(subscription);
        const frames = taken.filter((frame): frame is Payload => frame !== FEED_END).map(encode);
        if (Arr.isArrayNonEmpty(frames)) yield* writer.writeAll(frames);
        if (frames.length < taken.length) return;
      }
    });

    const connect = Effect.fnUntraced(function* (socket: Socket.Socket, interactive = false) {
      const encode = (frame: Payload) => interactive ? frame.interactive ?? frame.data : frame.data;
      // reader を取るところで upgrade が確定する。ブラウザ向けの配信は送信だけなので、
      // pull の値は使わず、切断（pull の失敗）を知るためだけに読む
      const reader = yield* socket.reader;
      const writer = yield* socket.writer;
      const subscription = yield* PubSub.subscribe(updates);
      yield* Effect.withFiber((fiber) => FiberSet.add(connections, fiber));
      for (const data of retainedFrames(retained)) yield* writer.write(encode(data));
      return yield* Effect.raceFirst(deliver(subscription, writer, encode), Effect.forever(reader.pull));
    }, Effect.scoped);

    const drained = Effect.andThen(PubSub.end(updates, FEED_END), FiberSet.awaitEmpty(connections));

    return Viewers.of({ forSession, connect, drained });
  }));
}
