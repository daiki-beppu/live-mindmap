import { mapSurfaceEvents } from "../mapSurface/message.ts";
import { sessionLayoutEvents, type SessionLayoutMessage as SessionLayoutEvent } from "../sessionLayout/message.ts";
import { liveFeedEvents } from "../liveFeed/message.ts";
import { Schema } from "effect";
import { UiSchema } from "effect/ui";
import { ReframeResult } from "../../../../server/src/core/index.ts";
import { pressedKeyFields } from "../keys/message.ts";

export const LiveViewMode = Schema.Literals(["map", "timeline"]);
export type LiveViewMode = typeof LiveViewMode.Type;

const controls = {
  ClosedKeyList: {},
  SelectedViewMode: { viewMode: LiveViewMode },
  PressedKey: pressedKeyFields,
  CompletedRequestSelfPause: {},
  StartedReframeVoice: { at: Schema.Finite },
  EndedReframeVoice: { at: Schema.Finite },
  CompletedRequestReframeVoice: {},
  ClickedRejectBlindspot: { id: Schema.String },
  CompletedRequestRejectBlindspot: {},
  ChangedReframeDraft: { draft: Schema.String },
  SubmittedReframe: {},
  ClosedReframe: {},
  ReceivedReframeResult: { requestId: Schema.Finite, result: ReframeResult },
  FailedReframe: { requestId: Schema.Finite, message: Schema.String },
} as const;

export const Controls = UiSchema.TaggedEnum(controls);
export const MeetingMessage = UiSchema.TaggedEnum({
  ...mapSurfaceEvents,
  ...sessionLayoutEvents,
  ...liveFeedEvents,
  ...controls,
});
export type MeetingMessage = typeof MeetingMessage.Type;

export const isControl = (event: MeetingMessage): event is typeof Controls.Type => Object.hasOwn(controls, event._tag);
export const isSessionLayoutEvent = (event: MeetingMessage): event is SessionLayoutEvent => Object.hasOwn(sessionLayoutEvents, event._tag);
