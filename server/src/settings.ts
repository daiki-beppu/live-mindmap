import { dirname, resolve } from "node:path";
import { Effect, FileSystem, Result, Schema } from "effect";
import { withFileLock, writeFileAtomically } from "./fileLock.ts";
import { listJudges } from "./judgeSelection.ts";
import { loadModelConfig, modelConfigLocation } from "./modelConfig.ts";
import { listModels } from "./modelSelection.ts";
import { SettingsSaveBody, SettingsStatus } from "./settingsProtocol.ts";
import { mergeStartPatch, sparseStartConfig, startDefaultsFrom } from "./startConfig.ts";
import { describe, fileReason } from "./truthFile.ts";

export class SettingsRefused extends Schema.TaggedError<SettingsRefused>()("SettingsRefused", { message: Schema.String }) {}
export class SettingsSelectionInvalid extends Schema.TaggedError<SettingsSelectionInvalid>()("SettingsSelectionInvalid", { message: Schema.String }) {}
export class SettingsWriteFailed extends Schema.TaggedError<SettingsWriteFailed>()("SettingsWriteFailed", { message: Schema.String }) {}

type Location = { readonly configPath: string; readonly envModel: string | undefined; readonly envJudge: string | undefined };
type SettingsInput = Location & { readonly config: unknown; readonly exists: boolean };

const envFields = ({ envModel, envJudge }: Location) => ({
  ...(envModel === undefined ? {} : { envModel }),
  ...(envJudge === undefined ? {} : { envJudge }),
});

const choicesOf = (config: unknown, configPath: string) => {
  const models = listModels({ config, configPath, macState: {} });
  if (!models.ok) return models;
  const judges = listJudges({ config, configPath });
  if (!judges.ok) return judges;
  return {
    ok: true as const,
    models: models.models.filter((model) => model.name !== "local").map(({ name, route, local }) => ({ name, route, local })),
    judges: [...judges.judges.map(({ name, timeoutMs }) => ({ name, timeoutMs })), { name: "off" }],
  };
};

const invalidStatus = (input: SettingsInput, error: string): SettingsStatus => {
  const choices = choicesOf({}, input.configPath);
  return {
    path: input.configPath,
    exists: input.exists,
    valid: false,
    error,
    default: "claude",
    judge: "jev",
    start: { audio: true, screen: true },
    ...envFields(input),
    models: choices.ok ? choices.models : [],
    judges: choices.ok ? choices.judges : [{ name: "off" }],
  };
};

export const inspectSettings = (input: SettingsInput): SettingsStatus => {
  const choices = choicesOf(input.config, input.configPath);
  if (!choices.ok) return invalidStatus(input, choices.lines.join("\n"));
  const record = input.config as Record<string, unknown>;
  const configuredDefault = typeof record.default === "string" ? record.default : undefined;
  const defaultName = configuredDefault === undefined ? "claude" : configuredDefault === "local" ? "apple" : configuredDefault;
  const judgeName = typeof record.judge === "string" ? record.judge : "jev";
  if (!choices.models.some((model) => model.name === defaultName)) {
    return invalidStatus(input, `設定ファイルが不正です: ${input.configPath}（「default」の値: モデル ${defaultName} が設定にありません。選べるのは ${choices.models.map((model) => model.name).join("・")} です）`);
  }
  if (!choices.judges.some((judge) => judge.name === judgeName)) {
    return invalidStatus(input, `設定ファイルが不正です: ${input.configPath}（「judge」の値: 判定のモデル ${judgeName} が設定にありません。選べるのは ${choices.judges.map((judge) => judge.name).join("・")} です）`);
  }
  return {
    path: input.configPath,
    exists: input.exists,
    valid: true,
    default: defaultName,
    judge: judgeName,
    start: startDefaultsFrom(input.config),
    ...envFields(input),
    models: choices.models,
    judges: choices.judges,
  };
};

export const readSettings = Effect.fnUntraced(function* () {
  const location = yield* Effect.orDie(modelConfigLocation);
  const fs = yield* FileSystem.FileSystem;
  const existsResult = yield* Effect.result(fs.exists(location.configPath));
  if (Result.isFailure(existsResult)) {
    return invalidStatus({ ...location, config: {}, exists: false }, `設定ファイルの有無を確認できません: ${location.configPath}\n${describe(existsResult.failure)}`);
  }
  const loaded = yield* Effect.result(loadModelConfig());
  if (Result.isFailure(loaded)) {
    return invalidStatus({ ...location, config: {}, exists: existsResult.success }, loaded.failure.message);
  }
  return inspectSettings({ ...location, config: loaded.success.config, exists: existsResult.success });
});

const isSettingsError = (error: { readonly _tag: string }): error is SettingsRefused | SettingsSelectionInvalid | SettingsWriteFailed =>
  error._tag === "SettingsRefused" || error._tag === "SettingsSelectionInvalid" || error._tag === "SettingsWriteFailed";

const validateReadableFile = Effect.fnUntraced(function* (label: string, path: string, configPath: string) {
  const resolved = resolve(dirname(configPath), path);
  const result = yield* Effect.result((yield* FileSystem.FileSystem).readFileString(resolved));
  if (Result.isFailure(result)) {
    return yield* new SettingsSelectionInvalid({ message: `${label}が読めません: ${path}
${fileReason(result.failure)}` });
  }
});

const validateStartFiles = Effect.fnUntraced(function* (start: SettingsSaveBody["start"], configPath: string) {
  if (start?.vocab !== undefined && start.vocab !== "") yield* validateReadableFile("語彙ファイル", start.vocab, configPath);
  if (start?.criteria !== undefined && start.criteria !== "") yield* validateReadableFile("判断軸のファイル", start.criteria, configPath);
});

const invalidSelection = (current: SettingsStatus, body: SettingsSaveBody): SettingsSelectionInvalid | undefined => {
  if ((body.default === undefined) !== (body.judge === undefined)) {
    return new SettingsSelectionInvalid({ message: "default と judge は一緒に送ってください" });
  }
  if (body.default !== undefined && !current.models.some((model) => model.name === body.default)) {
    return new SettingsSelectionInvalid({ message: `差分更新のモデル ${body.default} は設定にありません` });
  }
  if (body.judge !== undefined && !current.judges.some((judge) => judge.name === body.judge)) {
    return new SettingsSelectionInvalid({ message: `判定のモデル ${body.judge} は設定にありません` });
  }
  return undefined;
};

const mergedConfig = (config: unknown, body: SettingsSaveBody): Record<string, unknown> => {
  const next: Record<string, unknown> = { ...(config as Record<string, unknown>) };
  if (body.default !== undefined) {
    if (body.default === "claude") delete next.default;
    else next.default = body.default;
  }
  if (body.judge !== undefined) {
    if (body.judge === "jev") delete next.judge;
    else next.judge = body.judge;
  }
  if (body.start !== undefined) {
    const nextStart = sparseStartConfig(mergeStartPatch(startDefaultsFrom(config), body.start));
    if (Object.keys(nextStart).length > 0) next.start = nextStart;
    else delete next.start;
  }
  return next;
};

const writePathFor = Effect.fnUntraced(function* (configPath: string) {
  const fs = yield* FileSystem.FileSystem;
  const real = yield* Effect.result(fs.realPath(configPath));
  if (Result.isSuccess(real)) return real.success;
  if (real.failure.reason._tag !== "NotFound") return yield* real.failure;
  const brokenLink = yield* fs.readLink(configPath).pipe(Effect.as(true), Effect.orElseSucceed(() => false));
  if (brokenLink) return yield* new SettingsWriteFailed({ message: `設定ファイルの symlink 先が見つかりません: ${configPath}` });
  return configPath;
});

export const saveSettings = Effect.fnUntraced(function* (body: SettingsSaveBody) {
  const location = yield* Effect.orDie(modelConfigLocation);
  yield* withFileLock(location.configPath, Effect.gen(function* () {
    const writePath = yield* writePathFor(location.configPath);
    const loaded = yield* loadModelConfig(writePath).pipe(
      Effect.mapError((error) => new SettingsRefused({ message: error.message })),
    );
    const current = inspectSettings({ ...location, config: loaded.config, exists: true });
    if (!current.valid) return yield* new SettingsRefused({ message: current.error ?? "設定ファイルが不正です" });
    const invalid = invalidSelection(current, body);
    if (invalid !== undefined) return yield* invalid;
    yield* validateStartFiles(body.start, writePath);
    yield* writeFileAtomically(writePath, `${JSON.stringify(mergedConfig(loaded.config, body), null, 2)}\n`);
  })).pipe(
    Effect.mapError((error) => isSettingsError(error) ? error : new SettingsWriteFailed({
      message: `設定ファイルを保存できませんでした: ${location.configPath}\n${describe(error)}`,
    })),
  );
  return yield* readSettings();
});
