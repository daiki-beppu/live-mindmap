import { Schema } from "effect";
import { UiSchema } from "effect/ui";
import { SettingsStatus } from "../../../../server/src/settingsProtocol.ts";

export const SettingsMessage = UiSchema.TaggedEnum({
  LoadRequested: {},
  LoadedSettings: { status: SettingsStatus },
  FailedLoad: { message: Schema.String },
  ChangedModel: { value: Schema.String },
  ChangedJudge: { value: Schema.String },
  SubmittedSettings: {},
  SavedSettings: { status: SettingsStatus },
  FailedSave: { message: Schema.String },
});
export type SettingsMessage = typeof SettingsMessage.Type;
