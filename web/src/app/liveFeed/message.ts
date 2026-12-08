import { Schema } from "effect";
import { UiSchema } from "effect/ui";
import { ViewerFrame } from "../../../../server/src/core/index.ts";

export const LiveFrame = ViewerFrame;
export type LiveFrame = typeof LiveFrame.Type;

export const Message = UiSchema.TaggedEnum({
  ConnectedLiveFeed: {},
  ReceivedLiveFrame: { frame: LiveFrame, receivedAt: Schema.Finite },
  ReachedCaptionDeadline: { at: Schema.Finite },
  DisconnectedLiveFeed: {},
});
export type Message = typeof Message.Type;
