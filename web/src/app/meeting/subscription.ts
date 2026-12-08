import { Option, Stream } from "effect";
import { Subscription } from "effect/ui";
import { keyPressStream } from "../keys/subscription.ts";
import * as LiveFeed from "../liveFeed/subscription.ts";
import { subscriptions as mapSurfaceSubscriptions } from "../mapSurface/subscription.ts";
import type { Model } from "./main.ts";
import { Message } from "./message.ts";

export const subscriptions = (model: Model) => {
  const hasSession = Option.isSome(model.session);
  const hasSelection = Option.exists(model.session, (s) => Option.isSome(s.mapSurface.viewing.selection));
  const surfaceModel = Option.flatMap(model.session, (s) =>
    Option.map(model.feed.snapshot, (snapshot) => ({ mode: "live" as const, snapshot, speakerNames: {}, ...s.mapSurface })),
  );
  return [
    hasSession &&
      Subscription.make(
        "keys",
        hasSelection,
        (selected) => keyPressStream({ screen: "live", hasSelection: () => selected }).pipe(Stream.map((m) => Message.PressedKey(m))),
      ),
    ...LiveFeed.subscriptions(model.feed, (message) => Message.GotLiveFeedMessage({ message })),
    ...mapSurfaceSubscriptions(surfaceModel, (message) => Message.GotMapSurfaceMessage({ message })),
  ];
};
