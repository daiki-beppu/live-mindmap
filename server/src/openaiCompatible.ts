import { buildPrompt, diffSystemFor } from "./claudePrompt.ts";
import { ReframeResult, type DiffInput, type DiffUsage, type MeetingSummaryInput, type MeetingSummaryVisualInput, type ReframeInput } from "./core/index.ts";
import { decodeHttpDiffOutput, HTTP_DIFF_OUTPUT_SCHEMA } from "./httpDiffOutput.ts";
import { toStrictJsonSchema } from "./strictJsonSchema.ts";
import { Config, Effect, Option, Schema } from "effect";
import { HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http";
import type { ExecutableModel } from "./modelSelection.ts";
import { probeRequest, SYSTEM } from "./localPrompt.ts";
import type { Classify, LocalModel } from "./localDiffUpdater.ts";
import type { ExtractModel } from "./localRemarkExtract.ts";
import { KATAKANA_JSON_SCHEMA, KATAKANA_SYSTEM, KatakanaOutput, katakanaPrompt, toAnswers } from "./katakanaPrompt.ts";
import { REFRAME_JSON_SCHEMA, REFRAME_SYSTEM, reframePrompt } from "./reframePrompt.ts";
import { decodeMeetingSummaryJson, SUMMARY_JSON_SCHEMA, SUMMARY_SYSTEM, summaryPrompt } from "./summaryPrompt.ts";
import { decodeMeetingSummaryVisualJson, SUMMARY_VISUAL_JSON_SCHEMA, SUMMARY_VISUAL_SYSTEM, summaryVisualPrompt } from "./summaryVisualPrompt.ts";

class CompatibleFailed extends Schema.TaggedError<CompatibleFailed>()("CompatibleFailed", { message: Schema.String }) {}
class CompatibleUnavailable extends Schema.TaggedError<CompatibleUnavailable>()("CompatibleUnavailable", { message: Schema.String }) {}
const CompletionUsage = Schema.Struct({
  prompt_tokens: Schema.optionalKey(Schema.NullOr(Schema.Finite)),
  completion_tokens: Schema.optionalKey(Schema.NullOr(Schema.Finite)),
  prompt_tokens_details: Schema.optionalKey(Schema.NullOr(Schema.Struct({
    cached_tokens: Schema.optionalKey(Schema.NullOr(Schema.Finite)),
  }))),
});
const Completion = Schema.Struct({
  model: Schema.optionalKey(Schema.NullOr(Schema.String)),
  usage: Schema.optionalKey(Schema.NullOr(CompletionUsage)),
  choices: Schema.Array(Schema.Struct({ message: Schema.Struct({ content: Schema.String }) })).check(Schema.isMinLength(1)),
});

const usageOf = (usage: typeof CompletionUsage.Type | null | undefined, model: string): DiffUsage | undefined => {
  if (typeof usage?.prompt_tokens !== "number" || typeof usage.completion_tokens !== "number") return undefined;
  const totalInput = Math.max(0, Math.trunc(usage.prompt_tokens));
  const cacheRead = Math.min(totalInput, Math.max(0, Math.trunc(usage.prompt_tokens_details?.cached_tokens ?? 0)));
  return {
    input: totalInput - cacheRead,
    cacheWrite: 0,
    cacheRead,
    output: Math.max(0, Math.trunc(usage.completion_tokens)),
    model,
  };
};
const clean = (text: string) => text.replaceAll(/[\r\n]/g, " ");

export const prepareCompatible = Effect.fnUntraced(function* (model: Extract<ExecutableModel, { route: "openai-compatible" }>, options: { reframeJsonSchema?: object; summaryJsonSchema?: object; strictJsonSchema?: boolean } = {}) {
  let key: string | undefined;
  if (model.apiKeyEnv !== undefined) {
    const value = yield* Config.option(Config.String(model.apiKeyEnv)).pipe(
      Effect.mapError(() => new CompatibleUnavailable({ message: `${clean(model.name)} の API キーを読めません: 環境変数 ${clean(model.apiKeyEnv!)}\n環境変数の設定を確かめてください` })),
    );
    if (Option.isNone(value) || value.value.trim() === "") return yield* new CompatibleUnavailable({
      message: `${clean(model.name)} の API キーがありません: 環境変数 ${clean(model.apiKeyEnv)} が空です\n環境変数を設定してから開始してください`,
    });
    key = value.value;
  }
  const client = (yield* HttpClient.HttpClient).pipe(HttpClient.withScope);
  const url = `${model.url.replace(/\/$/, "")}/chat/completions`;
  const maxTokens = model.maxTokens ?? 600;
  const exchange = Effect.fnUntraced(function* (system: string, prompt: string, jsonSchema: object, outputTokens = maxTokens) {
    const schema = options.strictJsonSchema === false ? jsonSchema : toStrictJsonSchema(jsonSchema) as object;
    const body = {
      temperature: 0.2, ...model.extraBody,
      model: model.model, max_tokens: outputTokens,
      messages: [{ role: "system", content: system }, { role: "user", content: prompt }],
      response_format: { type: "json_schema", json_schema: { name: "diff", strict: true, schema } },
    };
    const response = yield* HttpClientRequest.post(url).pipe(
      HttpClientRequest.bodyJson(body),
      Effect.map((req) => key === undefined ? req : HttpClientRequest.setHeader(req, "authorization", `Bearer ${key}`)),
      Effect.flatMap(client.execute),
      Effect.mapError(() => new CompatibleUnavailable({ message: `${clean(model.name)} の宛先 ${clean(model.url)} につながりません\n実行環境（Ollama など）が起動しているか確かめてください` })),
    );
    if (response.status === 404) return yield* new CompatibleUnavailable({
      message: `${clean(model.name)} の宛先にモデル ${clean(model.model)} がありません\n実行環境にモデルを用意し、設定のモデル名を確かめてください`,
    });
    if (response.status < 200 || response.status >= 300) return yield* new CompatibleUnavailable({
      message: `${clean(model.name)} の宛先が HTTP ${response.status} を返しました\n実行環境の状態と認証設定を確かめてください`,
    });
    const completion = yield* HttpClientResponse.schemaBodyJson(Completion)(response).pipe(
      Effect.mapError(() => new CompatibleFailed({ message: "互換モデルの応答が不正です" })),
    );
    const content = completion.choices[0]!.message.content;
    const usage = usageOf(completion.usage, completion.model ?? model.model);
    return usage === undefined ? { content } : { content, usage };
  }, Effect.scoped);
  const classify: Classify = (input) => exchange(SYSTEM, input.prompt, input.jsonSchema).pipe(
    Effect.flatMap(({ content }) => Schema.decodeEffect(Schema.fromJsonString(input.schema), { onExcessProperty: "error" })(content).pipe(
      Effect.mapError(() => new CompatibleFailed({ message: "互換モデルの文分類が不正です" })),
    )),
  );
  yield* classify(probeRequest());
  const katakana: LocalModel["katakana"] = (words) => exchange(KATAKANA_SYSTEM, katakanaPrompt(words), KATAKANA_JSON_SCHEMA).pipe(
    Effect.flatMap(({ content, usage }) => Schema.decodeEffect(Schema.fromJsonString(KatakanaOutput), { onExcessProperty: "error" })(content).pipe(
      Effect.map((decoded) => {
        const answers = toAnswers(decoded);
        return usage === undefined ? answers : Object.assign([...answers], { usage });
      }),
    )),
    Effect.mapError((error) => Schema.is(CompatibleUnavailable)(error) ? error : new CompatibleFailed({ message: "互換モデルの読みの応答が不正です" })),
  );
  const extract: ExtractModel["extract"] = (input) => exchange(input.system, input.prompt, input.jsonSchema).pipe(
    Effect.flatMap(({ content, usage }) => Schema.decodeEffect(Schema.fromJsonString(input.schema), { onExcessProperty: "error" })(content).pipe(
      Effect.mapError(() => new CompatibleFailed({ message: "互換モデルの項目抽出が不正です" })),
      Effect.map((decoded) => ({ ...decoded, ...(usage === undefined ? {} : { usage }) })),
    )),
  );
  const verify: NonNullable<ExtractModel["verify"]> = (input) => exchange(input.system, input.prompt, input.jsonSchema).pipe(
    Effect.flatMap(({ content, usage }) => Schema.decodeEffect(Schema.fromJsonString(input.schema), { onExcessProperty: "error" })(content).pipe(
      Effect.mapError(() => new CompatibleFailed({ message: "互換モデルの項目検証が不正です" })),
      Effect.map((decoded) => ({ ...decoded, ...(usage === undefined ? {} : { usage }) })),
    )),
  );
  const update = (input: DiffInput) => exchange(diffSystemFor(input.usage === "solo" ? "stateless" : "stateful", input.usage ?? "meeting"), buildPrompt(input), HTTP_DIFF_OUTPUT_SCHEMA).pipe(
    Effect.flatMap(({ content, usage }) => decodeHttpDiffOutput(content).pipe(
      Effect.map((decoded) => ({ ...decoded, ...(usage === undefined ? {} : { usage }) })),
    )),
    Effect.mapError((error) => Schema.is(CompatibleUnavailable)(error) ? error : new CompatibleFailed({ message: "互換モデルの差分操作が不正です" })),
  );
  const reframe = (input: ReframeInput) => exchange(REFRAME_SYSTEM, reframePrompt(input), options.reframeJsonSchema ?? REFRAME_JSON_SCHEMA).pipe(
    Effect.flatMap(({ content }) => Schema.decodeEffect(Schema.fromJsonString(ReframeResult), { onExcessProperty: "error" })(content).pipe(
      Effect.mapError(() => new CompatibleFailed({ message: "互換モデルのまとめ直しが不正です" })),
    )),
    Effect.mapError((error) => Schema.is(CompatibleUnavailable)(error) || Schema.is(CompatibleFailed)(error) ? error : new CompatibleFailed({ message: "互換モデルのまとめ直しを取得できません" })),
  );
  const summarize = (input: MeetingSummaryInput) => exchange(SUMMARY_SYSTEM, summaryPrompt(input), options.summaryJsonSchema ?? SUMMARY_JSON_SCHEMA, Math.max(maxTokens, 4000)).pipe(
    Effect.flatMap(({ content, usage }) => decodeMeetingSummaryJson(content).pipe(
      Effect.mapError(() => new CompatibleFailed({ message: "互換モデルの会議の要約が不正です" })),
      Effect.map((decoded) => ({ ...decoded, ...(usage === undefined ? {} : { usage }) })),
    )),
    Effect.mapError((error) => Schema.is(CompatibleUnavailable)(error) || Schema.is(CompatibleFailed)(error) ? error : new CompatibleFailed({ message: "互換モデルの会議の要約を取得できません" })),
  );
  const summarizeVisual = (input: MeetingSummaryVisualInput) => exchange(SUMMARY_VISUAL_SYSTEM, summaryVisualPrompt(input), SUMMARY_VISUAL_JSON_SCHEMA, Math.max(maxTokens, 8000)).pipe(
    Effect.flatMap(({ content, usage }) => decodeMeetingSummaryVisualJson(content).pipe(
      Effect.mapError(() => new CompatibleFailed({ message: "互換モデルの会議の要約図が不正です" })),
      Effect.map((decoded) => ({ ...decoded, ...(usage === undefined ? {} : { usage }) })),
    )),
    Effect.mapError((error) => Schema.is(CompatibleUnavailable)(error) || Schema.is(CompatibleFailed)(error) ? error : new CompatibleFailed({ message: "互換モデルの会議の要約図を取得できません" })),
  );
  return { classify, extract, verify, katakana, update, reframe, summarize, summarizeVisual };
});
