import { buildPrompt, diffSystemFor } from "./claudePrompt.ts";
import { ReframeResult, type DiffInput, type DiffUsage, type MeetingSummaryInput, type MeetingSummaryVisualInput, type ReframeInput, DiffUpdatePaused } from "./core/index.ts";
import { httpDiffFormat } from "./httpDiffOutput.ts";
import { Effect, Option, Predicate, Schema, Stream } from "effect";
import { HttpClient, HttpClientRequest } from "effect/http";
import { accessToken, ChatgptEndpoints } from "./chatgptAuth.ts";
import { authPath, chatgptErrorDetail, chatgptRefusal, ChatgptUnavailable } from "./chatgptAuthStore.ts";
import { probeRequest, SYSTEM } from "./localPrompt.ts";
import type { Classify, LocalModel } from "./localDiffUpdater.ts";
import { KATAKANA_JSON_SCHEMA, KATAKANA_SYSTEM, KatakanaOutput, katakanaPrompt, toAnswers } from "./katakanaPrompt.ts";
import { REFRAME_JSON_SCHEMA, REFRAME_SYSTEM, reframePrompt } from "./reframePrompt.ts";
import { decodeMeetingSummaryJson, SUMMARY_JSON_SCHEMA, SUMMARY_SYSTEM, summaryPrompt } from "./summaryPrompt.ts";
import { decodeMeetingSummaryVisualJson, SUMMARY_VISUAL_JSON_SCHEMA, SUMMARY_VISUAL_SYSTEM, summaryVisualPrompt } from "./summaryVisualPrompt.ts";
import type { ExecutableModel } from "./modelSelection.ts";

export class ChatgptOutputInvalid extends Schema.TaggedError<ChatgptOutputInvalid>()("ChatgptOutputInvalid", {
  message: Schema.String,
}) {}

const ResponseUsage = Schema.Struct({
  input_tokens: Schema.optionalKey(Schema.NullOr(Schema.Finite)),
  output_tokens: Schema.optionalKey(Schema.NullOr(Schema.Finite)),
  input_tokens_details: Schema.optionalKey(Schema.NullOr(Schema.Struct({
    cached_tokens: Schema.optionalKey(Schema.NullOr(Schema.Finite)),
  }))),
});

const Event = Schema.Struct({
  type: Schema.String,
  delta: Schema.optionalKey(Schema.String),
  code: Schema.optionalKey(Schema.Unknown),
  message: Schema.optionalKey(Schema.Unknown),
  error: Schema.optionalKey(Schema.Unknown),
  response: Schema.optionalKey(Schema.Struct({
    status: Schema.optionalKey(Schema.String),
    model: Schema.optionalKey(Schema.NullOr(Schema.String)),
    usage: Schema.optionalKey(Schema.NullOr(ResponseUsage)),
    error: Schema.optionalKey(Schema.Unknown),
    incomplete_details: Schema.optionalKey(Schema.Unknown),
  })),
});
const CHATGPT_STREAM_USAGE_LIMIT_CODE = "subscription_sharing_usage_limit_exceeded";
const UsageLimit = Schema.Struct({ error: Schema.Struct({ code: Schema.Literal(CHATGPT_STREAM_USAGE_LIMIT_CODE) }) });
const ErrorBody = Schema.Struct({ error: Schema.Struct({ message: Schema.NonEmptyString }) });

const usageOf = (
  usage: typeof ResponseUsage.Type | null | undefined,
  model: string,
): DiffUsage | undefined => {
  if (typeof usage?.input_tokens !== "number" || typeof usage.output_tokens !== "number") return undefined;
  const totalInput = Math.max(0, Math.trunc(usage.input_tokens));
  const cacheRead = Math.min(totalInput, Math.max(0, Math.trunc(usage.input_tokens_details?.cached_tokens ?? 0)));
  return {
    input: totalInput - cacheRead,
    cacheWrite: 0,
    cacheRead,
    output: Math.max(0, Math.trunc(usage.output_tokens)),
    model,
  };
};

const FORBIDDEN_EXTRA_BODY_KEYS = new Set([
  "tools",
  "previous_response_id",
  "temperature",
  "max_tokens",
  "max_output_tokens",
  "messages",
]);

const firstString = (...values: readonly (string | undefined)[]) => values.find((value) => value !== undefined);
const decodeString = Schema.decodeUnknownOption(Schema.String);
const nonEmpty = (input: unknown) => {
  const value = Option.getOrUndefined(decodeString(input));
  return value !== undefined && value.trim() !== "" ? value : undefined;
};

// code が null でも、他の項目や認証エラーの判定を失わないよう個別に検証する。
const ErrorDetail = Schema.Struct({
  type: Schema.optionalKey(Schema.Unknown),
  code: Schema.optionalKey(Schema.Unknown),
  message: Schema.optionalKey(Schema.Unknown),
});
const IncompleteDetail = Schema.Struct({ reason: Schema.optionalKey(Schema.String) });
const decodeErrorDetail = Schema.decodeUnknownOption(ErrorDetail);
const decodeIncompleteDetail = Schema.decodeUnknownOption(IncompleteDetail);

const detailOf = (value: unknown) => Option.getOrUndefined(decodeErrorDetail(value));
const incompleteReasonOf = (value: unknown) => nonEmpty(Option.getOrUndefined(decodeIncompleteDetail(value))?.reason);

const streamFailure = (value: typeof Event.Type) => {
  const error = detailOf(value.response?.error ?? value.error);
  const details = [`event: ${value.type}`];
  const type = nonEmpty(error?.type);
  const code = firstString(nonEmpty(error?.code), nonEmpty(value.code));
  const message = firstString(nonEmpty(error?.message), nonEmpty(value.message));
  const reason = incompleteReasonOf(value.response?.incomplete_details);
  if (type !== undefined) details.push(`type: ${chatgptErrorDetail(type)}`);
  if (code !== undefined) details.push(`code: ${chatgptErrorDetail(code)}`);
  if (message !== undefined) details.push(`message: ${chatgptErrorDetail(message)}`);
  if (reason !== undefined) details.push(`reason: ${chatgptErrorDetail(reason)}`);
  return {
    code,
    auth: type === "authentication_error" || code === "authentication_error" || code === "invalid_api_key",
    message: `ChatGPT の応答が失敗しました（${details.join(", ")}）`,
  };
};

const mapSchemaRecord = (value: unknown): Record<string, unknown> | undefined =>
  Predicate.isObject(value)
    ? Object.fromEntries(Object.entries(value).map(([k, v]) => [k, toStrictJsonSchema(v)]))
    : undefined;

const toStrictJsonSchema = (node: unknown): unknown => {
  if (!Predicate.isObject(node)) return node;
  const record: Record<string, unknown> = { ...node };
  const properties = mapSchemaRecord(record.properties);
  if (properties !== undefined) record.properties = properties;
  const defs = mapSchemaRecord(record.$defs);
  if (defs !== undefined) record.$defs = defs;
  if (Array.isArray(record.anyOf)) record.anyOf = record.anyOf.map(toStrictJsonSchema);
  if (record.items !== undefined) record.items = toStrictJsonSchema(record.items);
  if (record.type === "object") {
    record.required = Object.keys(properties ?? {});
    record.additionalProperties = false;
  }
  return record;
};

const readSse = Effect.fnUntraced(function* (
  stream: Stream.Stream<Uint8Array, import("effect/http").HttpClientError.HttpClientError>,
  fallbackModel: string,
) {
  let text = "", data: string[] = [];
  let completed = false;
  let usage: DiffUsage | undefined;
  const event = Effect.fnUntraced(function* () {
    if (data.length === 0) return;
    const raw = data.join("\n");
    data = [];
    if (raw === "[DONE]") return;
    const value = yield* Schema.decodeEffect(Schema.fromJsonString(Event))(raw);
    switch (value.type) {
      case "response.output_text.delta":
        if (completed || value.delta === undefined) return yield* new ChatgptUnavailable({ message: "ChatGPT の応答が不正です" });
        text += value.delta;
        break;
      case "response.completed":
        if (completed || value.response?.status !== "completed") return yield* new ChatgptUnavailable({ message: "ChatGPT の応答が未完了です" });
        completed = true;
        usage = usageOf(value.response.usage, value.response.model ?? fallbackModel);
        break;
      case "response.failed": case "response.incomplete": case "error": {
        const failure = streamFailure(value);
        if (failure.code === CHATGPT_STREAM_USAGE_LIMIT_CODE) {
          return yield* new DiffUpdatePaused({ reason: "ChatGPT の利用上限", message: failure.message });
        }
        if (failure.auth) return yield* chatgptRefusal(failure.message);
        return yield* new ChatgptUnavailable({ message: failure.message });
      }
    }
  });
  yield* stream.pipe(Stream.decodeText(), Stream.splitLines, Stream.runForEach((line) => {
    if (line === "") return event();
    if (line.startsWith("data:")) data.push(line.slice(5).replace(/^ /, ""));
    return Effect.void;
  }));
  if (!completed || data.length > 0) return yield* new ChatgptUnavailable({ message: "ChatGPT の応答が完了する前に接続が終了しました" });
  return usage === undefined ? { text } : { text, usage };
});

const responsesRequestBody = (
  model: Extract<ExecutableModel, { route: "chatgpt" }>,
  instructions: string,
  prompt: string,
  jsonSchema: object,
) => {
  const extra = model.extraBody;
  const safeExtra = extra === undefined
    ? {}
    : Object.fromEntries(Object.entries(extra).filter(([key]) => !FORBIDDEN_EXTRA_BODY_KEYS.has(key)));
  const extraText = Predicate.isObject(extra?.text) ? extra.text : undefined;
  return {
    ...safeExtra,
    model: model.model,
    instructions,
    input: [{ role: "user", content: prompt }],
    store: false,
    stream: true,
    text: {
      ...extraText,
      format: { type: "json_schema", name: "diff", strict: true, schema: toStrictJsonSchema(jsonSchema) },
    },
  };
};

export const prepareChatgpt = Effect.fnUntraced(function* (model: Extract<ExecutableModel, { route: "chatgpt" }>) {
  const path = yield* authPath.pipe(
    Effect.mapError(() => chatgptRefusal("ChatGPT の資格情報を読み込めません")),
  );
  const endpoints = yield* ChatgptEndpoints;
  const services = yield* Effect.context<import("effect").FileSystem.FileSystem | HttpClient.HttpClient>();
  const client = (yield* HttpClient.HttpClient).pipe(HttpClient.withScope);
  const exchange = Effect.fnUntraced(function* (instructions: string, prompt: string, jsonSchema: object) {
    const token = yield* accessToken(path).pipe(Effect.provideContext(services), Effect.provideService(ChatgptEndpoints, endpoints));
    const response = yield* HttpClientRequest.post(endpoints.responses).pipe(
      HttpClientRequest.setHeader("authorization", `Bearer ${token}`),
      HttpClientRequest.bodyJson(responsesRequestBody(model, instructions, prompt, jsonSchema)),
      Effect.flatMap(client.execute),
    );
    if (response.status === 400) {
      const parsed = yield* response.text.pipe(
        Effect.flatMap(Schema.decodeEffect(Schema.fromJsonString(ErrorBody))),
        Effect.result,
      );
      const detail = parsed._tag === "Success" ? parsed.success.error.message.replaceAll(/[\r\n]+/g, " ").trim() : "";
      return yield* new ChatgptUnavailable({ message: detail ? `ChatGPT が HTTP 400 を返しました: ${detail}` : "ChatGPT が HTTP 400 を返しました" });
    }
    if (response.status === 401) return yield* chatgptRefusal("ChatGPT のトークンが期限切れか、利用できません");
    if (response.status === 403) return yield* new ChatgptUnavailable({ message: "ChatGPT の対象プラン（Plus・Pro）ではないか、プラン利用が許可されていません" });
    if (response.status === 429) {
      const limit = yield* response.text.pipe(
        Effect.flatMap(Schema.decodeEffect(Schema.fromJsonString(UsageLimit))),
        Effect.result,
      );
      if (limit._tag === "Success") return yield* new DiffUpdatePaused({ reason: "ChatGPT の利用上限", message: "ChatGPT の利用上限" });
    }
    if (response.status < 200 || response.status >= 300) return yield* new ChatgptUnavailable({ message: `ChatGPT が HTTP ${response.status} を返しました` });
    return yield* readSse(response.stream, model.model);
  }, Effect.scoped, Effect.timeout("5 minutes"));
  const refuse = <A, E, R>(effect: Effect.Effect<A, E, R>) => effect.pipe(
    Effect.mapError((error) => Schema.is(ChatgptUnavailable)(error) || Schema.is(DiffUpdatePaused)(error) ? error : new ChatgptUnavailable({ message: "ChatGPT の応答を取得・検証できません" })),
  );
  const invalidOutput = () => new ChatgptOutputInvalid({ message: "ChatGPT の応答がスキーマに合いません" });
  const withUsage = <A extends object>(value: A, usage: DiffUsage | undefined) =>
    usage === undefined ? value : { ...value, usage };
  const classify = (input: Parameters<Classify>[0]) => refuse(exchange(SYSTEM, input.prompt, input.jsonSchema)).pipe(
    Effect.flatMap(({ text }) => Schema.decodeEffect(Schema.fromJsonString(input.schema), { onExcessProperty: "error" })(text).pipe(
      Effect.mapError(invalidOutput),
    )),
  );
  yield* classify(probeRequest());
  const katakana: LocalModel["katakana"] = (words) => refuse(exchange(KATAKANA_SYSTEM, katakanaPrompt(words), KATAKANA_JSON_SCHEMA)).pipe(
    Effect.flatMap(({ text, usage }) => Schema.decodeEffect(Schema.fromJsonString(KatakanaOutput), { onExcessProperty: "error" })(text).pipe(
      Effect.mapError(invalidOutput),
      Effect.map((decoded) => {
        const answers = toAnswers(decoded);
        return usage === undefined ? answers : Object.assign([...answers], { usage });
      }),
    )),
  );
  const update = (input: DiffInput) => {
    const format = httpDiffFormat(input.criteria);
    return refuse(exchange(diffSystemFor("stateless", input.usage ?? "meeting"), buildPrompt(input), format.schema)).pipe(
      Effect.flatMap(({ text, usage }) => format.decode(text).pipe(
        Effect.mapError(invalidOutput),
        Effect.map((decoded) => withUsage(decoded, usage)),
      )),
    );
  };
  const reframe = (input: ReframeInput) => refuse(exchange(REFRAME_SYSTEM, reframePrompt(input), REFRAME_JSON_SCHEMA)).pipe(
    Effect.flatMap(({ text }) => Schema.decodeEffect(Schema.fromJsonString(ReframeResult), { onExcessProperty: "error" })(text).pipe(
      Effect.mapError(invalidOutput),
    )),
  );
  const summarize = (input: MeetingSummaryInput) => refuse(exchange(SUMMARY_SYSTEM, summaryPrompt(input), SUMMARY_JSON_SCHEMA)).pipe(
    Effect.flatMap(({ text, usage }) => decodeMeetingSummaryJson(text).pipe(
      Effect.mapError(invalidOutput),
      Effect.map((decoded) => withUsage(decoded, usage)),
    )),
  );
  const summarizeVisual = (input: MeetingSummaryVisualInput) => refuse(exchange(SUMMARY_VISUAL_SYSTEM, summaryVisualPrompt(input), SUMMARY_VISUAL_JSON_SCHEMA)).pipe(
    Effect.flatMap(({ text, usage }) => decodeMeetingSummaryVisualJson(text).pipe(
      Effect.mapError(invalidOutput),
      Effect.map((decoded) => withUsage(decoded, usage)),
    )),
  );
  return { classify, katakana, update, reframe, summarize, summarizeVisual };
});
