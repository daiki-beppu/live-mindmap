import { Schema } from "effect";
import { UiSchema } from "effect/ui";
import { Captions } from "../../captions.ts";
import { DiffUpdateState, SelfPaused } from "../../../../server/src/core/index.ts";

export const IntakeStatus = Schema.Literals(["running", "interrupted", "stopped", "none"]);

export const sessionLayoutEvents = {
  ChangedCaptions: { captions: Captions },
  CompletedSlideCaptions: {},
  ReceivedIntakeStatus: { status: IntakeStatus },
  ReceivedScreenNotice: { text: Schema.Option(Schema.String) },
  ReceivedDiscussionNotice: { text: Schema.Option(Schema.String) },
  ReceivedTapNotice: { text: Schema.Option(Schema.String) },
  ReceivedSelfPause: { selfPaused: SelfPaused },
  ReceivedDiffUpdate: { state: Schema.Option(DiffUpdateState) },
  ReceivedSessionMode: { local: Schema.Boolean },
  PressedSpeakerName: { bubbleId: Schema.String, label: Schema.String },
  ChangedSpeakerNameDraft: { draft: Schema.String },
  SubmittedSpeakerName: {},
  CancelledSpeakerName: {},
  CompletedRequestSpeakerName: {},
  CompletedFocusSpeakerNameInput: {},
  ChangedViewingMode: { mode: Schema.Literals(["auto", "manual", "overview", "diff"]) },
  ToggledCaptions: { isOpen: Schema.Boolean },
  DismissedIntakeNotice: { version: Schema.Finite },
} as const;
export const SessionLayoutMessage = UiSchema.TaggedEnum(sessionLayoutEvents);
export type SessionLayoutMessage = typeof SessionLayoutMessage.Type;
