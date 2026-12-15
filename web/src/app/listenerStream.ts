import { Effect, Queue, Stream } from "effect";

export const listenerStream = <Msg>(register: (offer: (message: Msg) => void) => () => void): Stream.Stream<Msg> =>
  Stream.callback<Msg>((queue) =>
    Effect.acquireRelease(
      Effect.sync(() => register((message) => Queue.offerUnsafe(queue, message))),
      (release) => Effect.sync(release),
    ).pipe(Effect.andThen(Effect.never)),
  );
