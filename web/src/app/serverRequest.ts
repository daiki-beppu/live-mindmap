import { Context, Effect, Schema } from "effect";
import type { ServerRoutes } from "../../../server/src/serverProtocol.ts";

type PostPath = Extract<(typeof ServerRoutes)[keyof typeof ServerRoutes], { readonly method: "POST" }>["path"];

export class ServerUnreachable extends Schema.TaggedError<ServerUnreachable>()("ServerUnreachable", { cause: Schema.Defect() }) {}

export class ServerRejected extends Schema.TaggedError<ServerRejected>()("ServerRejected", { status: Schema.Number, message: Schema.optionalKey(Schema.String) }) {}

export class ServerResponseInvalid extends Schema.TaggedError<ServerResponseInvalid>()("ServerResponseInvalid", { message: Schema.String }) {}

export const ServerFetch = Context.Reference<(path: PostPath, init: RequestInit) => Promise<Response>>(
  "live-mindmap/ServerFetch",
  { defaultValue: () => (path, init) => fetch(path, init) },
);

const post = (path: PostPath, body: unknown): Effect.Effect<Response, ServerUnreachable | ServerRejected> =>
  Effect.flatMap(ServerFetch, (send) => Effect.tryPromise({
    try: (signal) => send(path, { signal, method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
    catch: (cause) => new ServerUnreachable({ cause }),
  })).pipe(Effect.flatMap((response) => {
    if (response.ok) return Effect.succeed(response);
    return Effect.flatMap(
      Effect.promise(async () => {
        try {
          const body: unknown = await response.json();
          return typeof body === "object" && body !== null && "error" in body && typeof body.error === "string" ? body.error : undefined;
        } catch {
          return undefined;
        }
      }),
      (message) => Effect.fail(new ServerRejected({ status: response.status, ...(message === undefined ? {} : { message }) })),
    );
  }));

export const postToServer = (path: PostPath, body: unknown): Effect.Effect<void, ServerUnreachable | ServerRejected> =>
  Effect.asVoid(post(path, body));

export const postJsonToServer = <A>(path: PostPath, body: unknown, schema: Schema.Decoder<A>): Effect.Effect<A, ServerUnreachable | ServerRejected | ServerResponseInvalid> =>
  Effect.gen(function* () {
    const response = yield* post(path, body);
    const json: unknown = yield* Effect.tryPromise({
      try: () => response.json(),
      catch: () => new ServerResponseInvalid({ message: "サーバーの応答が JSON ではありません" }),
    });
    return yield* Schema.decodeUnknownEffect(schema)(json).pipe(
      Effect.mapError((error) => new ServerResponseInvalid({ message: `サーバーの応答が不正です: ${error.message}` })),
    );
  });
