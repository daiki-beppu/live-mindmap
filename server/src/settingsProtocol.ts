import { Schema } from "effect";
import { JudgeDefinitionTailFields } from "./judgeSelection.ts";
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

export const EditableModelRoute = Schema.Literals(["claude", "openai-compatible", "chatgpt", "antigravity", "devin"]);
export const AntigravityEffort = Schema.Literals(["low", "medium", "high", "xhigh", "max"]);
const ModelDefinitionFields = {
  model: Schema.optionalKey(Schema.NonEmptyString),
  url: Schema.optionalKey(Schema.NonEmptyString),
  apiKeyEnv: Schema.optionalKey(Schema.NonEmptyString),
  effort: Schema.optionalKey(AntigravityEffort),
  images: Schema.optionalKey(Schema.Boolean),
  maxTokens: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThan(0))),
};
export const SettingsModelDefinition = Schema.Struct({
  name: Schema.NonEmptyString,
  route: ModelRoute,
  builtIn: Schema.Boolean,
  editable: Schema.Boolean,
  local: Schema.Boolean,
  label: Schema.optionalKey(Schema.NonEmptyString),
  ...ModelDefinitionFields,
  efforts: Schema.optionalKey(Schema.Array(AntigravityEffort)),
});
export const SettingsModelDefinitionPatch = Schema.Struct({
  name: Schema.NonEmptyString,
  route: EditableModelRoute,
  ...ModelDefinitionFields,
});
export const SettingsModelsPatch = Schema.Struct({
  upsert: Schema.optionalKey(Schema.Array(SettingsModelDefinitionPatch)),
  remove: Schema.optionalKey(Schema.Array(Schema.NonEmptyString)),
});

export const SettingsJudgeDefinition = Schema.Struct({
  name: Schema.NonEmptyString,
  route: Schema.optionalKey(Schema.Literal("system-one")),
  builtIn: Schema.Boolean,
  editable: Schema.Boolean,
  apiKeyEnv: Schema.optionalKey(Schema.NonEmptyString),
  model: Schema.optionalKey(Schema.NonEmptyString),
  url: Schema.optionalKey(Schema.NonEmptyString),
  timeoutMs: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThan(0))),
});
export const SettingsJudgeDefinitionPatch = Schema.Struct({
  name: Schema.NonEmptyString,
  apiKeyEnv: Schema.NonEmptyString,
  ...JudgeDefinitionTailFields,
});
export const SettingsJudgesPatch = Schema.Struct({
  upsert: Schema.optionalKey(Schema.Array(SettingsJudgeDefinitionPatch)),
  remove: Schema.optionalKey(Schema.Array(Schema.NonEmptyString)),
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
  modelDefinitions: Schema.Array(SettingsModelDefinition),
  judgeDefinitions: Schema.Array(SettingsJudgeDefinition),
  modelTransferTokenPath: Schema.optionalKey(Schema.String),
});
export const SettingsSaveBody = Schema.Struct({
  default: Schema.optionalKey(Schema.NonEmptyString),
  judge: Schema.optionalKey(Schema.NonEmptyString),
  start: Schema.optionalKey(SettingsStartPatch),
  summary: Schema.optionalKey(SettingsSummaryPatch),
  models: Schema.optionalKey(SettingsModelsPatch),
  judges: Schema.optionalKey(SettingsJudgesPatch),
});

export type SettingsStatus = typeof SettingsStatus.Type;
export type SettingsSaveBody = typeof SettingsSaveBody.Type;
