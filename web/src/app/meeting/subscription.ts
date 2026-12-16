import { Option } from "effect";
import { listenerStream } from "../listenerStream.ts";
import { Subscription } from "effect/ui";
import { halfWidthKeyOf } from "../../imeKey.ts";
import { isFromEditable, keySubscription } from "../keys/subscription.ts";
import { subscriptions as liveFeedSubscriptions } from "../liveFeed/subscription.ts";
import { subscriptions as mapSurfaceSubscriptions } from "../mapSurface/subscription.ts";
import { MeetingMessage } from "./message.ts";
import { reframeSnapshot } from "./reframeMap.ts";
import type { MeetingModel } from "./main.ts";

const isReframeVoiceKey = (event: KeyboardEvent): boolean => {
  if (event.key.toLowerCase() === "r") return true;
  const halfWidth = halfWidthKeyOf({
    key: event.key,
    code: event.code,
    shiftKey: false,
    ctrlKey: event.ctrlKey,
    altKey: event.altKey,
    metaKey: event.metaKey,
    isComposing: event.isComposing,
  });
  return halfWidth?.key.toLowerCase() === "r";
};

const reframeVoiceStream = listenerStream<MeetingMessage>((offer) => {
  // 同じミリ秒に離しても、停止が古いイベントとして捨てられないようにする。
  let lastAt = 0;
  const nextAt = () => {
    lastAt = Math.max(Date.now(), lastAt + 1);
    return lastAt;
  };
  const starts = (raw: Event) => {
    const event = raw as KeyboardEvent;
    if (event.repeat || event.metaKey || event.ctrlKey || event.altKey || !isReframeVoiceKey(event) || isFromEditable(event)) return;
    event.preventDefault();
    offer(MeetingMessage.StartedReframeVoice({ at: nextAt() }));
  };
  const ends = (raw: Event) => {
    const event = raw as KeyboardEvent;
    if (!isReframeVoiceKey(event)) return;
    event.preventDefault();
    offer(MeetingMessage.EndedReframeVoice({ at: nextAt() }));
  };
  const blur = () => offer(MeetingMessage.EndedReframeVoice({ at: nextAt() }));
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
  const liveTimeline = Option.exists(model.session, (s) => s.viewMode === "timeline");
  const surfaceModel = Option.flatMap(model.session, (s) => {
    if (Option.isSome(s.reframe.result) && Option.isSome(s.reframe.surface)) {
      return Option.some({ mode: "live" as const, snapshot: reframeSnapshot(s.reframe.result.value), speakerNames: {}, ...s.reframe.surface.value });
    }
    return Option.map(model.feed.snapshot, (snapshot) => ({ mode: "live" as const, snapshot, speakerNames: {}, ...s.mapSurface }));
  });
  return [
    hasSession && keySubscription("live", hasSelection, liveTimeline),
    hasSession && reframeVoiceSubscription,
    ...liveFeedSubscriptions(model.feed, (message) => message),
    ...mapSurfaceSubscriptions(surfaceModel, (message) => message),
  ];
};
