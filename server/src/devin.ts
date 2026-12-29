import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  Context,
  Duration,
  Effect,
  Exit,
  Layer,
  Option,
  Predicate,
  Queue,
  Ref,
  Result,
  Schema,
  Scope,
  Stream,
  type PlatformError,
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
  type KatakanaAnswers,
  type MeetingMap,
  type MeetingSummaryInput,
  type MeetingSummaryResult,
  type MeetingSummaryVisualInput,
  type MeetingSummaryVisualResult,
  type ReframeInput,
  type SessionUsage,
} from "./core/index.ts";
import { normalizeMeetingSummaryOutput } from "./summaryPrompt.ts";
import { KatakanaOutput, toAnswers } from "./katakanaPrompt.ts";
import { buildKatakanaTurnPrompt, buildReframeTurnPrompt, buildSummaryTurnPrompt, buildSummaryVisualTurnPrompt, extractJsonText } from "./structuredTextPrompt.ts";
import type { ExecutableModel } from "./modelSelection.ts";
import { UpdaterUnavailable } from "./updaterUnavailable.ts";
import { cliQuotaPause, isCliQuotaOrRateLimit, spawnLineProcess, waitExitInfo, type LineProcess } from "./lineChildProcess.ts";
import { persistentCliLayerEffect } from "./persistentCliUpdate.ts";

export const DevinBinary = Context.Reference("live-mindmap/DevinBinary", {
  defaultValue: (): string => "devin",
});

type DevinModel = Extract<ExecutableModel, { route: "devin" }>;
const INIT_TIMEOUT = Duration.seconds(30);
const MODELS_TIMEOUT = Duration.seconds(20);
const TURN_TIMEOUT = Duration.minutes(5);
const EXIT_WAIT_TIMEOUT = Duration.seconds(2);

class DevinQueryFailed extends Schema.TaggedError<DevinQueryFailed>()("DevinQueryFailed", {
  message: Schema.String,
  cause: Schema.Defect(),
}) {}

class DevinResultFailed extends Schema.TaggedError<DevinResultFailed>()("DevinResultFailed", {
  message: Schema.String,
}) {}

class DevinOutputInvalid extends Schema.TaggedError<DevinOutputInvalid>()("DevinOutputInvalid", {
  message: Schema.String,
  issue: Schema.Defect(),
}) {}

type JsonObject = Readonly<Record<string, unknown>>;
type ResponseId = string | number | null;

type ParsedLine =
  | { readonly type: "response"; readonly id: ResponseId; readonly result?: unknown; readonly error?: { readonly message: string; readonly data?: unknown } }
  | { readonly type: "notification"; readonly method: string; readonly params?: unknown }
  | { readonly type: "request"; readonly id: ResponseId; readonly method: string }
  | { readonly type: "other" }
  | { readonly type: "malformed"; readonly reason: string };

type OpenProcess = LineProcess<ParsedLine> & {
  readonly model: string;
  readonly nextId: Ref.Ref<number>;
  readonly sessionId: string;
  readonly hasCriteria?: boolean;
  readonly usage?: SessionUsage;
  readonly calls: number;
  readonly sent?: MeetingMap;
};

const isObject = (value: unknown): value is Record<string, unknown> => Predicate.isObject(value);

const parseErrorObject = (value: unknown): { readonly message: string; readonly data?: unknown } | undefined => {
  if (!isObject(value)) return undefined;
  return {
    message: typeof value.message === "string" ? value.message : "不明なエラー",
    ...(value.data === undefined ? {} : { data: value.data }),
  };
};

const parseResponseObject = (json: Record<string, unknown>): ParsedLine => {
  const error = parseErrorObject(json.error);
  return {
    type: "response",
    id: json.id as ResponseId,
    ...(json.result === undefined ? {} : { result: json.result }),
    ...(error === undefined ? {} : { error }),
  };
};

const parseMethodObject = (json: Record<string, unknown>, method: string): ParsedLine =>
  "id" in json
    ? { type: "request", id: json.id as ResponseId, method }
    : { type: "notification", method, params: json.params };

const parseJsonObject = (json: Record<string, unknown>): ParsedLine => {
  if (typeof json.method === "string") return parseMethodObject(json, json.method);
  if ("id" in json) return parseResponseObject(json);
  return { type: "other" };
};

const parseStdoutLine = (line: string): ParsedLine => {
  try {
    const json: unknown = JSON.parse(line);
    return isObject(json) ? parseJsonObject(json) : { type: "malformed", reason: "JSON オブジェクトではありません" };
  } catch {
    return { type: "malformed", reason: "JSON Lines を解析できません" };
  }
};

const DISABLED_ACP_TOOLS = [
  "read", "write", "edit", "apply_patch", "notebook_read", "notebook_edit",
  "grep", "glob", "find_file_by_name",
  "exec", "get_output", "write_to_process", "kill_shell",
  "webfetch", "web_search", "read_page_content",
  "ask_user_question", "todo_write", "exit_plan_mode",
  "skill", "run_subagent", "read_subagent", "request_scope",
  "mcp_list_servers", "mcp_list_tools", "mcp_call_tool", "mcp_read_resource",
  "scripted_tools",
];

const DEVIN_ACP_CONFIG = {
  permissions: {
    deny: [
      ...DISABLED_ACP_TOOLS,
      "mcp__*",
      "Read(**)",
      "Write(**)",
      "Fetch(http://*)",
      "Fetch(https://*)",
    ],
  },
  disabled_tools: DISABLED_ACP_TOOLS,
  subagents_enabled: false,
  auto_update: false,
  read_config_from: {
    agents_standard: false,
    cursor: false,
    windsurf: false,
    claude: false,
    copilot: false,
    codex: false,
    kiro: false,
    opencode: false,
    zed: false,
    cloud: false,
  },
};

const buildAcpArgs = (model: DevinModel, configPath: string): readonly string[] => [
  "--config", configPath,
  "acp",
  "--process-model", "in-process",
  "--model", model.model,
];

type IsolatedWorkspace = {
  readonly directory: string;
  readonly configPath: string;
  readonly env: Record<string, string | undefined>;
};

const SCRUBBED_ENV_PREFIXES = ["DEVIN_", "CHISEL_", "CLAUDE_CODE_", "OPENAI_", "ANTHROPIC_", "BEDROCK_", "OTEL_"];
const SCRUBBED_ENV_NAMES = ["ACP_BACKEND", "WINDSURF_API_SERVER_URL", "WINDSURF_WEBSITE_URL", "SAVE_LOCAL_TRAJECTORIES", "USE_COMPLETIONS"];

const scrubbedProcessEnv = (): Record<string, undefined> => Object.fromEntries(
  Object.keys(process.env)
    .filter((key) => SCRUBBED_ENV_NAMES.includes(key) || SCRUBBED_ENV_PREFIXES.some((prefix) => key.startsWith(prefix)))
    .map((key) => [key, undefined]),
);

const storedCredentialsPath = (): string => {
  if (process.platform === "win32") {
    return join(process.env.APPDATA ?? join(homedir(), "AppData", "Roaming"), "devin", "credentials.toml");
  }
  const dataHome = process.env.XDG_DATA_HOME ?? join(homedir(), ".local", "share");
  return join(dataHome, "devin", "credentials.toml");
};

const linkStoredCredentials = (workspace: IsolatedWorkspace): void => {
  const source = storedCredentialsPath();
  if (!existsSync(source)) return;
  const target = process.platform === "win32"
    ? join(workspace.env.APPDATA!, "devin", "credentials.toml")
    : join(workspace.env.XDG_DATA_HOME!, "devin", "credentials.toml");
  mkdirSync(dirname(target), { recursive: true });
  symlinkSync(source, target, "file");
};

const makeIsolatedWorkspace = (): IsolatedWorkspace => {
  const directory = mkdtempSync(join(tmpdir(), "live-mindmap-devin-"));
  const home = join(directory, "home");
  const configHome = join(directory, "config-home");
  const dataHome = join(directory, "data-home");
  const appData = join(directory, "appdata");
  const cacheHome = join(directory, "cache-home");
  const temp = join(directory, "tmp");
  for (const dir of [home, configHome, dataHome, appData, cacheHome, temp]) mkdirSync(dir, { recursive: true });
  const workspace = {
    directory,
    configPath: join(directory, "config.json"),
    env: {
      ...scrubbedProcessEnv(),
      HOME: home,
      USERPROFILE: home,
      XDG_CONFIG_HOME: configHome,
      XDG_DATA_HOME: dataHome,
      XDG_CACHE_HOME: cacheHome,
      APPDATA: appData,
      TMPDIR: temp,
      TEMP: temp,
      TMP: temp,
      ACP_BACKEND: undefined,
    },
  };
  linkStoredCredentials(workspace);
  writeFileSync(workspace.configPath, JSON.stringify(DEVIN_ACP_CONFIG));
  return workspace;
};

const encodeMessage = (message: unknown): string => JSON.stringify(message) + "\n";

const isAuthFailure = (text: string): boolean =>
  /not logged in|please log in|unauthorized|unauthenticated|authentication required|\b401\b/i.test(text);

const oneLine = (text: string): string => text.replaceAll(/\s+/g, " ").trim();
const safeDetail = (text: string): string => oneLine(text).slice(0, 300);

const decodeTextPayload = <A>(
  schema: Schema.Decoder<A>,
  text: string,
  label: string,
  normalize: (value: unknown) => unknown = (value) => value,
): Effect.Effect<A, DevinOutputInvalid> => {
  const decodeStrict = Schema.decodeUnknownEffect(schema, { onExcessProperty: "error" });
  return Schema.decodeEffect(Schema.fromJsonString(Schema.Unknown))(extractJsonText(text)).pipe(
    Effect.flatMap((value) => decodeStrict(normalize(value))),
    Effect.mapError((e) => new DevinOutputInvalid({ message: `${label}の出力が不正です`, issue: e.issue })),
  );
};

export type DevinCliProbe = { readonly ok: true } | { readonly ok: false; readonly message: string };
export type DevinModelsList = { readonly ok: true; readonly stdout: string } | { readonly ok: false; readonly message: string };

export const listDevinModelsJson = Effect.fnUntraced(function* (
  binary: string = "devin",
): Effect.fn.Return<DevinModelsList, never, ChildProcessSpawner.ChildProcessSpawner> {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const run = Effect.scoped(Effect.gen(function* () {
    const workspace = yield* Effect.acquireRelease(
      Effect.sync(() => makeIsolatedWorkspace()),
      (isolated) => Effect.sync(() => rmSync(isolated.directory, { recursive: true, force: true })),
    );
    const handle = yield* spawner.spawn(ChildProcess.make(binary, ["--config", workspace.configPath, "models", "list", "--format", "json", "--process-model", "in-process"], {
      cwd: workspace.directory,
      env: workspace.env,
      extendEnv: true,
      stdin: "ignore",
      forceKillAfter: 3_000,
    }));
    const readText = (stream: Stream.Stream<Uint8Array, PlatformError.PlatformError>) => Stream.mkString(Stream.decodeText(stream));
    const [stdout, stderr, code] = yield* Effect.all([readText(handle.stdout), readText(handle.stderr), handle.exitCode], { concurrency: "unbounded" });
    return { stdout, stderr, code };
  }));
  const outcome = yield* run.pipe(
    Effect.timeoutOption(MODELS_TIMEOUT),
    Effect.result,
  );
  if (Result.isFailure(outcome)) {
    const error = outcome.failure;
    return {
      ok: false,
      message: error.reason._tag === "NotFound"
        ? `Devin CLI (${binary}) が見つかりません。Devin CLI を導入し、devin auth login でログインしてください`
        : `Devin CLI を起動できません: ${safeDetail(error.message)}`,
    };
  }
  if (Option.isNone(outcome.success)) return { ok: false, message: "Devin CLI のモデル一覧が時間内に返りませんでした。devin auth status で認証と接続を確認してください" };
  const { stdout, stderr, code } = outcome.success.value;
  if (code === 0) return { ok: true, stdout };
  const detail = safeDetail(`${stderr}\n${stdout}`);
  if (isAuthFailure(detail)) return { ok: false, message: "Devin CLI にログインしていません。devin auth login でログインしてください" };
  return { ok: false, message: `Devin CLI のモデル一覧を取得できません（終了コード ${code}）。devin auth status と devin doctor で認証と設定を確認してください` };
});

export const probeDevinCli = Effect.fnUntraced(function* (
  binary: string = "devin",
): Effect.fn.Return<DevinCliProbe, never, ChildProcessSpawner.ChildProcessSpawner> {
  const result = yield* listDevinModelsJson(binary);
  return result.ok ? { ok: true } : result;
});

const classifyTurnFailure = (
  errorText: string,
  stderrTail: readonly string[],
  label: string,
): DiffUpdatePaused | DevinResultFailed => {
  const combined = [errorText, ...stderrTail].join("\n");
  if (isCliQuotaOrRateLimit(combined)) {
    return new DiffUpdatePaused({ reason: "Devin の利用上限", message: "Devin の利用上限" });
  }
  if (isAuthFailure(combined)) {
    return new DevinResultFailed({ message: `${label}に失敗: Devin CLI にログインしていません。devin auth login でログインしてください` });
  }
  return new DevinResultFailed({ message: `${label}に失敗しました。devin auth status と devin doctor で認証と設定を確認してください` });
};

const InitializeResult = Schema.Struct({ protocolVersion: Schema.Finite });
const NewSessionResult = Schema.Struct({ sessionId: Schema.NonEmptyString });
const PromptUsage = Schema.Struct({
  inputTokens: Schema.optionalKey(Schema.NullOr(Schema.Finite)),
  outputTokens: Schema.optionalKey(Schema.NullOr(Schema.Finite)),
  cachedWriteTokens: Schema.optionalKey(Schema.NullOr(Schema.Finite)),
  cachedReadTokens: Schema.optionalKey(Schema.NullOr(Schema.Finite)),
});
const PromptResult = Schema.Struct({
  stopReason: Schema.String,
  usage: Schema.optionalKey(Schema.NullOr(PromptUsage)),
});

const nonNegativeInt = (value: number | null | undefined): number | undefined =>
  typeof value === "number" && Number.isFinite(value) ? Math.max(0, Math.trunc(value)) : undefined;

// ACP の inputTokens は cache read/write を含む。内訳が無い応答は input に総入力を残し、cache は未計測にする。
const usageOf = (usage: typeof PromptUsage.Type | null | undefined, model: string): DiffUsage | undefined => {
  const inputTokens = nonNegativeInt(usage?.inputTokens);
  const output = nonNegativeInt(usage?.outputTokens);
  const cacheWrite = nonNegativeInt(usage?.cachedWriteTokens);
  const cacheRead = nonNegativeInt(usage?.cachedReadTokens);
  if (inputTokens === undefined || output === undefined) return undefined;
  if (cacheWrite === undefined || cacheRead === undefined) return { input: inputTokens, output, model };
  const cached = cacheWrite + cacheRead;
  if (cached > inputTokens) return { input: inputTokens, output, model };
  return { input: inputTokens - cached, cacheWrite, cacheRead, output, model };
};

const decodeRpcResult = <A>(schema: Schema.Decoder<A>, value: unknown, label: string) =>
  Schema.decodeUnknownEffect(schema)(value).pipe(
    Effect.mapError((e) => new DevinOutputInvalid({ message: `${label}の応答が不正: ${e.message}`, issue: e.issue })),
  );

const sendRequest = Effect.fnUntraced(function* (
  proc: OpenProcess,
  method: string,
  params: unknown,
): Effect.fn.Return<ResponseId, DevinQueryFailed> {
  const id = yield* Ref.updateAndGet(proc.nextId, (n) => n + 1);
  const offered = yield* Queue.offer(proc.input, encodeMessage({ jsonrpc: "2.0", id, method, params }));
  if (!offered) return yield* new DevinQueryFailed({ message: "Devin CLI の標準入力が閉じています", cause: "stdin closed" });
  return id;
});

const notify = (proc: OpenProcess, method: string, params: unknown) =>
  Queue.offer(proc.input, encodeMessage({ jsonrpc: "2.0", method, params })).pipe(Effect.asVoid);

const rejectAgentRequest = (proc: OpenProcess, id: ResponseId) =>
  Queue.offer(proc.input, encodeMessage({
    jsonrpc: "2.0",
    id,
    error: { code: -32601, message: "live-mindmap does not provide client capabilities" },
  })).pipe(Effect.asVoid);

type AwaitResponseFailure = DevinQueryFailed | DevinResultFailed | DevinOutputInvalid | DiffUpdatePaused;

const closedResponseFailure = Effect.fnUntraced(function* (
  proc: OpenProcess,
  label: string,
): Effect.fn.Return<never, AwaitResponseFailure> {
  const exit = yield* waitExitInfo(proc.exitInfo);
  const quota = cliQuotaPause([exit.reason, ...(yield* proc.stderrTail)].join("\n"), "Devin の利用上限");
  if (quota !== undefined) return yield* quota;
  return yield* new DevinQueryFailed({
    message: `${label}の結果を受け取る前に Devin CLI が終了しました (${exit.reason})`,
    cause: exit.reason,
  });
});

const responseOutcome = Effect.fnUntraced(function* (
  proc: OpenProcess,
  line: ParsedLine,
  id: ResponseId,
  label: string,
  onNotification: (params: unknown) => Effect.Effect<void>,
): Effect.fn.Return<Option.Option<unknown>, AwaitResponseFailure> {
  if (line.type === "malformed") {
    return yield* new DevinOutputInvalid({ message: `${label}のストリーム出力が不正: ${line.reason}`, issue: line.reason });
  }
  if (line.type === "notification") {
    if (line.method === "session/update" && isObject(line.params) && line.params.sessionId === proc.sessionId) {
      yield* onNotification(line.params);
    }
    return Option.none();
  }
  if (line.type === "request") {
    yield* rejectAgentRequest(proc, line.id);
    return Option.none();
  }
  if (line.type !== "response" || line.id !== id) return Option.none();
  if (line.error !== undefined) {
    const detail = line.error.data === undefined ? "" : JSON.stringify(line.error.data);
    return yield* classifyTurnFailure([line.error.message, detail].join("\n"), yield* proc.stderrTail, label);
  }
  return Option.some(line.result);
});

const awaitResponse = Effect.fnUntraced(function* (
  proc: OpenProcess,
  id: ResponseId,
  label: string,
  timeout: Duration.Duration,
  onNotification: (params: unknown) => Effect.Effect<void> = () => Effect.void,
): Effect.fn.Return<unknown, DevinQueryFailed | DevinResultFailed | DevinOutputInvalid | DiffUpdatePaused> {
  const wait = Effect.gen(function* () {
    for (;;) {
      const taken = yield* Effect.result(Queue.take(proc.events));
      if (Result.isFailure(taken)) return yield* closedResponseFailure(proc, label);
      const outcome = yield* responseOutcome(proc, taken.success, id, label, onNotification);
      if (Option.isSome(outcome)) return outcome.value;
    }
  });
  const timed = yield* wait.pipe(Effect.timeoutOption(timeout));
  if (Option.isNone(timed)) {
    yield* notify(proc, "session/cancel", { sessionId: proc.sessionId }).pipe(Effect.ignore({ log: "Debug", message: "タイムアウトした Devin ターンの取消通知を送れない" }));
    return yield* new DevinQueryFailed({ message: `${label}がタイムアウトしました`, cause: "turn timeout" });
  }
  return timed.value;
});

const deleteSessionBestEffort = (proc: OpenProcess): Effect.Effect<void> =>
  Effect.gen(function* () {
    if (proc.sessionId.length === 0 || (yield* proc.isExited)) return;
    const id = yield* sendRequest(proc, "session/delete", { sessionId: proc.sessionId });
    yield* awaitResponse(proc, id, "Devin セッションの削除", Duration.seconds(5));
  }).pipe(Effect.ignore({ log: "Debug", message: "Devin セッションの削除を送れない" }));

const acquireProcess = Effect.fnUntraced(function* (
  spawner: ChildProcessSpawner.ChildProcessSpawner["Service"],
  binary: string,
  model: DevinModel,
  parentScope: Scope.Scope,
): Effect.fn.Return<OpenProcess, UpdaterUnavailable> {
  const proc = yield* spawnLineProcess({
    spawner,
    parentScope,
    prepare: (scope) => Effect.gen(function* () {
      const workspace = yield* Effect.try({
        try: makeIsolatedWorkspace,
        catch: (error) => new UpdaterUnavailable({ message: `Devin CLI の隔離設定を作れません: ${safeDetail(error instanceof Error ? error.message : String(error))}` }),
      });
      yield* Scope.addFinalizer(scope, Effect.sync(() => rmSync(workspace.directory, { recursive: true, force: true })));
      return workspace;
    }),
    command: (workspace) => ChildProcess.make(binary, buildAcpArgs(model, workspace.configPath), {
      cwd: workspace.directory,
      env: workspace.env,
      extendEnv: true,
      stdin: "pipe",
      forceKillAfter: 5_000,
    }),
    parseLine: parseStdoutLine,
    label: "Devin CLI",
    notFoundMessage: `Devin CLI (${binary}) が見つかりません。Devin CLI を導入し、devin auth login でログインしてください`,
  });

  const nextId = yield* Ref.make(0);
  const starting: OpenProcess = {
    ...proc,
    nextId,
    model: model.model,
    sessionId: "",
    calls: 0,
  };

  const startup = Effect.gen(function* () {
    const initId = yield* sendRequest(starting, "initialize", {
      protocolVersion: 1,
      clientCapabilities: {},
      clientInfo: { name: "live-mindmap", version: "1" },
    });
    const initResult = yield* awaitResponse(starting, initId, "Devin CLI の初期化", INIT_TIMEOUT);
    yield* decodeRpcResult(InitializeResult, initResult, "Devin CLI の初期化");

    const sessionIdRequest = yield* sendRequest(starting, "session/new", { cwd: proc.prepared.directory, mcpServers: [] });
    const sessionResult = yield* awaitResponse(starting, sessionIdRequest, "Devin セッションの開始", INIT_TIMEOUT);
    const session = yield* decodeRpcResult(NewSessionResult, sessionResult, "Devin セッションの開始");
    const opened = { ...starting, sessionId: session.sessionId };
    yield* Scope.addFinalizer(proc.scope, deleteSessionBestEffort(opened));
    const modeId = yield* sendRequest(opened, "session/set_mode", { sessionId: session.sessionId, modeId: "ask" });
    yield* awaitResponse(opened, modeId, "Devin の Ask モードへの切り替え", INIT_TIMEOUT);
    return opened;
  }).pipe(Effect.mapError((error) => new UpdaterUnavailable({ message: error.message })));

  return yield* startup.pipe(Effect.onExit((exit) =>
    Exit.isSuccess(exit) ? Effect.void : Scope.close(proc.scope, Exit.void),
  ));
});

const textFromNotification = (params: unknown): string | undefined => {
  if (!isObject(params) || !isObject(params.update)) return undefined;
  const update = params.update;
  if (update.sessionUpdate !== "agent_message_chunk" || !isObject(update.content)) return undefined;
  return update.content.type === "text" && typeof update.content.text === "string" ? update.content.text : undefined;
};

const promptOnce = Effect.fnUntraced(function* (
  proc: OpenProcess,
  prompt: string,
  label: string,
): Effect.fn.Return<{ readonly text: string; readonly stopReason: string; readonly usage?: DiffUsage }, DevinQueryFailed | DevinResultFailed | DevinOutputInvalid | DiffUpdatePaused> {
  const chunks: string[] = [];
  const id = yield* sendRequest(proc, "session/prompt", {
    sessionId: proc.sessionId,
    prompt: [{ type: "text", text: prompt }],
  });
  const raw = yield* awaitResponse(proc, id, label, TURN_TIMEOUT, (params) => Effect.sync(() => {
    const text = textFromNotification(params);
    if (text !== undefined) chunks.push(text);
  })).pipe(
    Effect.onInterrupt(() => notify(proc, "session/cancel", { sessionId: proc.sessionId }).pipe(
      Effect.ignore({ log: "Debug", message: "中断した Devin ターンの取消通知を送れない" }),
    )),
  );
  const result = yield* decodeRpcResult(PromptResult, raw, label);
  if (result.stopReason !== "end_turn") {
    const reason = ["max_tokens", "max_turn_requests", "refusal", "cancelled"].includes(result.stopReason)
      ? result.stopReason
      : "不明な終了理由";
    return yield* new DevinResultFailed({ message: `${label}が完了しませんでした: ${reason}` });
  }
  const usage = usageOf(result.usage, proc.model);
  return { text: chunks.join(""), stopReason: result.stopReason, ...(usage === undefined ? {} : { usage }) };
});

export const prepareDevin: (
  model: DevinModel,
) => Effect.Effect<
  Layer.Layer<DiffUpdater, UpdaterUnavailable>,
  UpdaterUnavailable,
  ChildProcessSpawner.ChildProcessSpawner | Scope.Scope
> = Effect.fnUntraced(function* (model) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const binary = yield* DevinBinary;
  const probe = yield* probeDevinCli(binary).pipe(Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner));
  if (!probe.ok) return yield* new UpdaterUnavailable({ message: probe.message });

  return yield* persistentCliLayerEffect({
    acquire: (scope) => acquireProcess(spawner, binary, model, scope),
    acquireError: (error) => new DevinQueryFailed({ message: error.message, cause: error }),
    ...(model.stateless === true ? { renewEveryCall: true } : {}),
    run: ({ proc, input, prompt }) => Effect.gen(function* () {
      const result = yield* promptOnce(proc, prompt, "差分更新");
      const decoded = yield* decodeTextPayload(Boolean(input.criteria?.length) ? DiffOperations : PlainDiffOperations, result.text, "差分更新");
      return result.usage === undefined ? decoded : { ...decoded, usage: result.usage };
    }),
    service: ({ update, closed }) => Effect.gen(function* () {

      const askOnce = Effect.fn("devin.askOnce")(function* <A>(
        prompt: string,
        label: string,
        decode: (text: string) => Effect.Effect<A, DevinOutputInvalid>,
      ): Effect.fn.Return<{ readonly value: A; readonly usage?: DiffUsage }, DevinQueryFailed | DevinResultFailed | DevinOutputInvalid | DiffUpdatePaused, Scope.Scope> {
        const scope = yield* Scope.Scope;
        const proc = yield* acquireProcess(spawner, binary, model, scope).pipe(
          Effect.mapError((error) => new DevinQueryFailed({ message: error.message, cause: error })),
        );
        const result = yield* promptOnce(proc, prompt, label);
        const value = yield* decode(result.text);
        return { value, ...(result.usage === undefined ? {} : { usage: result.usage }) };
      });

      const katakana = Effect.fn("DiffUpdater.katakana")(function* (words: ReadonlyArray<string>): Effect.fn.Return<KatakanaAnswers, DevinQueryFailed | DevinResultFailed | DevinOutputInvalid | DiffUpdatePaused> {
        if (yield* Ref.get(closed)) return yield* Effect.die(new Error("差分更新の updater は閉じています"));
        if (words.length === 0) return [];
        const result = yield* Effect.scoped(
          askOnce(buildKatakanaTurnPrompt(words), "読みの取得", (text) =>
            decodeTextPayload(KatakanaOutput, text, "読みの取得").pipe(Effect.map(toAnswers)),
          ),
        );
        return result.usage === undefined ? [...result.value] : Object.assign([...result.value], { usage: result.usage });
      });

      const reframe = Effect.fn("DiffUpdater.reframe")(function* (input: ReframeInput): Effect.fn.Return<ReframeResult, DevinQueryFailed | DevinResultFailed | DevinOutputInvalid | DiffUpdatePaused> {
        if (yield* Ref.get(closed)) return yield* Effect.die(new Error("差分更新の updater は閉じています"));
        const result = yield* Effect.scoped(
          askOnce(buildReframeTurnPrompt(input), "マップのまとめ直し", (text) => decodeTextPayload(ReframeResult, text, "マップのまとめ直し")),
        );
        return result.value;
      });

      const summarize = Effect.fn("DiffUpdater.summarize")(function* (input: MeetingSummaryInput): Effect.fn.Return<MeetingSummaryResult, DevinQueryFailed | DevinResultFailed | DevinOutputInvalid | DiffUpdatePaused> {
        if (yield* Ref.get(closed)) return yield* Effect.die(new Error("差分更新の updater は閉じています"));
        const result = yield* Effect.scoped(
          askOnce(buildSummaryTurnPrompt(input), "会議の要約", (text) => decodeTextPayload(MeetingSummary, text, "会議の要約", normalizeMeetingSummaryOutput)),
        );
        return result.usage === undefined ? result.value : { ...result.value, usage: result.usage };
      });

      const summarizeVisual = Effect.fn("DiffUpdater.summarizeVisual")(function* (input: MeetingSummaryVisualInput): Effect.fn.Return<MeetingSummaryVisualResult, DevinQueryFailed | DevinResultFailed | DevinOutputInvalid | DiffUpdatePaused> {
        if (yield* Ref.get(closed)) return yield* Effect.die(new Error("差分更新の updater は閉じています"));
        const result = yield* Effect.scoped(
          askOnce(buildSummaryVisualTurnPrompt(input), "会議の要約図", (text) => decodeTextPayload(MeetingSummaryVisual, text, "会議の要約図")),
        );
        return result.usage === undefined ? result.value : { ...result.value, usage: result.usage };
      });

      return DiffUpdater.of({ update, katakana, reframe, summarize, summarizeVisual });
    }),
  });
});

export const askDevinOnce = Effect.fnUntraced(function* (
  model: DevinModel,
  prompt: string,
  label: string,
): Effect.fn.Return<string, DevinQueryFailed | DevinResultFailed | DevinOutputInvalid | DiffUpdatePaused, ChildProcessSpawner.ChildProcessSpawner> {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const binary = yield* DevinBinary;
  return yield* Effect.scopedWith((scope) =>
    acquireProcess(spawner, binary, model, scope).pipe(
      Effect.mapError((error) => new DevinQueryFailed({ message: error.message, cause: error })),
      Effect.flatMap((proc) => promptOnce(proc, prompt, label)),
      Effect.map((result) => result.text),
    ),
  );
});
