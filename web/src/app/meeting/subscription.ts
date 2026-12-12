import { Option } from "effect";
import { keySubscription } from "../keys/subscription.ts";
import { subscriptions as liveFeedSubscriptions } from "../liveFeed/subscription.ts";
import { subscriptions as mapSurfaceSubscriptions } from "../mapSurface/subscription.ts";
import type { MeetingModel } from "./main.ts";

export const subscriptions = (model: MeetingModel) => {
  const hasSession = Option.isSome(model.session);
  const hasSelection = Option.exists(model.session, (s) => Option.isSome(s.mapSurface.viewing.selection));
  const surfaceModel = Option.flatMap(model.session, (s) =>
    Option.map(model.feed.snapshot, (snapshot) => ({ mode: "live" as const, snapshot, speakerNames: {}, ...s.mapSurface })),
  );
  return [
    hasSession && keySubscription("live", hasSelection),
    ...liveFeedSubscriptions(model.feed, (message) => message),
    ...mapSurfaceSubscriptions(surfaceModel, (message) => message),
  ];
};
