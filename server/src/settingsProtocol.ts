import { Schema } from "effect";
import { ModelRoute } from "./managedDepsProtocol.ts";
import { SummaryStyleValue } from "./core/summary.ts";

export const SettingsModelChoice = Schema.Struct({
  name: Schema.NonEmptyString,
  route: ModelRoute,
  local: Schema.Boolean,
});
export const SettingsJudgeChoice = Schema.Struct({
  name: Schema.NonEmptyString,
  timeoutMs: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThan(0))),
});
export const SettingsStart = Schema.Struct({
  app: Schema.optionalKey(Schema.NonEmptyString),
  vocab: Schema.optionalKey(Schema.NonEmptyString),
  criteria: Schema.optionalKey(Schema.NonEmptyString),
  audio: Schema.Boolean,
  screen: Schema.Boolean,
});
export const SettingsStartPatch = Schema.Struct({
  app: Schema.optionalKey(Schema.String),
  vocab: Schema.optionalKey(Schema.String),
  criteria: Schema.optionalKey(Schema.String),
  audio: Schema.optionalKey(Schema.Boolean),
  screen: Schema.optionalKey(Schema.Boolean),
});
const SummaryDirection = Schema.NonEmptyString.check(Schema.isMaxLength(500));
const SummaryCriteria = Schema.Array(Schema.NonEmptyString.check(Schema.isMaxLength(180))).check(Schema.isMaxLength(12));
export const SettingsSummary = Schema.Struct({
  style: SummaryStyleValue,
  note: Schema.optionalKey(Schema.NonEmptyString.check(Schema.isMaxLength(500))),
  direction: Schema.optionalKey(SummaryDirection),
  criteria: Schema.optionalKey(SummaryCriteria),
});
export const SettingsSummaryPatch = Schema.Struct({
  style: Schema.optionalKey(SummaryStyleValue),
  note: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(500))),
  direction: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(500))),
  criteria: Schema.optionalKey(Schema.Array(Schema.String.check(Schema.isMaxLength(180))).check(Schema.isMaxLength(12))),
});
export const SettingsStatus = Schema.Struct({
  path: Schema.String,
  exists: Schema.Boolean,
  valid: Schema.Boolean,
  error: Schema.optionalKey(Schema.String),
  default: Schema.NonEmptyString,
  judge: Schema.NonEmptyString,
  start: SettingsStart,
  summary: SettingsSummary,
  envModel: Schema.optionalKey(Schema.String),
  envJudge: Schema.optionalKey(Schema.String),
  models: Schema.Array(SettingsModelChoice),
  judges: Schema.Array(SettingsJudgeChoice),
});
export const SettingsSaveBody = Schema.Struct({
  default: Schema.optionalKey(Schema.NonEmptyString),
  judge: Schema.optionalKey(Schema.NonEmptyString),
  start: Schema.optionalKey(SettingsStartPatch),
  summary: Schema.optionalKey(SettingsSummaryPatch),
});

export type SettingsStatus = typeof SettingsStatus.Type;
export type SettingsSaveBody = typeof SettingsSaveBody.Type;
