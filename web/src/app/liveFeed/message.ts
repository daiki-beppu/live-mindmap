import { Schema } from "effect";
import { UiSchema } from "effect/ui";
import { ViewerFrame } from "../../../../server/src/core/index.ts";

export const LiveFrame = ViewerFrame;
export type LiveFrame = typeof LiveFrame.Type;

export const liveFeedEvents = {
  ConnectedLiveFeed: {},
  ReceivedLiveFrame: { frame: LiveFrame, receivedAt: Schema.Finite },
  ReachedCaptionDeadline: { at: Schema.Finite },
  DisconnectedLiveFeed: {},
} as const;
export const LiveFeedMessage = UiSchema.TaggedEnum(liveFeedEvents);
export type LiveFeedMessage = typeof LiveFeedMessage.Type;
