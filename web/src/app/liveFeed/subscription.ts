import { Clock, Context, Effect, Layer, Option, Predicate, Queue, Result, Schema, SchemaIssue, Stream } from "effect";
import { Subscription } from "effect/ui";
import type { ServerRoutes } from "../../../../server/src/serverProtocol.ts";
import { nextCaptionDeadline } from "../../captions.ts";
import type { LiveFeedModel } from "./main.ts";
import { LiveFrame, LiveFeedMessage } from "./message.ts";

export const RECONNECT_MS = 1000;

const decodeJson = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Unknown));
const decodeType = Schema.decodeUnknownOption(Schema.Struct({ type: Schema.String }));
const decodeFrame = Schema.decodeUnknownEffect(LiveFrame);
const warnedTypes = new Set<string | undefined>();

const warnUnreadableFrame = Effect.fnUntraced(function* (type: string | undefined, error: Schema.SchemaError): Effect.fn.Return<undefined> {
  if (warnedTypes.has(type)) return;
  warnedTypes.add(type);
  const paths = SchemaIssue.makeFormatterStandardSchemaV1()(error.issue).issues.map(({ path }) => {
    const keys = (path ?? []).map((segment) => String(Predicate.isObject(segment) ? segment.key : segment));
    return keys.length === 0 ? "$" : `$.${keys.join(".")}`;
  });
  yield* Effect.logWarning(`読めない画面の更新「${type === undefined ? "不明" : type}」を読み飛ばしました。server と画面の版がずれています。画面を読み込み直してください`, { paths });
  return undefined;
});

const liveFeedUrl = (location: Pick<Location, "protocol" | "host">): string => `${location.protocol === "https:" ? "wss" : "ws"}://${location.host}${"/ws" satisfies typeof ServerRoutes.feed.path}`;

type SocketEvent = { kind: "connected" } | { kind: "frame"; data: string } | { kind: "disconnected" };

export class LiveFeedBrowser extends Context.Service<LiveFeedBrowser, {
  readonly location: () => Pick<Location, "protocol" | "host">;
  readonly openSocket: (url: string) => WebSocket;
}>()("web/app/liveFeed/LiveFeedBrowser") {
  static readonly layer = Layer.succeed(LiveFeedBrowser, {
    location: () => location,
    openSocket: (url) => new WebSocket(url),
  });
}

const connection: Stream.Stream<SocketEvent, never, LiveFeedBrowser> = Stream.callback<SocketEvent, never, LiveFeedBrowser>((queue) =>
  Effect.acquireRelease(
    Effect.gen(function* () {
      const browser = yield* LiveFeedBrowser;
      return yield* Effect.sync(() => {
        const ws = browser.openSocket(liveFeedUrl(browser.location()));
        ws.onopen = () => void Queue.offerUnsafe(queue, { kind: "connected" });
        ws.onmessage = (event) => void Queue.offerUnsafe(queue, { kind: "frame", data: String(event.data) });
        ws.onclose = () => {
          Queue.offerUnsafe(queue, { kind: "disconnected" });
          Queue.endUnsafe(queue);
        };
        return ws;
      });
    }),
    (ws) =>
      Effect.sync(() => {
        ws.onopen = null;
        ws.onmessage = null;
        ws.onclose = null;
        ws.close();
      }),
  ),
);

const toMessage = (event: SocketEvent): Effect.Effect<LiveFeedMessage | undefined> => {
  if (event.kind === "connected") return Effect.succeed(LiveFeedMessage.ConnectedLiveFeed());
  if (event.kind === "disconnected") return Effect.succeed(LiveFeedMessage.DisconnectedLiveFeed());
  return Effect.gen(function* () {
    const json = yield* Effect.result(decodeJson(event.data));
    if (Result.isFailure(json)) return yield* warnUnreadableFrame(undefined, json.failure);
    const type = Option.getOrUndefined(decodeType(json.success))?.type;
    return yield* decodeFrame(json.success).pipe(
      Effect.flatMap((frame) => Effect.map(Clock.currentTimeMillis, (receivedAt) => LiveFeedMessage.ReceivedLiveFrame({ frame, receivedAt }))),
      Effect.catch((error) => warnUnreadableFrame(type, error)),
    );
  });
};

export const liveFeedStream: Stream.Stream<LiveFeedMessage, never, LiveFeedBrowser> = Stream.forever(
  Stream.concat(Stream.mapEffect(connection, toMessage).pipe(Stream.filter(Predicate.isNotUndefined)), Stream.drain(Stream.fromEffect(Effect.sleep(RECONNECT_MS)))),
);

export const captionDeadlineStream = (deadline: number | null): Stream.Stream<LiveFeedMessage> =>
  deadline === null
    ? Stream.empty
    : Stream.fromEffect(
        Effect.gen(function* () {
          yield* Effect.sleep(Math.max(0, deadline - (yield* Clock.currentTimeMillis)));
          return LiveFeedMessage.ReachedCaptionDeadline({ at: yield* Clock.currentTimeMillis });
        }),
      );

export const subscriptions = <Msg>(model: LiveFeedModel, toMsg: (message: LiveFeedMessage) => Msg) => {
  const deadline = nextCaptionDeadline(model.captions) ?? null;
  return [
    Subscription.make("liveFeed", liveFeedStream.pipe(Stream.map(toMsg))),
    deadline !== null && Subscription.make("captionDeadline", deadline, (d) => captionDeadlineStream(d).pipe(Stream.map(toMsg))),
  ];
};
