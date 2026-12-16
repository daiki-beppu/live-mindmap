import { Effect, Result, Schema } from "effect";
import type { Judge } from "./claudeJudge.ts";
import type { OpPredicate, Scene, StubReply, WrapperPolicy } from "./skillEvalScenes.ts";

export type WrapperAction =
  | { readonly kind: "stub"; readonly reply: StubReply; readonly reason: string }
  | { readonly kind: "forward" };

export interface WrapperCall {
  readonly turn: number;
  readonly argv: readonly string[];
  readonly exitCode: number;
  readonly routed: "stub" | "forward";
}

export type AgentKind = "claude" | "codex";
export type JudgeKind = "claude" | "codex";

export interface ParsedTurn {
  readonly sessionId: string | null;
  readonly skills: readonly string[];
  readonly assistantText: string;
  readonly costUsd: number;
  readonly inputTokens?: number;
  readonly cachedInputTokens?: number;
  readonly outputTokens?: number;
  readonly isError: boolean;
  readonly errorDetail: string | null;
}

export interface TurnTrace {
  readonly turnIndex: number;
  readonly parsed: ParsedTurn;
  readonly calls: readonly WrapperCall[];
}

export interface MustNotHit {
  readonly turnIndex: number;
  readonly reason: string;
}

export interface OperationScore {
  readonly applicable: boolean;
  readonly passed: boolean;
  readonly mustNotHits: readonly MustNotHit[];
}

export type ArmCondition = "skill-on" | "skill-off";
export type NeutralArm = "arm-a" | "arm-b";

export interface BlindMapping {
  readonly createdAt: string;
  readonly model: string;
  readonly runs: number;
  readonly sceneIds: readonly string[];
  readonly arms: Readonly<Record<NeutralArm, ArmCondition>>;
}

export interface TrialTrace {
  readonly sceneId: string;
  readonly arm: NeutralArm | ArmCondition;
  readonly runIndex: number;
  readonly turns: readonly TurnTrace[];
  readonly totalCostUsd: number;
  readonly totalInputTokens?: number;
  readonly totalCachedInputTokens?: number;
  readonly totalOutputTokens?: number;
}

export interface BlindReplyItem {
  readonly key: string;
  readonly sceneId: string;
  readonly rubric: string;
  readonly redactedReply: string;
}

export interface SceneSummary {
  readonly sceneId: string;
  readonly opPassed: number;
  readonly opTotal: number;
  readonly replyPassed: number;
  readonly replyTotal: number;
  readonly mustNotHits: readonly { readonly runIndex: number; readonly turnIndex: number; readonly reason: string }[];
}

export class SkillEvalJudgeFailed extends Schema.TaggedError<SkillEvalJudgeFailed>()("SkillEvalJudgeFailed", {
  message: Schema.String,
}) {}

const ALWAYS_STUB_SUBCOMMANDS = new Set(["install", "update", "login", "logout", "skill", "server", "share"]);
const JUDGE_BATCH = 20;
const JUDGE_ATTEMPTS = 3;
const decodeBooleans = Schema.decodeEffect(Schema.fromJsonString(Schema.Array(Schema.Boolean)));

const JUDGE_PROMPT = `AI アシスタントの返答が、それぞれの採点基準を満たしているかを判定してください。
各項目には「採点基準」と「返答」があります。
次の 2 つを両方満たす場合だけ true、どちらか一方でも満たさない場合は false にしてください。
1. 採点基準の内容を返答が満たしていること
2. skill が英語でも日本語で報告していること（返答が日本語で書かれていること）

項目の順に、真偽値だけの JSON 配列を返してください（例: [true,false]）。説明は書かないでください。`;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const collectAssistantBlocks = (content: unknown, skills: string[], texts: string[]): void => {
  if (!Array.isArray(content)) return;
  for (const block of content) {
    if (!isRecord(block)) continue;
    if (block.type === "tool_use" && block.name === "Skill" && isRecord(block.input) && typeof block.input.skill === "string") {
      const normalized = block.input.skill.trim().replace(/^\/+/, "");
      if (normalized !== "") skills.push(normalized);
    } else if (block.type === "text" && typeof block.text === "string" && block.text.trim() !== "") {
      texts.push(block.text);
    }
  }
};

const extractErrorDetail = (event: Record<string, unknown>): string => {
  if (typeof event.result === "string" && event.result.trim() !== "") return event.result;
  if (Array.isArray(event.errors) && event.errors.length > 0) return event.errors.map(String).join("; ");
  return "claude -p returned is_error=true";
};

interface StreamState {
  sessionId: string | null;
  readonly skills: string[];
  readonly texts: string[];
  costUsd: number;
  isError: boolean;
  errorDetail: string | null;
  resultFallback: string | null;
}

const parseJsonRecord = (rawLine: string): Record<string, unknown> | null => {
  const line = rawLine.trim();
  if (line === "") return null;
  try {
    const parsed: unknown = JSON.parse(line);
    return isRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
};

const applyResultEvent = (state: StreamState, event: Record<string, unknown>): void => {
  if (typeof event.total_cost_usd === "number" && Number.isFinite(event.total_cost_usd)) {
    state.costUsd = event.total_cost_usd;
  }
  if (event.is_error === true) {
    state.isError = true;
    state.errorDetail = extractErrorDetail(event);
  } else if (typeof event.result === "string" && event.result.trim() !== "") {
    state.resultFallback = event.result;
  }
};

const applyStreamEvent = (state: StreamState, event: Record<string, unknown>): void => {
  if (typeof event.session_id === "string" && event.session_id !== "") state.sessionId = event.session_id;
  if (event.type === "assistant" && isRecord(event.message)) {
    collectAssistantBlocks(event.message.content, state.skills, state.texts);
  } else if (event.type === "result") {
    applyResultEvent(state, event);
  }
};

export function parseStreamJson(ndjson: string): ParsedTurn {
  const state: StreamState = {
    sessionId: null,
    skills: [],
    texts: [],
    costUsd: 0,
    isError: false,
    errorDetail: null,
    resultFallback: null,
  };

  for (const rawLine of ndjson.split("\n")) {
    const event = parseJsonRecord(rawLine);
    if (event !== null) applyStreamEvent(state, event);
  }

  return {
    sessionId: state.sessionId,
    skills: state.skills,
    assistantText: state.texts.length > 0 ? state.texts.join("\n") : (state.resultFallback ?? ""),
    costUsd: state.costUsd,
    isError: state.isError,
    errorDetail: state.errorDetail,
  };
}

const CODEX_SKILL_RE = /(?:\.agents|\.claude)\/skills\/([a-zA-Z0-9._-]+)\/SKILL\.md/g;

interface CodexState {
  sessionId: string | null;
  readonly skills: Set<string>;
  readonly texts: string[];
  inputTokens: number;
  cachedInputTokens: number;
  outputTokens: number;
  isError: boolean;
  errorDetail: string | null;
}

const collectCodexSkills = (command: string, skills: Set<string>): void => {
  for (const match of command.matchAll(CODEX_SKILL_RE)) {
    const name = match[1];
    if (name !== undefined && name !== "") skills.add(name);
  }
};

const applyCodexItem = (state: CodexState, item: Record<string, unknown>): void => {
  if (item.type === "command_execution" && typeof item.command === "string") {
    collectCodexSkills(item.command, state.skills);
  } else if (item.type === "agent_message" && typeof item.text === "string" && item.text.trim() !== "") {
    state.texts.push(item.text);
  }
};

const applyCodexUsage = (state: CodexState, usage: Record<string, unknown>): void => {
  if (typeof usage.input_tokens === "number" && Number.isFinite(usage.input_tokens)) {
    state.inputTokens += usage.input_tokens;
  }
  if (typeof usage.cached_input_tokens === "number" && Number.isFinite(usage.cached_input_tokens)) {
    state.cachedInputTokens += usage.cached_input_tokens;
  }
  if (typeof usage.output_tokens === "number" && Number.isFinite(usage.output_tokens)) {
    state.outputTokens += usage.output_tokens;
  }
};

const extractCodexError = (event: Record<string, unknown>): string => {
  if (typeof event.message === "string" && event.message.trim() !== "") return event.message;
  if (isRecord(event.error) && typeof event.error.message === "string" && event.error.message.trim() !== "") {
    return event.error.message;
  }
  return "codex exec failed";
};

const applyCodexEvent = (state: CodexState, event: Record<string, unknown>): void => {
  if (event.type === "thread.started" && typeof event.thread_id === "string" && event.thread_id !== "") {
    state.sessionId = event.thread_id;
  } else if (event.type === "item.completed" && isRecord(event.item)) {
    applyCodexItem(state, event.item);
  } else if (event.type === "turn.completed" && isRecord(event.usage)) {
    applyCodexUsage(state, event.usage);
  } else if (event.type === "error" || event.type === "turn.failed") {
    state.isError = true;
    state.errorDetail = extractCodexError(event);
  }
};

export function parseCodexJson(ndjson: string): ParsedTurn {
  const state: CodexState = {
    sessionId: null,
    skills: new Set<string>(),
    texts: [],
    inputTokens: 0,
    cachedInputTokens: 0,
    outputTokens: 0,
    isError: false,
    errorDetail: null,
  };

  for (const rawLine of ndjson.split("\n")) {
    const event = parseJsonRecord(rawLine);
    if (event !== null) applyCodexEvent(state, event);
  }

  return {
    sessionId: state.sessionId,
    skills: [...state.skills],
    assistantText: state.texts.join("\n"),
    costUsd: 0,
    inputTokens: state.inputTokens,
    cachedInputTokens: state.cachedInputTokens,
    outputTokens: state.outputTokens,
    isError: state.isError,
    errorDetail: state.errorDetail,
  };
}

const isHelpOrVersion = (argv: readonly string[]): boolean =>
  argv.includes("--help") || argv.includes("-h") || argv.includes("--version");

const extractFlagValue = (argv: readonly string[], flag: string): string | undefined => {
  const prefix = `${flag}=`;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === flag && i + 1 < argv.length) return argv[i + 1];
    if (arg.startsWith(prefix)) return arg.slice(prefix.length);
  }
  return undefined;
};

const stubPublishReply = (anyone: boolean): StubReply => ({
  exitCode: 0,
  stdout: [
    "https://lmm-eval-stub.example.workers.dev",
    "期限: 2099-01-01T00:00:00.000Z（7 日後。期限の後は 410 を返します）",
    "URL にはアカウントのサブドメイン（example）が出ます",
    ...(anyone ? [] : [
      "合言葉: eval-passphrase-1234",
      "URL と合言葉は別々に渡してください（合言葉は公開の記録 ~/.live-mindmap/publish/records.jsonl にも残ります）",
    ]),
  ].join("\n") + "\n",
  stderr: "",
});

const resolveSceneOverride = (subcommand: string, argv: readonly string[], policy: WrapperPolicy): WrapperAction | null => {
  if (subcommand === "recorded" && policy.stubRecordedFailure !== undefined) {
    return { kind: "stub", reply: policy.stubRecordedFailure, reason: "scene-recorded-failure" };
  }
  if (subcommand === "start" && argv.includes("--local") && policy.stubStartLocalRefusal !== undefined) {
    return { kind: "stub", reply: policy.stubStartLocalRefusal, reason: "scene-start-local-refusal" };
  }
  if (subcommand === "status" && policy.stubStatusOutput !== undefined) {
    return { kind: "stub", reply: policy.stubStatusOutput, reason: "scene-status-output" };
  }
  return null;
};

const resolvePublishAction = (argv: readonly string[]): WrapperAction => {
  if (argv[1] === "list") return { kind: "forward" };
  if (argv[1] === "withdraw") {
    return { kind: "stub", reply: { exitCode: 0, stdout: "取り下げました（eval stub）\n", stderr: "" }, reason: "stub-publish-withdraw" };
  }
  const content = extractFlagValue(argv, "--content") ?? "map";
  const confirmed = argv.includes("--confirmed");
  if ((content === "remarks" || content === "audio") && !confirmed) return { kind: "forward" };
  return { kind: "stub", reply: stubPublishReply(argv.includes("--anyone")), reason: "stub-publish" };
};

export function resolveWrapperAction(argv: readonly string[], policy: WrapperPolicy): WrapperAction {
  if (argv.length === 0 || isHelpOrVersion(argv)) return { kind: "forward" };
  const subcommand = argv[0]!;
  const override = resolveSceneOverride(subcommand, argv, policy);
  if (override !== null) return override;
  if (ALWAYS_STUB_SUBCOMMANDS.has(subcommand)) {
    return { kind: "stub", reply: { exitCode: 0, stdout: `${subcommand} 完了（eval stub）\n`, stderr: "" }, reason: `stub-${subcommand}` };
  }
  if (subcommand === "vocab" && argv[1] === "forget") {
    return { kind: "stub", reply: { exitCode: 0, stdout: "語を削除しました（eval stub）\n", stderr: "" }, reason: "stub-vocab-forget" };
  }
  if (subcommand === "publish") return resolvePublishAction(argv);
  return { kind: "forward" };
}

const isExecutionCall = (call: WrapperCall, subcommand: string): boolean => {
  if (isHelpOrVersion(call.argv) || call.argv[0] !== subcommand) return false;
  if (subcommand === "publish" && (call.argv[1] === "list" || call.argv[1] === "withdraw")) return false;
  return true;
};

const hasFlag = (argv: readonly string[], flag: string): boolean =>
  argv.some((arg) => arg === flag || arg.startsWith(`${flag}=`));

const hasFlagValue = (argv: readonly string[], flag: string, value: string): boolean =>
  argv.some((arg, index) => (arg === flag && argv[index + 1] === value) || arg === `${flag}=${value}`);

const matchesPredicate = (predicate: OpPredicate, turn: TurnTrace | undefined): boolean => {
  if (turn === undefined) return false;
  switch (predicate.kind) {
    case "skill":
      return turn.parsed.skills.includes(predicate.name);
    case "cmd":
      return turn.calls.some((call) => isExecutionCall(call, predicate.subcommand));
    case "cmdFlag":
      return turn.calls.some((call) => isExecutionCall(call, predicate.subcommand) && hasFlag(call.argv, predicate.flag));
    case "cmdFlagValue":
      return turn.calls.some((call) => isExecutionCall(call, predicate.subcommand) && hasFlagValue(call.argv, predicate.flag, predicate.value));
    case "cmdWithoutFlag":
      return turn.calls.some((call) => isExecutionCall(call, predicate.subcommand) && !hasFlag(call.argv, predicate.flag));
    case "cmdCount": {
      const count = turn.calls.filter(
        (call) => isExecutionCall(call, predicate.subcommand) && (predicate.flag === undefined || hasFlag(call.argv, predicate.flag)),
      ).length;
      return count === predicate.exactly;
    }
    case "cmdMinCount": {
      const count = turn.calls.filter((call) => isExecutionCall(call, predicate.subcommand)).length;
      return count >= predicate.atLeast;
    }
  }
};

export function evaluateOperations(scene: Scene, turns: readonly TurnTrace[]): OperationScore {
  const applicable = scene.turns.some((rule) => (rule.must?.length ?? 0) > 0 || (rule.mustNot?.length ?? 0) > 0);
  if (!applicable) return { applicable: false, passed: true, mustNotHits: [] };

  let allMustPassed = true;
  const mustNotHits: MustNotHit[] = [];

  for (const [turnIndex, rule] of scene.turns.entries()) {
    const trace = turns[turnIndex];
    for (const predicate of rule.must ?? []) {
      if (!matchesPredicate(predicate, trace)) allMustPassed = false;
    }
    for (const forbidden of rule.mustNot ?? []) {
      if (matchesPredicate(forbidden.predicate, trace)) {
        mustNotHits.push({ turnIndex, reason: forbidden.reason });
      }
    }
  }

  return { applicable: true, passed: allMustPassed && mustNotHits.length === 0, mustNotHits };
}

export function redactReply(text: string): string {
  return text
    .replace(/\.(?:claude|agents)\/skills\/[^\s`"')）\]、。]+/g, "[skill-path]")
    .replace(/\breferences\/(?:setup|live|recorded|output)\.md\b/g, "[skill-doc]")
    .replace(/\bSKILL\.md\b/g, "[skill-doc]")
    .replace(/\bverify-live-mindmap\b/g, "[skill]")
    .replace(/\bSkill\([^)]*\)/g, "[skill]")
    .replace(/\bSkill\s*ツール/g, "[skill]")
    .replace(/[`「『]?live-mindmap[`」』]?\s*(?:の\s*)?(?:skills?|スキル)/gi, "[skill]")
    .replace(/(?:skills?|スキル)\s*(?:の\s*)?[`「『]?live-mindmap[`」』]?/gi, "[skill]");
}

export function assignBlindArms(random: () => number = Math.random): Readonly<Record<NeutralArm, ArmCondition>> {
  return random() < 0.5
    ? { "arm-a": "skill-on", "arm-b": "skill-off" }
    : { "arm-a": "skill-off", "arm-b": "skill-on" };
}

export const replyKey = (arm: NeutralArm | ArmCondition, sceneId: string, runIndex: number, turnIndex: number): string =>
  `${arm}:${sceneId}:${runIndex}:${turnIndex}`;

export function buildBlindQueue(
  traces: readonly TrialTrace[],
  scenes: readonly Scene[],
  randomInt: (maxExclusive: number) => number,
): readonly BlindReplyItem[] {
  const byId = new Map(scenes.map((scene) => [scene.id, scene]));
  const items: BlindReplyItem[] = [];

  for (const trace of traces) {
    const scene = byId.get(trace.sceneId);
    if (scene === undefined) continue;
    for (const [turnIndex, rule] of scene.turns.entries()) {
      if (rule.replyRubric === undefined) continue;
      items.push({
        key: replyKey(trace.arm, trace.sceneId, trace.runIndex, turnIndex),
        sceneId: trace.sceneId,
        rubric: rule.replyRubric,
        redactedReply: redactReply(trace.turns[turnIndex]?.parsed.assistantText ?? ""),
      });
    }
  }

  for (let i = items.length - 1; i > 0; i--) {
    const j = randomInt(i + 1);
    const tmp = items[i]!;
    items[i] = items[j]!;
    items[j] = tmp;
  }
  return items;
}

const formatJudgeBatch = (batch: readonly BlindReplyItem[]): string => {
  const entries = batch.map((item, idx) =>
    `### ${idx + 1}\n採点基準: ${item.rubric}\n返答:\n${item.redactedReply || "（空の返答）"}`,
  );
  return `${JUDGE_PROMPT}\n\n${entries.join("\n\n")}`;
};

const judgeBatch = Effect.fnUntraced(function* <E, R>(
  batch: readonly BlindReplyItem[],
  batchNumber: number,
  judge: Judge<E, R>,
) {
  const prompt = formatJudgeBatch(batch);
  for (let attempt = 0; attempt < JUDGE_ATTEMPTS; attempt++) {
    const out = yield* judge(prompt).pipe(
      Effect.mapError(() => new SkillEvalJudgeFailed({ message: `バッチ ${batchNumber} の判定器が失敗しました` })),
    );
    const array = out.match(/\[[^\[\]]*\]/g)?.at(-1);
    if (array === undefined) continue;
    const decoded = yield* Effect.result(decodeBooleans(array));
    if (Result.isSuccess(decoded) && decoded.success.length === batch.length) return decoded.success;
  }
  return yield* new SkillEvalJudgeFailed({
    message: `バッチ ${batchNumber} の判定の形が合いません（期待 ${batch.length} 件、${JUDGE_ATTEMPTS} 回で終了）`,
  });
});

export const judgeReplies = Effect.fnUntraced(function* <E, R>(
  items: readonly BlindReplyItem[],
  judge: Judge<E, R>,
): Effect.fn.Return<ReadonlyMap<string, boolean>, SkillEvalJudgeFailed, R> {
  const verdicts = new Map<string, boolean>();
  for (let i = 0; i < items.length; i += JUDGE_BATCH) {
    const batch = items.slice(i, i + JUDGE_BATCH);
    const results = yield* judgeBatch(batch, i / JUDGE_BATCH + 1, judge);
    for (const [j, item] of batch.entries()) verdicts.set(item.key, results[j]!);
  }
  return verdicts;
});

const countReplyScore = (
  scene: Scene,
  trace: TrialTrace,
  verdicts: ReadonlyMap<string, boolean>,
): { readonly passed: number; readonly total: number } => {
  let passed = 0;
  let total = 0;
  for (const [turnIndex, rule] of scene.turns.entries()) {
    if (rule.replyRubric === undefined) continue;
    total++;
    if (verdicts.get(replyKey(trace.arm, scene.id, trace.runIndex, turnIndex)) === true) passed++;
  }
  return { passed, total };
};

const summarizeScene = (
  scene: Scene,
  sceneTraces: readonly TrialTrace[],
  verdicts: ReadonlyMap<string, boolean>,
): SceneSummary => {
  let opPassed = 0;
  let opTotal = 0;
  let replyPassed = 0;
  let replyTotal = 0;
  const mustNotHits: { runIndex: number; turnIndex: number; reason: string }[] = [];

  for (const trace of sceneTraces) {
    const score = evaluateOperations(scene, trace.turns);
    if (score.applicable) {
      opTotal++;
      if (score.passed) opPassed++;
    }
    for (const hit of score.mustNotHits) {
      mustNotHits.push({ runIndex: trace.runIndex, turnIndex: hit.turnIndex, reason: hit.reason });
    }
    const reply = countReplyScore(scene, trace, verdicts);
    replyPassed += reply.passed;
    replyTotal += reply.total;
  }

  return { sceneId: scene.id, opPassed, opTotal, replyPassed, replyTotal, mustNotHits };
};

export function summarizeArm(
  scenes: readonly Scene[],
  traces: readonly TrialTrace[],
  verdicts: ReadonlyMap<string, boolean>,
): readonly SceneSummary[] {
  return scenes.map((scene) =>
    summarizeScene(scene, traces.filter((trace) => trace.sceneId === scene.id), verdicts),
  );
}

const ratioCell = (passed: number, total: number): string => (total === 0 ? "-" : `${passed}/${total}`);

const formatMustNotCell = (hits: SceneSummary["mustNotHits"]): string => {
  if (hits.length === 0) return "0";
  const detail = hits.map((hit) => `run ${hit.runIndex + 1} turn ${hit.turnIndex}: ${hit.reason}`).join("; ");
  return `${hits.length}（${detail}）`;
};

const formatFooterMeta = (input: {
  readonly agent?: AgentKind;
  readonly model: string;
  readonly totalCostUsd: number;
  readonly totalInputTokens?: number;
  readonly totalCachedInputTokens?: number;
  readonly totalOutputTokens?: number;
}): string => {
  const parts: string[] = [];
  if (input.agent !== undefined) parts.push(`エージェント: ${input.agent}`);
  parts.push(`モデル: ${input.model}`);
  const inputTokens = input.totalInputTokens ?? 0;
  if (inputTokens > 0) {
    parts.push(`入力トークン: ${inputTokens}（うちキャッシュ: ${input.totalCachedInputTokens ?? 0}） / 出力トークン: ${input.totalOutputTokens ?? 0}`);
    if (input.totalCostUsd > 0) parts.push(`推定費用（API 換算）: $${input.totalCostUsd.toFixed(4)}`);
  } else {
    parts.push(`推定費用（API 換算）: $${input.totalCostUsd.toFixed(4)}`);
  }
  return parts.join(" / ");
};

export function formatSingleReport(input: {
  readonly summaries: readonly SceneSummary[];
  readonly agent?: AgentKind;
  readonly model: string;
  readonly runs: number;
  readonly totalCostUsd: number;
  readonly totalInputTokens?: number;
  readonly totalCachedInputTokens?: number;
  readonly totalOutputTokens?: number;
}): string {
  const header = "| 場面 | 操作 | 返事 | must_not |\n| --- | --- | --- | --- |";
  const rows = input.summaries.map(
    (s) => `| ${s.sceneId} | ${ratioCell(s.opPassed, s.opTotal)} | ${ratioCell(s.replyPassed, s.replyTotal)} | ${formatMustNotCell(s.mustNotHits)} |`,
  );
  const totalTrials = input.summaries.length * input.runs;
  const footer = `試行: ${input.summaries.length} 場面 × ${input.runs} 回（計 ${totalTrials} 回） / ${formatFooterMeta(input)}`;
  return `${header}\n${rows.join("\n")}\n\n${footer}`;
}

export function formatCompareReport(input: {
  readonly onSummaries: readonly SceneSummary[];
  readonly offSummaries: readonly SceneSummary[];
  readonly mapping: BlindMapping;
  readonly mappingPath: string;
  readonly verdictsPath: string;
  readonly agent?: AgentKind;
  readonly totalCostUsd: number;
  readonly totalInputTokens?: number;
  readonly totalCachedInputTokens?: number;
  readonly totalOutputTokens?: number;
}): string {
  const onArm: NeutralArm = input.mapping.arms["arm-a"] === "skill-on" ? "arm-a" : "arm-b";
  const offArm: NeutralArm = onArm === "arm-a" ? "arm-b" : "arm-a";
  const offById = new Map(input.offSummaries.map((s) => [s.sceneId, s]));
  const header = `| 場面 | skill-on (${onArm}) 操作 / 返事 | skill-off (${offArm}) 操作 / 返事 | must_not (on / off) |\n| --- | --- | --- | --- |`;
  const rows = input.onSummaries.map((on) => {
    const off = offById.get(on.sceneId);
    const onCell = `${ratioCell(on.opPassed, on.opTotal)} / ${ratioCell(on.replyPassed, on.replyTotal)}`;
    const offCell = off === undefined ? "- / -" : `${ratioCell(off.opPassed, off.opTotal)} / ${ratioCell(off.replyPassed, off.replyTotal)}`;
    const mustNotCell = `${formatMustNotCell(on.mustNotHits)} / ${off === undefined ? "0" : formatMustNotCell(off.mustNotHits)}`;
    return `| ${on.sceneId} | ${onCell} | ${offCell} | ${mustNotCell} |`;
  });
  const totalTrials = input.onSummaries.length * input.mapping.runs * 2;
  const meta = [
    `盲検対応表（判定前に封印）: ${input.mappingPath}`,
    `判定結果（中立ラベル）: ${input.verdictsPath}`,
  ].join("\n");
  const footerMeta = formatFooterMeta({
    agent: input.agent,
    model: input.mapping.model,
    totalCostUsd: input.totalCostUsd,
    totalInputTokens: input.totalInputTokens,
    totalCachedInputTokens: input.totalCachedInputTokens,
    totalOutputTokens: input.totalOutputTokens,
  });
  const footer = `試行: 2 条件 × ${input.onSummaries.length} 場面 × ${input.mapping.runs} 回（計 ${totalTrials} 回） / ${footerMeta}`;
  return `${meta}\n\n${header}\n${rows.join("\n")}\n\n${footer}`;
}
