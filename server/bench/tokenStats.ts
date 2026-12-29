import { basename, join } from "node:path";
import { NodeRuntime } from "@effect/platform-node";
import { Effect } from "effect";
import { Argument, Command } from "effect/cli";
import { exitNaturally } from "../src/exitNaturally.ts";
import { describe } from "../src/truthFile.ts";
import { benchProgram, MissingSessionDir, readInputText, write } from "./entry.ts";
import { sessionDirs } from "./sessionStats.ts";

const CALL_TYPES = ["diff", "supplement", "katakana", "vocabulary-judge", "summary", "summary-visual"] as const;
type CallType = (typeof CALL_TYPES)[number];

type Usage = {
  readonly input: number;
  readonly cacheWrite?: number;
  readonly cacheRead?: number;
  readonly output: number;
  readonly model?: string;
};

type LogLine = {
  readonly type?: unknown;
  readonly usage?: unknown;
  readonly ops?: unknown;
  readonly error?: unknown;
  readonly input?: unknown;
  readonly judge?: unknown;
  readonly query?: unknown;
  readonly remark?: unknown;
  readonly image?: unknown;
  readonly model?: unknown;
  readonly call?: unknown;
  readonly start?: unknown;
  readonly at?: unknown;
  readonly processedRemarks?: unknown;
  readonly noopFiltered?: unknown;
};

export type CallStats = {
  calls: number;
  errors: number;
  usageCalls: number;
  cacheWriteCalls: number;
  cacheReadCalls: number;
  input: number;
  cacheWrite: number;
  cacheRead: number;
  output: number;
  noop: number;
  imageAttachments: number;
  callsWithImages: number;
};

export type TokenRow = CallStats & {
  readonly session: string;
  readonly route: string;
  readonly screen: "あり" | "なし";
  readonly callType: CallType;
  readonly model: string;
  readonly seconds: number;
};

export type SessionTokenStats = {
  readonly session: string;
  readonly route: string;
  readonly usageKind: string;
  readonly seconds: number;
  readonly remarks: number;
  readonly noopFiltered: number;
  readonly sentRemarks: number;
  readonly screenEvents: number;
  readonly screenImages: number;
  readonly queryRenewals: number | undefined;
  readonly reflectionCount: number;
  readonly reflectionP50: number | undefined;
  readonly reflectionP90: number | undefined;
  readonly rows: readonly TokenRow[];
};

const emptyStats = (): CallStats => ({
  calls: 0,
  errors: 0,
  usageCalls: 0,
  cacheWriteCalls: 0,
  cacheReadCalls: 0,
  input: 0,
  cacheWrite: 0,
  cacheRead: 0,
  output: 0,
  noop: 0,
  imageAttachments: 0,
  callsWithImages: 0,
});

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null;
const numberOf = (value: unknown): number | undefined => typeof value === "number" && Number.isFinite(value) ? value : undefined;
const stringOf = (value: unknown): string | undefined => typeof value === "string" && value.length > 0 ? value : undefined;

const usageOf = (value: unknown): Usage | undefined => {
  if (!isObject(value)) return undefined;
  const input = numberOf(value.input);
  const cacheWrite = numberOf(value.cacheWrite);
  const cacheRead = numberOf(value.cacheRead);
  const output = numberOf(value.output);
  if (input === undefined || output === undefined) return undefined;
  return {
    input,
    ...(cacheWrite === undefined ? {} : { cacheWrite }),
    ...(cacheRead === undefined ? {} : { cacheRead }),
    output,
    ...(stringOf(value.model) === undefined ? {} : { model: stringOf(value.model) }),
  };
};

export function parseTokenLog(text: string): LogLine[] {
  return text.split("\n").flatMap((line) => {
    if (line.trim() === "") return [];
    try {
      const parsed: unknown = JSON.parse(line);
      return isObject(parsed) ? [parsed] : [];
    } catch {
      return [];
    }
  });
}

const addUsage = (stats: CallStats, usage: Usage | undefined): void => {
  if (usage === undefined) return;
  stats.usageCalls += 1;
  stats.input += usage.input;
  if (usage.cacheWrite !== undefined) {
    stats.cacheWriteCalls += 1;
    stats.cacheWrite += usage.cacheWrite;
  }
  if (usage.cacheRead !== undefined) {
    stats.cacheReadCalls += 1;
    stats.cacheRead += usage.cacheRead;
  }
  stats.output += usage.output;
};

const modelRoute = (startModel: unknown): { route: string; model: string } => {
  if (!isObject(startModel)) return { route: "不明", model: "不明" };
  const route = stringOf(startModel.route) ?? "不明";
  const name = stringOf(startModel.name);
  const exact = stringOf(startModel.model);
  return { route: name === undefined || name === route ? route : `${route}/${name}`, model: exact ?? name ?? route };
};

const screensIn = (input: unknown): readonly unknown[] => {
  if (!isObject(input) || !Array.isArray(input.screens)) return [];
  return input.screens;
};

const generationOf = (query: unknown): number | undefined => {
  if (!isObject(query)) return undefined;
  return numberOf(query.generation);
};

type Accumulator = {
  readonly byKey: Map<string, { stats: CallStats; callType: CallType; model: string }>;
  readonly queryGenerations: Map<string, Set<number>>;
  readonly remarkAt: Map<string, number>;
  readonly reflectionDelays: number[];
  remarks: number;
  noopFiltered: number;
  readonly sentFresh: Set<string>;
  seconds: number;
  screenEvents: number;
  screenImages: number;
};

const callTypeOf = (event: LogLine): CallType | undefined => {
  if (event.type === "model-call") return CALL_TYPES.find((callType) => callType === event.call);
  return CALL_TYPES.find((callType) => callType === event.type);
};

const epochOf = (value: unknown): number | undefined => {
  if (typeof value !== "string") return undefined;
  const epoch = Date.parse(value);
  return Number.isFinite(epoch) ? epoch : undefined;
};

const countRemark = (acc: Accumulator, event: LogLine): void => {
  acc.remarks += 1;
  if (event.noopFiltered === true) acc.noopFiltered += 1;
  if (!isObject(event.remark)) return;
  acc.seconds = Math.max(acc.seconds, numberOf(event.remark.end) ?? 0);
  const id = stringOf(event.remark.id);
  const at = epochOf(event.at);
  if (id !== undefined && at !== undefined) acc.remarkAt.set(id, at);
};

const countScreen = (acc: Accumulator, event: LogLine): void => {
  acc.screenEvents += 1;
  acc.seconds = Math.max(acc.seconds, numberOf(event.start) ?? 0);
  if (typeof event.image === "string") acc.screenImages += 1;
};

const noopOps = (ops: unknown): boolean => Array.isArray(ops) && ops.every((op) => isObject(op) && op.op === "noop");

const imageScreens = (input: unknown): readonly unknown[] =>
  screensIn(input).filter((screen) => isObject(screen) && typeof screen.image === "string");

const addGeneration = (generations: Map<string, Set<number>>, model: string, query: unknown): void => {
  const generation = generationOf(query);
  if (generation === undefined) return;
  generations.set(model, new Set([...(generations.get(model) ?? []), generation]));
};

const countDiffDetails = (acc: Accumulator, stats: CallStats, event: LogLine, model: string): void => {
  if (isObject(event.input) && Array.isArray(event.input.fresh)) {
    for (const id of event.input.fresh) if (typeof id === "string") acc.sentFresh.add(id);
  }
  if (event.error === undefined && noopOps(event.ops)) stats.noop += 1;
  const images = imageScreens(event.input);
  stats.imageAttachments += images.length;
  if (images.length > 0) stats.callsWithImages += 1;
  addGeneration(acc.queryGenerations, model, event.query);
};

const countReflectionDelays = (acc: Accumulator, event: LogLine): void => {
  if (event.error !== undefined || !isObject(event.input) || !Array.isArray(event.input.fresh)) return;
  const reflectedAt = epochOf(event.at);
  if (reflectedAt === undefined) return;
  const fresh = event.input.fresh.filter((id): id is string => typeof id === "string");
  const processed = numberOf(event.processedRemarks);
  const count = processed === undefined ? fresh.length : Math.max(0, Math.min(fresh.length, Math.trunc(processed)));
  for (const id of fresh.slice(0, count)) {
    const receivedAt = acc.remarkAt.get(id);
    if (receivedAt !== undefined) acc.reflectionDelays.push((reflectedAt - receivedAt) / 1000);
  }
};

const modelOf = (event: LogLine, usage: Usage | undefined, fallback: string): string => {
  const judgeModel = isObject(event.judge) ? stringOf(event.judge.model) : undefined;
  return usage?.model ?? judgeModel ?? stringOf(event.model) ?? fallback;
};

const statsAt = (acc: Accumulator, callType: CallType, model: string): CallStats => {
  const key = `${callType}\0${model}`;
  const entry = acc.byKey.get(key) ?? { stats: emptyStats(), callType, model };
  acc.byKey.set(key, entry);
  return entry.stats;
};

const countCall = (acc: Accumulator, event: LogLine, callType: CallType, fallbackModel: string): void => {
  const usage = usageOf(event.usage);
  const model = modelOf(event, usage, fallbackModel);
  const stats = statsAt(acc, callType, model);
  stats.calls += 1;
  if (event.error !== undefined) stats.errors += 1;
  addUsage(stats, usage);
  if (callType === "diff") {
    countDiffDetails(acc, stats, event, model);
    countReflectionDelays(acc, event);
  }
};

const countEvent = (acc: Accumulator, event: LogLine, fallbackModel: string): void => {
  if (event.type === "remark") countRemark(acc, event);
  if (event.type === "screen") countScreen(acc, event);
  const callType = callTypeOf(event);
  if (callType !== undefined) countCall(acc, event, callType, fallbackModel);
};

const renewalCount = (generations: ReadonlyMap<string, Set<number>>): number | undefined =>
  generations.size === 0 ? undefined : [...generations.values()].reduce((sum, ids) => sum + Math.max(0, ids.size - 1), 0);

const percentileRank = (values: readonly number[], p: number): number | undefined => {
  if (values.length === 0) return undefined;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.max(0, Math.ceil(p * sorted.length) - 1)];
};

const rowsOf = (name: string, route: string, screen: "あり" | "なし", seconds: number, byKey: Accumulator["byKey"]): TokenRow[] =>
  [...byKey.values()]
    .sort((a, b) => a.callType.localeCompare(b.callType) || a.model.localeCompare(b.model))
    .map(({ stats, callType, model }): TokenRow => ({ session: name, route, screen, callType, model, seconds, ...stats }));

export function tokenStats(name: string, events: readonly LogLine[]): SessionTokenStats {
  const start = events.find((event) => event.type === "start");
  const routeInfo = modelRoute(isObject(start) ? start.model : undefined);
  const usageKind = isObject(start) ? stringOf(start.usage) ?? "meeting" : "meeting";
  const acc: Accumulator = { byKey: new Map(), queryGenerations: new Map(), remarkAt: new Map(), reflectionDelays: [], remarks: 0, noopFiltered: 0, sentFresh: new Set(), seconds: 0, screenEvents: 0, screenImages: 0 };
  for (const event of events) countEvent(acc, event, routeInfo.model);
  const screen = acc.screenImages > 0 ? "あり" as const : "なし" as const;
  return {
    session: name,
    route: routeInfo.route,
    usageKind,
    seconds: acc.seconds,
    remarks: acc.remarks,
    noopFiltered: acc.noopFiltered,
    sentRemarks: acc.sentFresh.size,
    screenEvents: acc.screenEvents,
    screenImages: acc.screenImages,
    queryRenewals: renewalCount(acc.queryGenerations),
    reflectionCount: acc.reflectionDelays.length,
    reflectionP50: percentileRank(acc.reflectionDelays, 0.5),
    reflectionP90: percentileRank(acc.reflectionDelays, 0.9),
    rows: rowsOf(name, routeInfo.route, screen, acc.seconds, acc.byKey),
  };
}

const pct = (part: number, whole: number) => whole === 0 ? "-" : `${Math.round((part / whole) * 100)}%`;
const optional = (value: number | undefined) => value === undefined ? "-" : String(value);

const delayOf = (value: number | undefined) => value === undefined ? "-" : value.toFixed(1);

export function formatSession(s: SessionTokenStats): string {
  const diff = s.rows.filter((row) => row.callType === "diff").reduce((sum, row) => ({
    calls: sum.calls + row.calls,
    errors: sum.errors + row.errors,
    noop: sum.noop + row.noop,
    images: sum.images + row.imageAttachments,
  }), { calls: 0, errors: 0, noop: 0, images: 0 });
  return `| ${s.session} | ${s.route} | ${s.usageKind} | ${Math.round(s.seconds)} | ${s.remarks} | ${s.noopFiltered} | ${s.sentRemarks} | ${s.screenEvents} | ${diff.calls} | ${diff.noop}（${pct(diff.noop, diff.calls - diff.errors)}） | ${diff.images} | ${optional(s.queryRenewals)} | ${s.reflectionCount} | ${delayOf(s.reflectionP50)} | ${delayOf(s.reflectionP90)} |`;
}

const perHour = (tokens: number, seconds: number) => seconds <= 0 ? "-" : String(Math.round((tokens / seconds) * 3600));

const measured = (sum: number, calls: number, usageCalls: number): string =>
  calls === 0 ? "-" : calls === usageCalls ? String(sum) : `${sum}（${calls}/${usageCalls}）`;

export function formatRow(row: TokenRow): string {
  const successful = row.calls - row.errors;
  const inputTotal = row.input + row.cacheWrite + row.cacheRead;
  return `| ${row.session} | ${row.route} | ${row.screen} | ${row.callType} | ${row.model} | ${row.calls} | ${row.errors} | ${row.noop}（${pct(row.noop, successful)}） | ${row.imageAttachments} | ${row.usageCalls} | ${row.input} | ${measured(row.cacheWrite, row.cacheWriteCalls, row.usageCalls)} | ${measured(row.cacheRead, row.cacheReadCalls, row.usageCalls)} | ${row.output} | ${inputTotal} | ${perHour(inputTotal, row.seconds)} | ${perHour(row.output, row.seconds)} |`;
}

export function formatTables(sessions: readonly SessionTokenStats[]): string {
  const sessionRows = sessions.map(formatSession);
  const rows = sessions.flatMap((s) => s.rows).map(formatRow);
  return [
    "## ランごと",
    "",
    "| ラン | モデル経路 | 用途 | 長さ秒 | 発言 | noop除外 | 送信発言 | 画面変化 | diff | noop | 画像添付 | query開き直し | 反映遅れ件数 | 反映遅れp50秒 | 反映遅れp90秒 |",
    "| --- | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |",
    ...sessionRows,
    "",
    "## 呼び出し種別・モデルごと",
    "",
    "| ラン | モデル経路 | 画面 | 種別 | モデル | 呼び出し | 失敗 | noop | 画像添付 | usageあり | 入力 | cacheWrite | cacheRead | 出力 | 入力計 | 入力/時 | 出力/時 |",
    "| --- | --- | --- | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |",
    ...rows,
    "",
  ].join("\n");
}

export const command = Command.make(
  "tokenStats",
  {
    paths: Argument.String("session").pipe(
      Argument.withDescription("セッションのフォルダ、またはそれを並べたフォルダ（log.jsonl があるフォルダを全部数える）"),
      Argument.atLeast(1),
    ),
  },
  Effect.fn("tokenStats")(function* ({ paths }) {
    const dirs = (yield* Effect.forEach(paths, (path) =>
      Effect.try({ try: () => sessionDirs(path), catch: (e) => new MissingSessionDir({ path, reason: describe(e) }) }),
    )).flat();
    const sessions = yield* Effect.forEach(dirs, (dir) =>
      Effect.map(readInputText(join(dir, "log.jsonl")), (text) => tokenStats(basename(dir), parseTokenLog(text))),
    );
    yield* write(formatTables(sessions));
  }),
).pipe(
  Command.withDescription(
    "保存したセッションのモデル呼び出しを、発言本文を読まずに件数・トークン数だけで集計する",
  ),
);

if (import.meta.main) {
  benchProgram(command).pipe(
    NodeRuntime.runMain({ disableErrorReporting: true, teardown: exitNaturally }),
  );
}
