import { Option } from "effect";
import { listenerStream } from "../listenerStream.ts";
import { Subscription } from "effect/ui";
import { isFromEditable, keySubscription } from "../keys/subscription.ts";
import { subscriptions as liveFeedSubscriptions } from "../liveFeed/subscription.ts";
import { subscriptions as mapSurfaceSubscriptions } from "../mapSurface/subscription.ts";
import { MeetingMessage } from "./message.ts";
import { reframeSnapshot } from "./reframeMap.ts";
import type { MeetingModel } from "./main.ts";

const reframeVoiceStream = listenerStream<MeetingMessage>((offer) => {
  const starts = (raw: Event) => {
    const event = raw as KeyboardEvent;
    if (event.repeat || event.isComposing || event.metaKey || event.ctrlKey || event.altKey || event.key.toLowerCase() !== "r" || isFromEditable(event)) return;
    event.preventDefault();
    offer(MeetingMessage.StartedReframeVoice({ at: Date.now() }));
  };
  const ends = (raw: Event) => {
    const event = raw as KeyboardEvent;
    if (event.key.toLowerCase() !== "r") return;
    event.preventDefault();
    offer(MeetingMessage.EndedReframeVoice({ at: Date.now() }));
  };
  const blur = () => offer(MeetingMessage.EndedReframeVoice({ at: Date.now() }));
  document.addEventListener("keydown", starts);
  document.addEventListener("keyup", ends);
  window.addEventListener("blur", blur);
  return () => {
    document.removeEventListener("keydown", starts);
    document.removeEventListener("keyup", ends);
    window.removeEventListener("blur", blur);
  };
});

const reframeVoiceSubscription = Subscription.make("reframeVoice", reframeVoiceStream);

export const subscriptions = (model: MeetingModel) => {
  const hasSession = Option.isSome(model.session);
  const hasSelection = Option.exists(model.session, (s) =>
    Option.isSome(s.reframe.result) && Option.isSome(s.reframe.surface) ? Option.isSome(s.reframe.surface.value.viewing.selection) : Option.isSome(s.mapSurface.viewing.selection));
  const surfaceModel = Option.flatMap(model.session, (s) => {
    if (Option.isSome(s.reframe.result) && Option.isSome(s.reframe.surface)) {
      return Option.some({ mode: "live" as const, snapshot: reframeSnapshot(s.reframe.result.value), speakerNames: {}, ...s.reframe.surface.value });
    }
    return Option.map(model.feed.snapshot, (snapshot) => ({ mode: "live" as const, snapshot, speakerNames: {}, ...s.mapSurface }));
  });
  return [
    hasSession && keySubscription("live", hasSelection),
    hasSession && reframeVoiceSubscription,
    ...liveFeedSubscriptions(model.feed, (message) => message),
    ...mapSurfaceSubscriptions(surfaceModel, (message) => message),
  ];
};
