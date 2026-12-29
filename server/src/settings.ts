import { Effect, FileSystem, Predicate, Result, Schema } from "effect";
import { withFileLock, writeFileAtomically } from "./fileLock.ts";
import { judgeCandidate, listJudges, type JudgeModel } from "./judgeSelection.ts";
import { loadModelConfig, modelConfigLocation } from "./modelConfig.ts";
import { antigravityBaseModel, antigravityEfforts, antigravityEffortValues, listModels, presetModelNames, type AntigravityEffortValue, type DynamicCatalogModel } from "./modelSelection.ts";
import { SettingsSaveBody, SettingsStatus } from "./settingsProtocol.ts";
import { mergeStartPatch, sparseStartConfig, startDefaultsFrom } from "./startConfig.ts";
import { mergeSummaryPatch, sparseSummaryConfig, summaryDefaultsFrom } from "./summaryConfig.ts";
import { describe } from "./truthFile.ts";

export class SettingsRefused extends Schema.TaggedError<SettingsRefused>()("SettingsRefused", { message: Schema.String }) {}
export class SettingsSelectionInvalid extends Schema.TaggedError<SettingsSelectionInvalid>()("SettingsSelectionInvalid", { message: Schema.String }) {}
export class SettingsWriteFailed extends Schema.TaggedError<SettingsWriteFailed>()("SettingsWriteFailed", { message: Schema.String }) {}

type Location = { readonly configPath: string; readonly envModel: string | undefined; readonly envJudge: string | undefined };
type SettingsInput = Location & { readonly config: unknown; readonly exists: boolean; readonly dynamicModels?: readonly DynamicCatalogModel[] };
type RawObject = Readonly<Record<string, unknown>>;
type ModelCatalogEntry = Extract<ReturnType<typeof listModels>, { readonly ok: true }>["models"][number];

const envFields = ({ envModel, envJudge }: Location) => ({
  ...(envModel === undefined ? {} : { envModel }),
  ...(envJudge === undefined ? {} : { envJudge }),
});

const choicesOf = (config: unknown, configPath: string, dynamicModels: readonly DynamicCatalogModel[] = []) => {
  const models = listModels({ config, configPath, macState: {}, dynamicModels });
  if (!models.ok) return models;
  const judges = listJudges({ config, configPath });
  if (!judges.ok) return judges;
  return {
    ok: true as const,
    catalogModels: models.models,
    catalogJudges: judges.judges,
    models: models.models.filter((model) => model.name !== "local").map(({ name, route, local }) => ({ name, route, local })),
    judges: [...judges.judges.map(({ name, timeoutMs }) => ({ name, timeoutMs })), { name: "off" }],
  };
};

const asObject = (value: unknown): RawObject => Predicate.isObject(value) ? value as RawObject : {};
const sectionOf = (config: unknown, key: "models" | "judges"): RawObject => asObject(asObject(config)[key]);
const stringField = (source: RawObject, key: string) => typeof source[key] === "string" ? { [key]: source[key] } : {};
const booleanField = (source: RawObject, key: string) => typeof source[key] === "boolean" ? { [key]: source[key] } : {};
const numberField = (source: RawObject, key: string) => typeof source[key] === "number" ? { [key]: source[key] } : {};

const protectedModelNames = new Set(["apple", "local", ...presetModelNames]);
const builtInModelNames = new Set(["apple", ...presetModelNames]);
const editableBuiltInOverrideNames = new Set([...presetModelNames].filter((name) => name !== "claude"));
const protectedJudgeNames = new Set(["jev", "clef-flash", "clef", "off"]);

const modelDefinitionsOf = (config: unknown, models: readonly ModelCatalogEntry[]): SettingsStatus["modelDefinitions"] => {
  const configured = sectionOf(config, "models");
  return models.map((model) => {
    const overridden = Object.hasOwn(configured, model.name);
    const source = { ...model, ...asObject(configured[model.name]) } as RawObject;
    return {
      name: model.name,
      route: model.route,
      builtIn: ("dynamic" in model && model.dynamic === true && !overridden) || (builtInModelNames.has(model.name) && (model.name === "apple" || !overridden)),
      editable: overridden && (!protectedModelNames.has(model.name) || editableBuiltInOverrideNames.has(model.name)),
      local: model.local,
      ...stringField(source, "label"),
      ...stringField(source, "model"),
      ...stringField(source, "url"),
      ...stringField(source, "apiKeyEnv"),
      ...stringField(source, "effort"),
      ...(model.route === "antigravity" && typeof source.model === "string" && (model.efforts ?? antigravityEfforts(source.model)) !== undefined ? { efforts: model.efforts ?? antigravityEfforts(source.model) } : {}),
      ...booleanField(source, "images"),
      ...numberField(source, "maxTokens"),
    };
  });
};

const judgeDefinitionsOf = (config: unknown, judges: readonly JudgeModel[]): SettingsStatus["judgeDefinitions"] => {
  const configured = sectionOf(config, "judges");
  const rows = judges.map((judge) => {
    const raw = asObject(configured[judge.name]);
    const timeoutOnly = Object.hasOwn(configured, judge.name) && raw.route === undefined;
    const protectedName = protectedJudgeNames.has(judge.name);
    return {
      name: judge.name,
      route: "system-one" as const,
      builtIn: protectedName && (!Object.hasOwn(configured, judge.name) || timeoutOnly),
      editable: Object.hasOwn(configured, judge.name) && !protectedName && !timeoutOnly,
      ...stringField(judge as unknown as RawObject, "apiKeyEnv"),
      ...stringField(judge as unknown as RawObject, "model"),
      ...stringField(judge as unknown as RawObject, "url"),
      timeoutMs: judge.timeoutMs,
    };
  });
  return [...rows, { name: "off", builtIn: true, editable: false }];
};

const invalidStatus = (input: SettingsInput, error: string): SettingsStatus => {
  const choices = choicesOf({}, input.configPath, input.dynamicModels);
  const catalogModels = choices.ok ? choices.catalogModels : [];
  const catalogJudges = choices.ok ? choices.catalogJudges : [];
  return {
    path: input.configPath,
    exists: input.exists,
    valid: false,
    error,
    default: "claude",
    judge: "jev",
    start: { audio: true, screen: true },
    summary: { style: "detail" },
    ...envFields(input),
    models: choices.ok ? choices.models : [],
    judges: choices.ok ? choices.judges : [{ name: "off" }],
    modelDefinitions: modelDefinitionsOf({}, catalogModels),
    judgeDefinitions: judgeDefinitionsOf({}, catalogJudges),
  };
};

export const inspectSettings = (input: SettingsInput): SettingsStatus => {
  const choices = choicesOf(input.config, input.configPath, input.dynamicModels);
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
    summary: summaryDefaultsFrom(input.config),
    ...envFields(input),
    models: choices.models,
    judges: choices.judges,
    modelDefinitions: modelDefinitionsOf(input.config, choices.catalogModels),
    judgeDefinitions: judgeDefinitionsOf(input.config, choices.catalogJudges),
  };
};

export const readSettings = Effect.fnUntraced(function* (dynamicModels: readonly DynamicCatalogModel[] = []) {
  const location = yield* Effect.orDie(modelConfigLocation);
  const fs = yield* FileSystem.FileSystem;
  const existsResult = yield* Effect.result(fs.exists(location.configPath));
  if (Result.isFailure(existsResult)) {
    return invalidStatus({ ...location, config: {}, exists: false, dynamicModels }, `設定ファイルの有無を確認できません: ${location.configPath}\n${describe(existsResult.failure)}`);
  }
  const loaded = yield* Effect.result(loadModelConfig());
  if (Result.isFailure(loaded)) {
    return invalidStatus({ ...location, config: {}, exists: existsResult.success, dynamicModels }, loaded.failure.message);
  }
  return inspectSettings({ ...location, config: loaded.success.config, exists: existsResult.success, dynamicModels });
});

const isSettingsError = (error: { readonly _tag: string }): error is SettingsRefused | SettingsSelectionInvalid | SettingsWriteFailed =>
  error._tag === "SettingsRefused" || error._tag === "SettingsSelectionInvalid" || error._tag === "SettingsWriteFailed";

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

const putDefaulted = (target: Record<string, unknown>, key: string, value: string | undefined, builtin: string) => {
  if (value === undefined) return;
  if (value === builtin) delete target[key];
  else target[key] = value;
};

const putSparse = (target: Record<string, unknown>, key: string, sparse: Record<string, unknown>) => {
  if (Object.keys(sparse).length > 0) target[key] = sparse;
  else delete target[key];
};

const duplicateName = (names: readonly string[]) => names.find((name, index) => names.indexOf(name) !== index);

type NamedPatch<D extends { readonly name: string }> = {
  readonly upsert?: readonly D[];
  readonly remove?: readonly string[];
};

const invalidPatchNames = <D extends { readonly name: string }>(patch: NamedPatch<D>, protectedNames: ReadonlySet<string>, label: string, editableProtectedNames: ReadonlySet<string> = new Set()): string | undefined => {
  const names = [...(patch.upsert ?? []).map((definition) => definition.name), ...(patch.remove ?? [])];
  if (names.some((name) => name !== name.trim())) return `${label}名の前後に空白は入れられません`;
  const repeated = duplicateName(names);
  if (repeated !== undefined) return `${label} ${repeated} を同じ保存で重ねて変更できません`;
  if (names.some((name) => protectedNames.has(name) && !editableProtectedNames.has(name))) {
    const name = names.find((entry) => protectedNames.has(entry) && !editableProtectedNames.has(entry));
    return `組み込みの${label} ${name} は画面から変更・削除できません`;
  }
  return names.some((name) => name.trim() === "") ? `${label}の名前が空白だけです` : undefined;
};

const validEnvName = (name: string) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(name);
const missingText = (value: string | undefined) => value === undefined || value.trim() === "";
const blankText = (value: string | undefined) => value !== undefined && value.trim() === "";

const persistedAntigravityEfforts = (config: unknown, definition: NonNullable<NonNullable<SettingsSaveBody["models"]>["upsert"]>[number]): readonly AntigravityEffortValue[] | undefined => {
  if (definition.model === undefined) return undefined;
  const existing = asObject(sectionOf(config, "models")[definition.name]);
  if (existing.route !== definition.route || existing.model !== definition.model || !Array.isArray(existing.efforts)) return undefined;
  const efforts = existing.efforts.filter((effort): effort is AntigravityEffortValue => typeof effort === "string" && (antigravityEffortValues as readonly string[]).includes(effort));
  return efforts.length === existing.efforts.length ? efforts : undefined;
};

const invalidAntigravityEffort = (definition: NonNullable<NonNullable<SettingsSaveBody["models"]>["upsert"]>[number], config: unknown, dynamicModels: readonly DynamicCatalogModel[]): string | undefined => {
  if (definition.route !== "antigravity" || definition.effort === undefined || definition.model === undefined) return undefined;
  const modelId = definition.model;
  const dynamic = dynamicModels.find((model) => model.route === "antigravity" && antigravityBaseModel(model.model) === antigravityBaseModel(modelId));
  const efforts = dynamic?.efforts ?? persistedAntigravityEfforts(config, definition) ?? antigravityEfforts(modelId);
  return efforts !== undefined && !efforts.includes(definition.effort)
    ? `モデル ${definition.name} の effort は ${efforts.join("・")} から選んでください`
    : undefined;
};

const invalidModelDefinition = (definition: NonNullable<NonNullable<SettingsSaveBody["models"]>["upsert"]>[number], config: unknown, dynamicModels: readonly DynamicCatalogModel[]): string | undefined => {
  if (missingText(definition.model)) return `モデル ${definition.name} の model を入力してください`;
  if (definition.route === "openai-compatible" && missingText(definition.url)) return `モデル ${definition.name} の url を入力してください`;
  if (definition.apiKeyEnv !== undefined && !validEnvName(definition.apiKeyEnv)) return `モデル ${definition.name} の apiKeyEnv には環境変数名を入力してください（例: MY_API_KEY）`;
  if (definition.route !== "openai-compatible" && (definition.url !== undefined || definition.apiKeyEnv !== undefined)) return `モデル ${definition.name} では url・apiKeyEnv は openai-compatible だけに指定できます`;
  if (definition.route !== "antigravity" && definition.effort !== undefined) return `モデル ${definition.name} では effort は antigravity だけに指定できます`;
  const effortError = invalidAntigravityEffort(definition, config, dynamicModels);
  if (effortError !== undefined) return effortError;
  if ((definition.route === "antigravity" || definition.route === "devin") && (definition.images !== undefined || definition.maxTokens !== undefined)) {
    return `モデル ${definition.name} では images・maxTokens を指定できません`;
  }
  return undefined;
};

const invalidModelsPatch = (patch: NonNullable<SettingsSaveBody["models"]>, config: unknown, dynamicModels: readonly DynamicCatalogModel[]): string | undefined => {
  const configured = sectionOf(config, "models");
  const editableProtectedNames = new Set([...editableBuiltInOverrideNames].filter((name) => Object.hasOwn(configured, name)));
  const nameError = invalidPatchNames(patch, protectedModelNames, "モデル", editableProtectedNames);
  if (nameError !== undefined) return nameError;
  for (const definition of patch.upsert ?? []) {
    const error = invalidModelDefinition(definition, config, dynamicModels);
    if (error !== undefined) return error;
  }
  return undefined;
};

const invalidJudgesPatch = (patch: NonNullable<SettingsSaveBody["judges"]>): string | undefined => {
  const nameError = invalidPatchNames(patch, protectedJudgeNames, "判定のモデル");
  if (nameError !== undefined) return nameError;
  for (const definition of patch.upsert ?? []) {
    if (!validEnvName(definition.apiKeyEnv)) return `判定のモデル ${definition.name} の apiKeyEnv には環境変数名を入力してください（例: MY_API_KEY）`;
    if (blankText(definition.model)) return `判定のモデル ${definition.name} の model が空白だけです`;
    if (blankText(definition.url)) return `判定のモデル ${definition.name} の url が空白だけです`;
  }
  return undefined;
};

const invalidDefinitionsPatch = (body: SettingsSaveBody, config: unknown, dynamicModels: readonly DynamicCatalogModel[]): SettingsSelectionInvalid | undefined => {
  const modelError = body.models === undefined ? undefined : invalidModelsPatch(body.models, config, dynamicModels);
  if (modelError !== undefined) return new SettingsSelectionInvalid({ message: modelError });
  const judgeError = body.judges === undefined ? undefined : invalidJudgesPatch(body.judges);
  if (judgeError !== undefined) return new SettingsSelectionInvalid({ message: judgeError });
  return undefined;
};

const optional = <A>(value: A | undefined, key: string) => value === undefined ? {} : { [key]: value };

type ModelPatchDefinition = NonNullable<NonNullable<SettingsSaveBody["models"]>["upsert"]>[number];

const hiddenModelFields = (existing: Record<string, unknown>, definition: ModelPatchDefinition): Record<string, unknown> => {
  if (existing.route !== definition.route) return {};
  const sameModel = typeof existing.model === "string" && existing.model === definition.model;
  return {
    ...(definition.images === undefined && definition.route !== "claude" && typeof existing.images === "boolean" ? { images: existing.images } : {}),
    ...(definition.maxTokens === undefined && definition.route !== "openai-compatible" && typeof existing.maxTokens === "number" ? { maxTokens: existing.maxTokens } : {}),
    ...(Predicate.isObject(existing.extraBody) ? { extraBody: existing.extraBody } : {}),
    ...(definition.route === "devin" && typeof existing.stateless === "boolean" ? { stateless: existing.stateless } : {}),
    ...(sameModel && typeof existing.label === "string" ? { label: existing.label } : {}),
    ...(sameModel && Array.isArray(existing.efforts) ? { efforts: existing.efforts } : {}),
  };
};

const applyModelsPatch = (target: Record<string, unknown>, patch: SettingsSaveBody["models"]) => {
  if (patch === undefined) return;
  const definitions: Record<string, unknown> = { ...sectionOf(target, "models") };
  for (const name of patch.remove ?? []) delete definitions[name];
  for (const definition of patch.upsert ?? []) {
    const existing = asObject(definitions[definition.name]);
    definitions[definition.name] = {
      route: definition.route,
      ...optional(definition.model, "model"),
      ...optional(definition.url, "url"),
      ...optional(definition.apiKeyEnv, "apiKeyEnv"),
      ...optional(definition.effort, "effort"),
      ...optional(definition.images, "images"),
      ...optional(definition.maxTokens, "maxTokens"),
      // 画面で編集できない項目は、同じ経路の変更では消さない。直接 API に値が来たときはその値を優先する。
      ...hiddenModelFields(existing, definition),
    };
  }
  if (Object.keys(definitions).length > 0) target.models = definitions;
  else delete target.models;
};

const applyJudgesPatch = (target: Record<string, unknown>, patch: SettingsSaveBody["judges"]) => {
  if (patch === undefined) return;
  const definitions: Record<string, unknown> = { ...sectionOf(target, "judges") };
  for (const name of patch.remove ?? []) delete definitions[name];
  for (const definition of patch.upsert ?? []) {
    definitions[definition.name] = {
      route: "system-one",
      apiKeyEnv: definition.apiKeyEnv,
      ...optional(definition.model, "model"),
      ...optional(definition.url, "url"),
      ...optional(definition.timeoutMs, "timeoutMs"),
    };
  }
  if (Object.keys(definitions).length > 0) target.judges = definitions;
  else delete target.judges;
};

const persistedDynamicDefinition = (model: DynamicCatalogModel): Record<string, unknown> => {
  const definition: Record<string, unknown> = { ...model };
  delete definition.name;
  delete definition.dynamic;
  return definition;
};

const materializeDynamicDefault = (target: Record<string, unknown>, dynamicModels: readonly DynamicCatalogModel[], removedNames: readonly string[]) => {
  if (typeof target.default !== "string" || builtInModelNames.has(target.default) || removedNames.includes(target.default)) return;
  const dynamic = dynamicModels.find((model) => model.name === target.default);
  if (dynamic === undefined) return;
  const definitions: Record<string, unknown> = { ...sectionOf(target, "models") };
  if (Object.hasOwn(definitions, dynamic.name)) return;
  definitions[dynamic.name] = persistedDynamicDefinition(dynamic);
  target.models = definitions;
};

const mergedConfig = (config: unknown, body: SettingsSaveBody, dynamicModels: readonly DynamicCatalogModel[] = []): Record<string, unknown> => {
  const next: Record<string, unknown> = { ...(config as Record<string, unknown>) };
  putDefaulted(next, "default", body.default, "claude");
  putDefaulted(next, "judge", body.judge, "jev");
  if (body.start !== undefined) putSparse(next, "start", sparseStartConfig(mergeStartPatch(startDefaultsFrom(config), body.start)));
  if (body.summary !== undefined) putSparse(next, "summary", sparseSummaryConfig(mergeSummaryPatch(summaryDefaultsFrom(config), body.summary)));
  applyModelsPatch(next, body.models);
  applyJudgesPatch(next, body.judges);
  materializeDynamicDefault(next, dynamicModels, body.models?.remove ?? []);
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

export const saveSettings = Effect.fnUntraced(function* (body: SettingsSaveBody, dynamicModels: readonly DynamicCatalogModel[] = []) {
  const location = yield* Effect.orDie(modelConfigLocation);
  yield* withFileLock(location.configPath, Effect.gen(function* () {
    const writePath = yield* writePathFor(location.configPath);
    const loaded = yield* loadModelConfig(writePath).pipe(
      Effect.mapError((error) => new SettingsRefused({ message: error.message })),
    );
    const current = inspectSettings({ ...location, config: loaded.config, exists: true, dynamicModels });
    if (!current.valid) return yield* new SettingsRefused({ message: current.error ?? "設定ファイルが不正です" });
    const invalid = invalidSelection(current, body) ?? invalidDefinitionsPatch(body, loaded.config, dynamicModels);
    if (invalid !== undefined) return yield* invalid;
    const next = mergedConfig(loaded.config, body, dynamicModels);
    const merged = inspectSettings({ ...location, config: next, exists: true, dynamicModels });
    if (!merged.valid) return yield* new SettingsSelectionInvalid({ message: merged.error ?? "保存後の設定が不正です" });
    const offlineMerged = inspectSettings({ ...location, config: next, exists: true });
    if (!offlineMerged.valid) return yield* new SettingsSelectionInvalid({ message: `既定の差分更新モデル ${merged.default} は実行時カタログだけにあります。定義を残すか、別の既定を選んでください` });
    if (body.default === "apple") {
      // 設定ファイル単体で開始できるか、組み込み値の省略後に確認する。
      const choice = judgeCandidate({ config: next, configPath: location.configPath, flags: {}, envJudge: undefined, local: true });
      if (!choice.ok) return yield* new SettingsSelectionInvalid({ message: "apple では判定のモデルに off または jev（既定）を選んでください。判定は行いません。" });
    }
    yield* writeFileAtomically(writePath, `${JSON.stringify(next, null, 2)}\n`);
  })).pipe(
    Effect.mapError((error) => isSettingsError(error) ? error : new SettingsWriteFailed({
      message: `設定ファイルを保存できませんでした: ${location.configPath}\n${describe(error)}`,
    })),
  );
  return yield* readSettings(dynamicModels);
});
