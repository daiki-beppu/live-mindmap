import { tmpdir } from "node:os";
import {
  Context,
  Duration,
  Effect,
  Exit,
  Layer,
  Option,
  Queue,
  Ref,
  Result,
  Schema,
  Scope,
  type Cause,
} from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import {
  DiffOperations,
  DiffUpdatePaused,
  DiffUpdater,
  MeetingSummary,
  MeetingSummaryVisual,
  PlainDiffOperations,
  ReframeResult,
  type DiffUsage,
  type KatakanaAnswer,
  type MeetingMap,
  type MeetingSummaryInput,
  type MeetingSummaryVisualInput,
  type ReframeInput,
  type SessionUsage,
} from "./core/index.ts";
import { normalizeMeetingSummaryOutput } from "./summaryPrompt.ts";
import { KatakanaOutput, toAnswers } from "./katakanaPrompt.ts";
import { buildKatakanaTurnPrompt, buildReframeTurnPrompt, buildSummaryTurnPrompt, buildSummaryVisualTurnPrompt, extractJsonText } from "./structuredTextPrompt.ts";
import { antigravityBaseModel, type ExecutableModel } from "./modelSelection.ts";
import { UpdaterUnavailable } from "./updaterUnavailable.ts";
import { cliQuotaPause, isCliQuotaOrRateLimit, spawnLineProcess, waitExitInfo, type ExitInfo, type LineProcess } from "./lineChildProcess.ts";
import { persistentCliLayerEffect } from "./persistentCliUpdate.ts";

export const AntigravityBinary = Context.Reference("live-mindmap/AntigravityBinary", {
  defaultValue: (): string => "agy",
});

type AntigravityModel = Extract<ExecutableModel, { route: "antigravity" }>;
const INIT_TIMEOUT = Duration.seconds(30);
const TURN_TIMEOUT = Duration.minutes(5);
const EXIT_WAIT_TIMEOUT = Duration.seconds(2);

class AntigravityQueryFailed extends Schema.TaggedError<AntigravityQueryFailed>()("AntigravityQueryFailed", {
  message: Schema.String,
  cause: Schema.Defect(),
}) {}

class AntigravityResultFailed extends Schema.TaggedError<AntigravityResultFailed>()("AntigravityResultFailed", {
  message: Schema.String,
}) {}

class AntigravityOutputInvalid extends Schema.TaggedError<AntigravityOutputInvalid>()("AntigravityOutputInvalid", {
  message: Schema.String,
  issue: Schema.Defect(),
}) {}

const UsageEnvelope = Schema.Struct({
  input_tokens: Schema.optionalKey(Schema.NullOr(Schema.Finite)),
  output_tokens: Schema.optionalKey(Schema.NullOr(Schema.Finite)),
  thinking_tokens: Schema.optionalKey(Schema.NullOr(Schema.Finite)),
  cache_read_tokens: Schema.optionalKey(Schema.NullOr(Schema.Finite)),
  total_tokens: Schema.optionalKey(Schema.NullOr(Schema.Finite)),
});

const ResultEnvelope = Schema.Struct({
  conversation_id: Schema.optionalKey(Schema.NullOr(Schema.String)),
  status: Schema.Literals(["SUCCESS", "ERROR"]),
  response: Schema.optionalKey(Schema.NullOr(Schema.String)),
  error: Schema.optionalKey(Schema.NullOr(Schema.String)),
  structured_output: Schema.optionalKey(Schema.Unknown),
  usage: Schema.optionalKey(Schema.NullOr(UsageEnvelope)),
});

const InitEvent = Schema.Struct({
  event: Schema.Literal("init"),
  conversation_id: Schema.String,
  init: Schema.Struct({
    model: Schema.optionalKey(Schema.String),
  }),
});

const ResultEvent = Schema.Struct({
  event: Schema.Literal("result"),
  result: ResultEnvelope,
});

const AnyEvent = Schema.Struct({ event: Schema.String });

type ParsedLine =
  | typeof InitEvent.Type
  | typeof ResultEvent.Type
  | { readonly event: "other" }
  | { readonly event: "malformed"; readonly reason: string };

type CumulativeUsage = {
  readonly input: number;
  readonly cacheRead: number;
  readonly output: number;
};

type OpenProcess = LineProcess<ParsedLine> & {
  readonly resolvedModel: string;
  readonly hasCriteria?: boolean;
  readonly usage?: SessionUsage;
  readonly calls: number;
  readonly sent?: MeetingMap;
  readonly prevUsage: CumulativeUsage;
};

const ZERO_USAGE: CumulativeUsage = { input: 0, cacheRead: 0, output: 0 };

const decodeJson = Schema.decodeUnknownResult(Schema.fromJsonString(Schema.Unknown));
const decodeAnyEvent = Schema.decodeUnknownResult(AnyEvent);
const decodeInitEvent = Schema.decodeUnknownResult(InitEvent);
const decodeResultEvent = Schema.decodeUnknownResult(ResultEvent);

const parseStdoutLine = (line: string): ParsedLine => {
  const json = decodeJson(line);
  if (Result.isFailure(json)) return { event: "malformed", reason: json.failure.message };
  const any = decodeAnyEvent(json.success);
  if (Result.isFailure(any)) return { event: "malformed", reason: any.failure.message };
  if (any.success.event === "init") {
    const init = decodeInitEvent(json.success);
    return Result.isSuccess(init) ? init.success : { event: "malformed", reason: init.failure.message };
  }
  if (any.success.event === "result") {
    const result = decodeResultEvent(json.success);
    return Result.isSuccess(result) ? result.success : { event: "malformed", reason: result.failure.message };
  }
  return { event: "other" };
};

const buildAgyArgs = (model: AntigravityModel): readonly string[] => [
  "--model", model.effort === undefined ? model.model : antigravityBaseModel(model.model),
  ...(model.effort === undefined ? [] : ["--effort", model.effort]),
  "--disable-slash-commands",
  "--input-format", "stream-json",
  "--output-format", "stream-json",
];

const encodeUserTurn = (content: string): string =>
  JSON.stringify({ event: "user", message: { content } }) + "\n";

// agy stream-json の result.usage は同一会話の累計値であり、output_tokens に thinking_tokens が含まれる。
const computeUsageDelta = (
  u: typeof UsageEnvelope.Type | null | undefined,
  prev: CumulativeUsage,
  model: string,
): { readonly usage?: DiffUsage; readonly next: CumulativeUsage } => {
  if (typeof u?.input_tokens !== "number" || typeof u.output_tokens !== "number") return { next: prev };
  const inputTotal = Math.trunc(u.input_tokens);
  const cacheReadTotal = Math.trunc(u.cache_read_tokens ?? 0);
  const outputTotal = Math.trunc(u.output_tokens);
  return {
    usage: {
      input: Math.max(0, inputTotal - prev.input),
      cacheWrite: 0,
      cacheRead: Math.max(0, cacheReadTotal - prev.cacheRead),
      output: Math.max(0, outputTotal - prev.output),
      model,
    },
    next: { input: inputTotal, cacheRead: cacheReadTotal, output: outputTotal },
  };
};

const decodeResultPayload = <A>(
  schema: Schema.Decoder<A>,
  result: typeof ResultEnvelope.Type,
  label: string,
  normalize: (value: unknown) => unknown = (value) => value,
): Effect.Effect<A, AntigravityOutputInvalid> => {
  const decodeStrict = Schema.decodeUnknownEffect(schema, { onExcessProperty: "error" });
  const raw = result.structured_output !== undefined
    ? Effect.succeed(result.structured_output)
    : Schema.decodeEffect(Schema.fromJsonString(Schema.Unknown))(extractJsonText(result.response ?? ""));
  return raw.pipe(
    Effect.flatMap((value) => decodeStrict(normalize(value))),
    Effect.mapError((e) => new AntigravityOutputInvalid({ message: `${label}の出力が不正: ${e.message}`, issue: e.issue })),
  );
};

const classifyStartupFailure = (reason: string, stderrTail: readonly string[]): UpdaterUnavailable => {
  const detail = [reason.trim(), ...stderrTail.map((l) => l.trim())].filter((s) => s.length > 0).join("\n");
  return new UpdaterUnavailable({
    message: detail.length > 0
      ? `Antigravity CLI を開始できません: ${detail}`
      : "Antigravity CLI を開始できません",
  });
};

const classifyTurnFailure = (
  errorText: string,
  stderrTail: readonly string[],
  label: string,
): DiffUpdatePaused | AntigravityResultFailed => {
  const combined = [errorText, ...stderrTail].join("\n");
  if (isCliQuotaOrRateLimit(combined)) {
    return new DiffUpdatePaused({ reason: "Antigravity の利用上限", message: "Antigravity の利用上限" });
  }
  return new AntigravityResultFailed({ message: `${label}に失敗: ${errorText || stderrTail.at(-1) || "不明なエラー"}` });
};

const awaitInit = Effect.fnUntraced(function* (
  events: Queue.Queue<ParsedLine, Cause.Done>,
  stderrTail: Effect.Effect<readonly string[]>,
  exitInfo: Effect.Effect<ExitInfo>,
): Effect.fn.Return<typeof InitEvent.Type, UpdaterUnavailable> {
  const wait = Effect.gen(function* () {
    for (;;) {
      const taken = yield* Effect.result(Queue.take(events));
      if (Result.isFailure(taken)) {
        const exit = yield* waitExitInfo(exitInfo);
        return yield* classifyStartupFailure(exit.reason, yield* stderrTail);
      }
      const line = taken.success;
      if (line.event === "init") return line;
      if (line.event === "result" && line.result.status === "ERROR") {
        return yield* classifyStartupFailure(line.result.error ?? "", yield* stderrTail);
      }
      if (line.event === "malformed") {
        return yield* classifyStartupFailure(`出力が不正です (${line.reason})`, yield* stderrTail);
      }
    }
  });
  const timed = yield* wait.pipe(Effect.timeoutOption(INIT_TIMEOUT));
  if (Option.isNone(timed)) {
    return yield* classifyStartupFailure("初期化がタイムアウトしました", yield* stderrTail);
  }
  return timed.value;
});

const acquireProcess = Effect.fnUntraced(function* (
  spawner: ChildProcessSpawner.ChildProcessSpawner["Service"],
  binary: string,
  model: AntigravityModel,
  parentScope: Scope.Scope,
): Effect.fn.Return<OpenProcess, UpdaterUnavailable> {
  const proc = yield* spawnLineProcess({
    spawner,
    parentScope,
    prepare: () => Effect.void,
    command: () => ChildProcess.make(binary, buildAgyArgs(model), {
      cwd: tmpdir(),
      stdin: "pipe",
      forceKillAfter: 5_000,
    }),
    parseLine: parseStdoutLine,
    label: "Antigravity CLI",
    notFoundMessage: `Antigravity CLI (${binary}) が見つかりません。PATH を確認してからやり直してください`,
  });

  const init = yield* awaitInit(proc.events, proc.stderrTail, proc.exitInfo).pipe(
    Effect.tapError(() => Scope.close(proc.scope, Exit.void)),
  );

  return {
    ...proc,
    resolvedModel: init.init.model ?? model.model,
    calls: 0,
    prevUsage: ZERO_USAGE,
  };
});

const awaitTurnResult = Effect.fnUntraced(function* (
  proc: OpenProcess,
  label: string,
): Effect.fn.Return<typeof ResultEnvelope.Type, AntigravityQueryFailed | AntigravityResultFailed | AntigravityOutputInvalid | DiffUpdatePaused> {
  const wait = Effect.gen(function* () {
    for (;;) {
      const taken = yield* Effect.result(Queue.take(proc.events));
      if (Result.isFailure(taken)) {
        const exit = yield* waitExitInfo(proc.exitInfo);
        const stderr = yield* proc.stderrTail;
        const quota = cliQuotaPause([exit.reason, ...stderr].join("\n"), "Antigravity の利用上限");
        if (quota !== undefined) return yield* quota;
        return yield* new AntigravityQueryFailed({
          message: `${label}の結果を受け取る前に Antigravity CLI が終了しました (${exit.reason})`,
          cause: stderr.join("\n") || exit.reason,
        });
      }
      const line = taken.success;
      if (line.event === "malformed") {
        return yield* new AntigravityOutputInvalid({ message: `${label}のストリーム出力が不正: ${line.reason}`, issue: line.reason });
      }
      if (line.event !== "result") continue;
      if (line.result.status !== "SUCCESS") {
        return yield* classifyTurnFailure(line.result.error ?? "", yield* proc.stderrTail, label);
      }
      return line.result;
    }
  });
  const timed = yield* wait.pipe(Effect.timeoutOption(TURN_TIMEOUT));
  if (Option.isNone(timed)) {
    return yield* new AntigravityQueryFailed({ message: `${label}がタイムアウトしました`, cause: "turn timeout" });
  }
  return timed.value;
});

export const prepareAntigravity: (
  model: AntigravityModel,
) => Effect.Effect<
  Layer.Layer<DiffUpdater, UpdaterUnavailable>,
  UpdaterUnavailable,
  ChildProcessSpawner.ChildProcessSpawner | Scope.Scope
> = Effect.fnUntraced(function* (model) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const binary = yield* AntigravityBinary;
  return yield* persistentCliLayerEffect({
    acquire: (scope) => acquireProcess(spawner, binary, model, scope),
    acquireError: (error) => new AntigravityQueryFailed({ message: error.message, cause: error }),
    run: ({ proc, input, prompt, updateProcess }) => Effect.gen(function* () {
      const offered = yield* Queue.offer(proc.input, encodeUserTurn(prompt));
      if (!offered) {
        return yield* new AntigravityQueryFailed({ message: "Antigravity の標準入力が閉じています", cause: "stdin closed" });
      }
      const result = yield* awaitTurnResult(proc, "差分更新");
      const decoded = yield* decodeResultPayload(Boolean(input.criteria?.length) ? DiffOperations : PlainDiffOperations, result, "差分更新");
      const { usage, next } = computeUsageDelta(result.usage, proc.prevUsage, proc.resolvedModel);
      yield* updateProcess((prev) => ({ ...prev, prevUsage: next }));
      return { ...decoded, ...(usage === undefined ? {} : { usage }) };
    }),
    service: ({ update, closed }) => Effect.gen(function* () {

      const askOnce = Effect.fn("antigravity.askOnce")(function* <A>(
        prompt: string,
        label: string,
        decode: (result: typeof ResultEnvelope.Type) => Effect.Effect<A, AntigravityOutputInvalid>,
      ): Effect.fn.Return<{ readonly value: A; readonly usage?: DiffUsage }, AntigravityQueryFailed | AntigravityResultFailed | AntigravityOutputInvalid | DiffUpdatePaused, Scope.Scope> {
        const scope = yield* Scope.Scope;
        const proc = yield* acquireProcess(spawner, binary, model, scope).pipe(
          Effect.mapError((error) => new AntigravityQueryFailed({ message: error.message, cause: error })),
        );
        yield* Queue.offer(proc.input, encodeUserTurn(prompt));
        const result = yield* awaitTurnResult(proc, label);
        const value = yield* decode(result);
        const { usage } = computeUsageDelta(result.usage, ZERO_USAGE, proc.resolvedModel);
        return { value, ...(usage === undefined ? {} : { usage }) };
      });

      const katakana = Effect.fn("DiffUpdater.katakana")(function* (words: ReadonlyArray<string>): Effect.fn.Return<KatakanaAnswer[], AntigravityQueryFailed | AntigravityResultFailed | AntigravityOutputInvalid | DiffUpdatePaused> {
        if (yield* Ref.get(closed)) return yield* Effect.die(new Error("差分更新の updater は閉じています"));
        if (words.length === 0) return [];
        return yield* Effect.scoped(Effect.map(
          askOnce(buildKatakanaTurnPrompt(words), "読みの取得", (result) =>
            decodeResultPayload(KatakanaOutput, result, "読みの取得").pipe(Effect.map(toAnswers)),
          ),
          ({ value, usage }) => usage === undefined ? value : Object.assign([...value], { usage }),
        ));
      });

      const reframe = Effect.fn("DiffUpdater.reframe")(function* (input: ReframeInput): Effect.fn.Return<ReframeResult, AntigravityQueryFailed | AntigravityResultFailed | AntigravityOutputInvalid | DiffUpdatePaused> {
        if (yield* Ref.get(closed)) return yield* Effect.die(new Error("差分更新の updater は閉じています"));
        return yield* Effect.scoped(Effect.map(
          askOnce(buildReframeTurnPrompt(input), "マップのまとめ直し", (result) => decodeResultPayload(ReframeResult, result, "マップのまとめ直し")),
          ({ value }) => value,
        ));
      });

      const summarize = Effect.fn("DiffUpdater.summarize")(function* (input: MeetingSummaryInput): Effect.fn.Return<MeetingSummary, AntigravityQueryFailed | AntigravityResultFailed | AntigravityOutputInvalid | DiffUpdatePaused> {
        if (yield* Ref.get(closed)) return yield* Effect.die(new Error("差分更新の updater は閉じています"));
        return yield* Effect.scoped(Effect.map(
          askOnce(buildSummaryTurnPrompt(input), "会議の要約", (result) => decodeResultPayload(MeetingSummary, result, "会議の要約", normalizeMeetingSummaryOutput)),
          ({ value, usage }) => ({ ...value, ...(usage === undefined ? {} : { usage }) }),
        ));
      });

      const summarizeVisual = Effect.fn("DiffUpdater.summarizeVisual")(function* (input: MeetingSummaryVisualInput): Effect.fn.Return<MeetingSummaryVisual, AntigravityQueryFailed | AntigravityResultFailed | AntigravityOutputInvalid | DiffUpdatePaused> {
        if (yield* Ref.get(closed)) return yield* Effect.die(new Error("差分更新の updater は閉じています"));
        return yield* Effect.scoped(Effect.map(
          askOnce(buildSummaryVisualTurnPrompt(input), "会議の要約図", (result) => decodeResultPayload(MeetingSummaryVisual, result, "会議の要約図")),
          ({ value, usage }) => ({ ...value, ...(usage === undefined ? {} : { usage }) }),
        ));
      });

      return DiffUpdater.of({ update, katakana, reframe, summarize, summarizeVisual });
    }),
  });
});
