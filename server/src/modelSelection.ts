import { Predicate, Result, Schema, SchemaIssue } from "effect";
import type { ModelRoute } from "./managedDepsProtocol.ts";
import { StartConfig } from "./startConfig.ts";
import { SummaryConfig } from "./summaryConfig.ts";

const displayOptions = {
  label: Schema.optionalKey(Schema.NonEmptyString),
};
const options = {
  images: Schema.optionalKey(Schema.Boolean),
  maxTokens: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThan(0))),
  extraBody: Schema.optionalKey(Schema.Record(Schema.String, Schema.Unknown)),
};
const ClaudeDefinition = Schema.Struct({ route: Schema.Literal("claude"), model: Schema.NonEmptyString, ...displayOptions, ...options });
const CompatibleDefinition = Schema.Struct({
  route: Schema.Literal("openai-compatible"), model: Schema.NonEmptyString, url: Schema.NonEmptyString,
  apiKeyEnv: Schema.optionalKey(Schema.NonEmptyString), ...displayOptions, ...options,
});
const ChatGPTDefinition = Schema.Struct({ route: Schema.Literal("chatgpt"), model: Schema.NonEmptyString, ...displayOptions, ...options });
export const antigravityEffortValues = ["low", "medium", "high", "xhigh", "max"] as const;
const AntigravityEffort = Schema.Literals([...antigravityEffortValues]);
const AntigravityDefinition = Schema.Struct({
  route: Schema.Literal("antigravity"),
  model: Schema.NonEmptyString,
  effort: Schema.optionalKey(AntigravityEffort),
  efforts: Schema.optionalKey(Schema.Array(AntigravityEffort)),
  ...displayOptions,
});
const DevinDefinition = Schema.Struct({
  route: Schema.Literal("devin"),
  model: Schema.NonEmptyString,
  stateless: Schema.optionalKey(Schema.Boolean),
  ...displayOptions,
});
const CatalogMetadataDefinition = {
  label: Schema.optionalKey(Schema.NonEmptyString),
  dynamic: Schema.optionalKey(Schema.Boolean),
  efforts: Schema.optionalKey(Schema.Array(AntigravityEffort)),
};
const ModelDefinition = Schema.Union([ClaudeDefinition, CompatibleDefinition, ChatGPTDefinition, AntigravityDefinition, DevinDefinition]);
const ModelConfig = Schema.Struct({
  default: Schema.optionalKey(Schema.NonEmptyString),
  models: Schema.optionalKey(Schema.Record(Schema.NonEmptyString, ModelDefinition)),
  judge: Schema.optionalKey(Schema.Unknown),
  judges: Schema.optionalKey(Schema.Unknown),
  start: Schema.optionalKey(StartConfig),
  summary: Schema.optionalKey(SummaryConfig),
});

export type AntigravityEffortValue = typeof antigravityEffortValues[number];
export type ModelCatalogMetadata = {
  readonly label?: string;
  readonly dynamic?: boolean;
  readonly efforts?: readonly AntigravityEffortValue[];
};
export type ExecutableModel = ((typeof ClaudeDefinition.Type | typeof CompatibleDefinition.Type | typeof ChatGPTDefinition.Type | typeof AntigravityDefinition.Type | typeof DevinDefinition.Type) & { readonly name: string; readonly local: false } & ModelCatalogMetadata)
  | { readonly name: "apple"; readonly route: "apple"; readonly local: true };

type AssertRoutesAligned =
  ExecutableModel["route"] extends typeof ModelRoute.Type
    ? typeof ModelRoute.Type extends ExecutableModel["route"]
      ? true
      : never
    : never;
const routesAligned: AssertRoutesAligned = true;
void routesAligned;

export const supportsImages = (model: ExecutableModel | undefined): boolean => {
  if (model === undefined) return true;
  switch (model.route) {
    case "apple":
    case "antigravity":
    case "chatgpt":
    case "devin":
      return false;
    case "claude":
    case "openai-compatible":
      return model.images !== false;
  }
};
export const defaultClaude: Extract<ExecutableModel, { route: "claude" }> = { name: "claude", route: "claude", model: "claude-sonnet-5-5", local: false, label: "Claude Sonnet 5.5" };
const claudeSonnet56: Extract<ExecutableModel, { route: "claude" }> = { name: "claude-sonnet-5-6", route: "claude", model: "claude-sonnet-5-6", local: false, label: "Claude Sonnet 5.6" };
const claudeOpus56: Extract<ExecutableModel, { route: "claude" }> = { name: "claude-opus-5-6", route: "claude", model: "claude-opus-5-6", local: false, label: "Claude Opus 5.6" };
const claudeHaiku55: Extract<ExecutableModel, { route: "claude" }> = { name: "claude-haiku-5-5", route: "claude", model: "claude-haiku-5-5", local: false, label: "Claude Haiku 5.5" };
const claudeFable52: Extract<ExecutableModel, { route: "claude" }> = { name: "claude-fable-5-2", route: "claude", model: "claude-fable-5-2", local: false, label: "Claude Fable 5.2" };
export const defaultChatgpt: Extract<ExecutableModel, { route: "chatgpt" }> = { name: "chatgpt", route: "chatgpt", model: "gpt-6-luna", local: false, label: "GPT-6 Luna" };
const chatgptAstra: Extract<ExecutableModel, { route: "chatgpt" }> = { name: "chatgpt-astra", route: "chatgpt", model: "gpt-6.3-astra", local: false, label: "GPT-6.3 Astra" };
const chatgptAstra62: Extract<ExecutableModel, { route: "chatgpt" }> = { name: "chatgpt-astra-6-2", route: "chatgpt", model: "gpt-6.2-astra", local: false, label: "GPT-6.2 Astra" };
const chatgptSol: Extract<ExecutableModel, { route: "chatgpt" }> = { name: "chatgpt-sol", route: "chatgpt", model: "gpt-6.2-sol", local: false, label: "GPT-6.2 Sol" };
const chatgptTerra: Extract<ExecutableModel, { route: "chatgpt" }> = { name: "chatgpt-terra", route: "chatgpt", model: "gpt-6.1-terra", local: false, label: "GPT-6.1 Terra" };
export const defaultAntigravity: Extract<ExecutableModel, { route: "antigravity" }> = { name: "antigravity", route: "antigravity", model: "gemini-4-neon-medium", local: false, label: "Gemini 4 Neon" };
const antigravityCarbon: Extract<ExecutableModel, { route: "antigravity" }> = { name: "antigravity-carbon", route: "antigravity", model: "gemini-4-carbon-medium", local: false, label: "Gemini 4 Carbon" };
const antigravityHelium: Extract<ExecutableModel, { route: "antigravity" }> = { name: "antigravity-helium", route: "antigravity", model: "gemini-helium-high", local: false, label: "Gemini Helium" };
const antigravityHydrogen: Extract<ExecutableModel, { route: "antigravity" }> = { name: "antigravity-hydrogen", route: "antigravity", model: "gemini-4-hydrogen-medium", local: false, label: "Gemini 4 Hydrogen" };
const antigravityClaudeSonnet: Extract<ExecutableModel, { route: "antigravity" }> = { name: "antigravity-claude-sonnet", route: "antigravity", model: "claude-sonnet-5-5-medium", local: false, label: "Claude Sonnet 5.5（Antigravity）" };
const antigravityClaudeOpus: Extract<ExecutableModel, { route: "antigravity" }> = { name: "antigravity-claude-opus", route: "antigravity", model: "claude-opus-5-5-medium", local: false, label: "Claude Opus 5.5（Antigravity）" };
export const defaultDevin: Extract<ExecutableModel, { route: "devin" }> = { name: "devin", route: "devin", model: "swe", local: false, label: "Devin SWE" };
const devinOpus: Extract<ExecutableModel, { route: "devin" }> = { name: "devin-opus", route: "devin", model: "opus", local: false, label: "Devin Opus" };
const devinGpt: Extract<ExecutableModel, { route: "devin" }> = { name: "devin-gpt", route: "devin", model: "gpt", local: false, label: "Devin GPT" };
const defaultClaudeModels = [defaultClaude, claudeSonnet56, claudeOpus56, claudeHaiku55, claudeFable52] as const;
const defaultToolModels = [
  defaultChatgpt, chatgptAstra, chatgptAstra62, chatgptSol, chatgptTerra,
  defaultAntigravity, antigravityCarbon, antigravityHelium, antigravityHydrogen, antigravityClaudeSonnet, antigravityClaudeOpus,
  defaultDevin, devinOpus, devinGpt,
] as const;
export const presetModelNames: ReadonlySet<string> = new Set([...defaultClaudeModels, ...defaultToolModels].map((model) => model.name));

const antigravityEffortPattern = /-(low|medium|high|xhigh|max)$/;
export const antigravityModelEffort = (model: string): AntigravityEffortValue | undefined => antigravityEffortPattern.exec(model)?.[1] as AntigravityEffortValue | undefined;
export const antigravityBaseModel = (model: string): string => model.replace(antigravityEffortPattern, "");
export const antigravityEfforts = (model: string): readonly AntigravityEffortValue[] | undefined => {
  const base = antigravityBaseModel(model);
  if (["gemini-4-neon", "gemini-helium", "gemini-4-hydrogen"].includes(base)) return ["low", "medium", "high", "xhigh"];
  if (["gemini-4-carbon", "gemini-4-argon", "gemini-3.8-flash", "gemini-3.7-flash", "gemini-3.6-flash"].includes(base)) return ["low", "medium", "high"];
  if (["gemini-3.1-pro", "gemini-3.1-pro-preview"].includes(base)) return ["low", "high"];
  if (["claude-sonnet-5-5", "claude-opus-5-5"].includes(base)) return ["low", "medium", "high", "max"];
  return undefined;
};
export type DynamicCatalogModel = typeof ModelDefinition.Type & { readonly name: string } & ModelCatalogMetadata;
type NamedModel = DynamicCatalogModel | { readonly name: "apple"; readonly route: "apple" };
export type ModelFlags = { readonly model?: string; readonly local?: boolean };
type ModelInput = {
  readonly flags: ModelFlags;
  readonly envModel: string | undefined;
  readonly config: unknown;
  readonly configPath: string;
  readonly macState: Readonly<Record<string, unknown>>;
  readonly dynamicModels?: readonly DynamicCatalogModel[];
};
type Refusal = { readonly ok: false; readonly lines: readonly string[] };
type Catalog = { readonly ok: true; readonly models: readonly NamedModel[]; readonly defaultName: string };
const oneLine = (text: string) => text.replaceAll(/[\r\n]/g, " ");
export const configDiagnostic = (path: string, where: string, field: string, reason: string): Refusal => ({
  ok: false, lines: [oneLine(`設定ファイルが不正です: ${path}（「${where}」の ${field}: ${reason}）`)],
});

export const schemaDiagnostic = (path: string, issue: SchemaIssue.Issue, section: "models" | "judges"): Refusal => {
  const first = SchemaIssue.makeFormatterStandardSchemaV1()(issue).issues[0]!;
  const keys = (first.path ?? []).map((segment) => Predicate.isObject(segment) ? segment.key : segment).map(String);
  const where = keys[0] === section && keys.length > 1 ? keys.slice(0, 2).join(".") : "設定";
  return configDiagnostic(path, where, keys.at(-1) ?? "JSON", first.message);
};

const catalogIdentity = (model: Exclude<NamedModel, { readonly route: "apple" }>): string =>
  `${model.route}\0${model.route === "antigravity" ? antigravityBaseModel(model.model) : model.model}`;

const mergeDynamicModel = <M extends Extract<ExecutableModel, { readonly route: "claude" | "openai-compatible" | "chatgpt" | "antigravity" | "devin" }>>(model: M, dynamic: DynamicCatalogModel | undefined): M =>
  dynamic === undefined ? model : { ...model, ...dynamic, name: model.name, local: false } as M;

const mergeDynamicConfigured = <M extends DynamicCatalogModel>(model: M, dynamic: DynamicCatalogModel | undefined): M => {
  if (dynamic === undefined) return model;
  const merged = {
    ...dynamic,
    ...model,
    ...(dynamic.label === undefined ? {} : { label: dynamic.label }),
    ...(dynamic.efforts === undefined ? {} : { efforts: dynamic.efforts }),
    name: model.name,
    dynamic: true,
  } as M;
  if (model.route === "antigravity" && model.effort === undefined && antigravityModelEffort(model.model) !== undefined) {
    const withoutInheritedEffort = { ...merged } as M & { effort?: AntigravityEffortValue };
    delete withoutInheritedEffort.effort;
    return withoutInheritedEffort;
  }
  return merged;
};

const catalog = (config: unknown, configPath: string, dynamicModels: readonly DynamicCatalogModel[] = []): Catalog | Refusal => {
  const parsed = Schema.decodeUnknownResult(ModelConfig, { onExcessProperty: "error" })(config);
  if (Result.isFailure(parsed)) return schemaDiagnostic(configPath, parsed.failure.issue, "models");
  const definitions = parsed.success.models ?? {};
  if (Object.hasOwn(definitions, "apple")) return configDiagnostic(configPath, "models.apple", "apple", "組み込みの apple は上書きできません");
  const configured = Object.entries(definitions).map(([name, definition]) => ({ name, ...definition }));
  const staticClaude = defaultClaudeModels.filter((model) => !Object.hasOwn(definitions, model.name));
  const staticTools = defaultToolModels.filter((model) => !Object.hasOwn(definitions, model.name));
  const dynamicByIdentity = new Map(dynamicModels.map((model) => [catalogIdentity(model), model]));
  const consumedDynamicIdentities = new Set<string>();
  const dynamicFor = (identity: string) => {
    const dynamic = dynamicByIdentity.get(identity);
    if (dynamic !== undefined) consumedDynamicIdentities.add(identity);
    return dynamic;
  };
  const builtInClaude = staticClaude.map((model) => mergeDynamicModel(model, dynamicFor(catalogIdentity(model))));
  const builtInTools = staticTools.map((model) => mergeDynamicModel(model, dynamicFor(catalogIdentity(model))));
  const configuredWithDynamic = configured.map((model) => mergeDynamicConfigured(model, dynamicFor(catalogIdentity(model))));
  const builtIns = [...builtInClaude, ...builtInTools];
  const names = new Set([...builtIns.map((model) => model.name), "apple", ...configuredWithDynamic.map((model) => model.name)]);
  const dynamic: DynamicCatalogModel[] = [];
  for (const [identity, model] of dynamicByIdentity) {
    if (consumedDynamicIdentities.has(identity) || names.has(model.name)) continue;
    names.add(model.name);
    dynamic.push(model);
  }
  return {
    ok: true,
    models: [
      ...builtInClaude,
      { name: "apple", route: "apple" },
      ...builtInTools,
      ...dynamic,
      ...configuredWithDynamic,
    ],
    defaultName: parsed.success.default ?? "claude",
  };
};

export const appleRefusal = (macState: Readonly<Record<string, unknown>>): readonly string[] | undefined => {
  const version = macState.osVersion;
  if (typeof version === "string" && Number(version.split(".")[0]) < 27) return [
    oneLine(`この Mac ではローカルモードを使えません: macOS 27 以上が必要です（今は ${version}）`),
    "macOS を 27 以上へアップデートしてください",
  ];
  const availability = macState.availability;
  if (Predicate.isObject(availability) && availability.status === "available" && typeof version === "string" && Number(version.split(".")[0]) >= 27) return undefined;
  const reason = Predicate.isObject(availability) && typeof availability.reason === "string" ? availability.reason : "利用可否を確認できません";
  const prefix = "この Mac ではローカルモードを使えません: ";
  switch (reason) {
    case "appleIntelligenceNotEnabled": return [prefix + "Apple Intelligence がオフです", "システム設定 > Apple Intelligence と Siri でオンにしてください"];
    case "deviceNotEligible": return [prefix + "Apple Intelligence に対応していない機種です", "Apple Intelligence に対応した Mac を使ってください"];
    case "modelNotReady": return [prefix + "Apple Intelligence のモデルを準備中です", "しばらく待ってからやり直してください（システム設定 > Apple Intelligence と Siri で進み具合を見られます）"];
    case "unsupportedContextSize": return [prefix + "Apple Intelligence の文脈長が 8192 ではありません", "macOS と Xcode を更新してからやり直してください"];
    default: return [oneLine(prefix + `Apple Intelligence を使えません（${reason}）`), "システム設定の状態を確認してからやり直してください"];
  }
};
const unavailable = (model: NamedModel, macState: Readonly<Record<string, unknown>>): string | undefined =>
  model.route === "apple" ? appleRefusal(macState)?.[0] : undefined;

export const listModels = (input: Pick<ModelInput, "config" | "configPath" | "macState" | "dynamicModels">) => {
  const result = catalog(input.config, input.configPath, input.dynamicModels);
  if (!result.ok) return result;
  return { ok: true as const, models: result.models.map((model) => ({
    ...model, local: model.route === "apple", reason: unavailable(model, input.macState),
  })) };
};

export const modelCandidate = (input: Omit<ModelInput, "macState">): Refusal | { readonly ok: true; readonly model: ExecutableModel; readonly local: boolean } => {
  const result = catalog(input.config, input.configPath, input.dynamicModels);
  if (!result.ok) return result;
  const name = input.flags.model ?? (input.flags.local ? "apple" : input.envModel ?? result.defaultName);
  const chosenName = name === "local" && input.flags.model === undefined && input.envModel === undefined ? "apple" : name;
  if (input.flags.local && chosenName !== "apple") return {
    ok: false, lines: [oneLine(`ローカルモードでは ${chosenName} を選べません`),
      "ローカルモードで選べるのは live-mindmap が起動するモデル（apple）だけです。Ollama などは localhost で動いていても対象外です"],
  };
  const model = result.models.find((candidate) => candidate.name === chosenName);
  if (model === undefined) return { ok: false, lines: [oneLine(`モデル ${chosenName} が設定にありません。`), oneLine(`選べるのは ${result.models.map((m) => m.name).join("・")} です（${input.configPath}）`)] };
  if (model.route === "apple") {
    return { ok: true, model: { name: "apple", route: "apple", local: true }, local: true };
  }
  return { ok: true, model: { ...model, local: false }, local: false };
};

export const selectModel = (input: ModelInput): ReturnType<typeof modelCandidate> => {
  const candidate = modelCandidate(input);
  if (!candidate.ok || candidate.model.route !== "apple") return candidate;
  const lines = appleRefusal(input.macState);
  return lines === undefined ? candidate : { ok: false, lines };
};

export const TransferredModel = Schema.Union([
  Schema.Struct({ name: Schema.NonEmptyString, ...ClaudeDefinition.fields, ...CatalogMetadataDefinition, local: Schema.Boolean }),
  Schema.Struct({ name: Schema.NonEmptyString, ...CompatibleDefinition.fields, ...CatalogMetadataDefinition, local: Schema.Boolean }),
  Schema.Struct({ name: Schema.NonEmptyString, ...ChatGPTDefinition.fields, ...CatalogMetadataDefinition, local: Schema.Boolean }),
  Schema.Struct({ name: Schema.NonEmptyString, ...AntigravityDefinition.fields, ...CatalogMetadataDefinition, local: Schema.Boolean }),
  Schema.Struct({ name: Schema.NonEmptyString, ...DevinDefinition.fields, ...CatalogMetadataDefinition, local: Schema.Boolean }),
  Schema.Struct({ name: Schema.Literal("apple"), route: Schema.Literal("apple"), local: Schema.Boolean }),
]);
export const acceptTransferredModel = (model: typeof TransferredModel.Type): Refusal | { readonly ok: true; readonly model: ExecutableModel } => {
  if (model.route === "apple") return { ok: true, model: { name: "apple", route: "apple", local: true } };
  if (model.local && model.name !== "apple") return { ok: false, lines: [oneLine(`ローカルモードでは ${model.name} を選べません`), "--model claude を --local なしで指定してください"] };
  if (model.name === "apple") return { ok: false, lines: [oneLine(`${model.name} はまだ使えません`), "--model claude を指定してください"] };
  return { ok: true, model: { ...model, local: false } };
};
