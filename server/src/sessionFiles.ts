import { basename, join } from "node:path";
import { Cause, Console, DateTime, Deferred, Effect, FileSystem, Layer, Option, PlatformError, Predicate, Ref, Result, Schema, Semaphore } from "effect";
import { CaptureFailed, MapCapture } from "./capture.ts";
import { ReviewPageFailed, writeReviewPages, type ReviewVariant } from "./review.ts";
import {
  DiffUpdater,
  exportFiles,
  LogEvent,
  logTimestamp,
  makeSession,
  makeTranscriptSession,
  ROOT_ID,
  RemarkEvent,
  SessionLog,
  SessionWriteFailed,
  StartEvent,
  TitleEvent,
  toJsonExport,
  type IntakeLogEvent,
  type MeetingSummary,
  type MeetingSummaryAsk,
  type MeetingSummaryInput,
  type MeetingSummaryVisualAsk,
  type MeetingSummaryVisualInput,
  type SelfPauseLogEvent,
  type InvalidLogEvent,
  type Session,
  type Snapshot,
  type SpeakerNameLogEvent,
  type SummaryStyleValue,
} from "./core/index.ts";
import { errorMessage, fileReason, formatIssues, oneLine } from "./truthFile.ts";
import { supportsImages, type ExecutableModel } from "./modelSelection.ts";
import type { NotIntakeFrame, SendFrame } from "./viewers.ts";
import { loadModelConfig } from "./modelConfig.ts";
import { SummaryConfig, summaryDefaultsFrom } from "./summaryConfig.ts";
import { renderMeetingSummarySvg } from "./summarySvg.ts";
import { clockStrings, inspectSummarySvg } from "./summarySvgFacts.ts";

export const EXPORT_FILE = "export.json";
export const LOG_FILE = "log.jsonl";
export const SCREENS_DIR = "screens";

export class NoSavedSession extends Schema.TaggedError<NoSavedSession>()("NoSavedSession", { sessionsDir: Schema.String }) {}
export class MissingSessionLog extends Schema.TaggedError<MissingSessionLog>()("MissingSessionLog", { path: Schema.String }) {}
export class MissingStartLine extends Schema.TaggedError<MissingStartLine>()("MissingStartLine", { path: Schema.String }) {}
export class BrokenLogLine extends Schema.TaggedError<BrokenLogLine>()("BrokenLogLine", {
  path: Schema.String,
  line: Schema.Finite,
  kind: Schema.Literals(["json", "event"]),
  reason: Schema.String,
}) {}

const isNotDirectory = (error: PlatformError.PlatformError): boolean =>
  Predicate.hasProperty(error.cause, "code") && error.cause.code === "ENOTDIR";

const pathExists = (fs: FileSystem.FileSystem, path: string) =>
  fs.exists(path).pipe(Effect.catchIf(isNotDirectory, () => Effect.succeed(false)));

export const latestSessionDir = Effect.fn("latestSessionDir")(function* (sessionsDir: string, file: string) {
  const fs = yield* FileSystem.FileSystem;
  if (!(yield* pathExists(fs, sessionsDir))) return yield* new NoSavedSession({ sessionsDir });
  const names = yield* fs.readDirectory(sessionsDir).pipe(
    Effect.catchIf((error) => error.reason._tag === "NotFound" || isNotDirectory(error), () => Effect.fail(new NoSavedSession({ sessionsDir }))),
  );
  const latest = (yield* Effect.filter(names, (name) => pathExists(fs, join(sessionsDir, name, file)))).sort().at(-1);
  return latest === undefined ? yield* new NoSavedSession({ sessionsDir }) : join(sessionsDir, latest);
});

const decodeLine = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Unknown));
const decodeEvent = Schema.decodeUnknownEffect(LogEvent);
const schemaReason = (error: Schema.SchemaError): string =>
  oneLine(formatIssues(error.issue).issues.map(({ message }) => message).join(" / "));

export const readLogLines = Effect.fn("readLogLines")(function* (path: string) {
  const fs = yield* FileSystem.FileSystem;
  const text = yield* fs.readFileString(path);
  const lines = text.split("\n")
    .map((line, i) => ({ text: line, no: i + 1 }))
    .filter((line) => line.text.trim() !== "");
  const events: unknown[] = [];
  for (const line of lines) {
    events.push(yield* decodeLine(line.text).pipe(
      Effect.mapError((error) => new BrokenLogLine({ path, line: line.no, kind: "json", reason: schemaReason(error) })),
    ));
  }
  return { lines, events };
});

export type SessionLogRead = {
  readonly dir: string;
  readonly path: string;
  readonly events: ReadonlyArray<unknown>;
  readonly select: (schemas: ReadonlyArray<(typeof LogEvent.members)[number]>) => Effect.Effect<LogEvent[], BrokenLogLine>;
  readonly lineOf: (event: LogEvent) => number;
  readonly brokenAt: (error: InvalidLogEvent) => BrokenLogLine;
};

const isStart = Schema.is(Schema.Struct({ type: StartEvent.fields.type }));

export const readSessionLog = Effect.fn("readSessionLog")(function* (dir: string): Effect.fn.Return<SessionLogRead, MissingSessionLog | BrokenLogLine | PlatformError.PlatformError, FileSystem.FileSystem> {
  const fs = yield* FileSystem.FileSystem;
  const path = join(dir, LOG_FILE);
  if (!(yield* pathExists(fs, path))) return yield* new MissingSessionLog({ path });
  const { lines, events } = yield* readLogLines(path).pipe(
    Effect.catchIf(
      (error) => PlatformError.isPlatformError(error) && error.reason._tag === "NotFound",
      () => Effect.fail(new MissingSessionLog({ path })),
    ),
  );
  const eventFailure = (index: number, reason: string) => new BrokenLogLine({
    path,
    line: lines.length === 0 ? 1 : lines[index]!.no,
    kind: "event",
    reason,
  });
  const selectedLines = new Map<LogEvent, number>();
  const select = Effect.fnUntraced(function* (schemas: ReadonlyArray<(typeof LogEvent.members)[number]>) {
    const selected = Schema.is(Schema.Struct({ type: Schema.Literals(schemas.map((schema) => schema.fields.type.literal)) }));
    const decoded: LogEvent[] = [];
    for (const [index, event] of events.entries()) {
      if (!selected(event)) continue;
      const value = yield* decodeEvent(event).pipe(
        Effect.mapError((error) => eventFailure(index, schemaReason(error))),
      );
      selectedLines.set(value, lines[index]!.no);
      decoded.push(value);
    }
    return decoded;
  });
  return { dir, path, events, select, lineOf: (event) => selectedLines.get(event)!, brokenAt: (error) => eventFailure(error.index, error.reason) };
});

export const startOf = Effect.fn("startOf")(function* (log: SessionLogRead) {
  const events = yield* log.select([StartEvent, TitleEvent]);
  const start = events.find((event) => event.type === "start");
  if (start === undefined) return yield* new MissingStartLine({ path: log.path });
  const title = events.findLast((event) => event.type === "title")?.title ?? start.title;
  return { ...start, title };
});

export const isLocal = (log: SessionLogRead): boolean => {
  const start = log.events.find(isStart);
  if (start === undefined) return false;
  const decoded = Schema.decodeUnknownResult(StartEvent)(start);
  return Result.isSuccess(decoded) && decoded.success.model?.local === true;
};

export const writeExportFiles = Effect.fnUntraced(function* (dir: string, snapshot: Snapshot, names: ReadonlyMap<string, string>) {
  const fs = yield* FileSystem.FileSystem;
  const paths: string[] = [];
  for (const [name, content] of Object.entries(exportFiles(toJsonExport(snapshot, snapshot.remarks, names)))) {
    const path = join(dir, name);
    yield* fs.writeFileString(path, content.endsWith("\n") ? content : content + "\n");
    paths.push(path);
  }
  return paths;
});

export const captureWarning = (reason: string) => `map.png を書き出せませんでした: ${reason}`;
export const reviewWarning = (file: string, reason: string) => `${file} を書き出せませんでした: ${reason}`;
export const summaryWarning = (file: string, reason: string) => `${file} を書き出せませんでした: ${reason}`;

const RECORDING_PATTERN = /^(相手|自分).*\.m4a$/;
const SELF_RECORDING_PATTERN = /^自分.*\.m4a$/;

// FileSystem に lstat が無く stat はリンクを辿るため、readLink が成功するか（= リンクか）で見分ける
const hasRecording = Effect.fnUntraced(function* (dir: string, pattern: RegExp) {
  const fs = yield* FileSystem.FileSystem;
  for (const name of yield* fs.readDirectory(dir)) {
    if (!pattern.test(name)) continue;
    const path = join(dir, name);
    if (yield* fs.readLink(path).pipe(Effect.as(true), Effect.orElseSucceed(() => false))) continue;
    if ((yield* fs.stat(path)).type === "File") return true;
  }
  return false;
});

export const selfReviewVariants = Effect.fnUntraced(function* (dir: string) {
  const variants: readonly ReviewVariant[] = (yield* hasRecording(dir, SELF_RECORDING_PATTERN))
    ? [{ file: "map-audio-自分.html", audio: true, track: "自分" }]
    : [];
  return variants;
});

export const reviewVariants = Effect.fnUntraced(function* (dir: string) {
  const variants: readonly ReviewVariant[] = (yield* hasRecording(dir, RECORDING_PATTERN))
    ? [{ file: "map.html", audio: false }, { file: "map-audio.html", audio: true }]
    : [{ file: "map.html", audio: false }];
  return variants;
});

export class ExportFilesFailed extends Schema.TaggedError<ExportFilesFailed>()("ExportFilesFailed", { message: Schema.String }) {}

export const writeReviews = Effect.fnUntraced(function* (dir: string) {
  const variants = yield* reviewVariants(dir).pipe(Effect.mapError((e) => new ReviewPageFailed({ message: errorMessage(e) })));
  const { events } = yield* readSessionLog(dir);
  return yield* writeReviewPages(dir, events, variants);
});

class SummaryWriteFailed extends Schema.TaggedError<SummaryWriteFailed>()("SummaryWriteFailed", { message: Schema.String }) {}

export type WriteExportsOptions = {
  readonly summary?: SummaryStyleValue;
  readonly summaryNote?: string;
  readonly summaryDirection?: string;
  readonly summaryCriteria?: readonly string[];
  readonly summarize?: MeetingSummaryAsk;
  readonly summarizeVisual?: MeetingSummaryVisualAsk;
  readonly summaryVisualImages?: boolean;
  readonly onlySummary?: boolean;
  readonly model?: string;
  readonly logUsage?: (line: Extract<LogEvent, { type: "model-call" }>) => Effect.Effect<void, SessionWriteFailed>;
};

const LogStartedAt = Schema.Struct({ at: Schema.String });

const readStartedAt = Effect.fnUntraced(function* (dir: string) {
  const fs = yield* FileSystem.FileSystem;
  return yield* fs.readFileString(join(dir, LOG_FILE)).pipe(
    Effect.map((text) => {
      try {
        const decoded = Schema.decodeUnknownResult(LogStartedAt)(JSON.parse(text.split("\n", 1)[0] ?? "{}"));
        return Result.isSuccess(decoded) ? decoded.success.at : undefined;
      } catch {
        return undefined;
      }
    }),
    Effect.orElseSucceed(() => undefined),
  );
});

const summaryDuration = (snapshot: Snapshot): number | undefined => {
  if (snapshot.now !== undefined) return snapshot.now;
  const end = snapshot.remarks.reduce((latest, remark) => Math.max(latest, remark.end), 0);
  return end > 0 ? end : undefined;
};

const fmtClock = (seconds: number): string => `${String(Math.floor(seconds / 60)).padStart(2, "0")}:${String(Math.floor(seconds % 60)).padStart(2, "0")}`;

const startedClock = (iso: string): string | undefined => {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? undefined : `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
};

const visualClocks = (summary: MeetingSummary, title: string, startedAt: string | undefined, duration: number | undefined): ReadonlySet<string> => {
  const items = summary.topics.flatMap((topic) => [...topic.decisions, ...topic.todos, ...topic.unresolved, ...topic.issues, ...topic.notes]);
  return new Set([
    ...items.flatMap((item) => item.at === null ? [] : [fmtClock(item.at)]),
    ...items.flatMap((item) => item.due === null ? [] : clockStrings(item.due)),
    ...clockStrings(title),
    ...(startedAt === undefined ? [] : [startedClock(startedAt), ...clockStrings(startedAt)]),
    ...(duration === undefined ? [] : [fmtClock(duration)]),
  ].filter((clock): clock is string => clock !== undefined));
};


type RecordModelCall = (line: Extract<LogEvent, { type: "model-call" }>) => Effect.Effect<void, never>;

const askSummaryVisual = (options: WriteExportsOptions, record: RecordModelCall) => (input: MeetingSummaryVisualInput) => options.summarizeVisual!(input).pipe(
  Effect.mapError((error) => new SummaryWriteFailed({ message: error.message })),
  Effect.catchDefect((defect) => Effect.fail(new SummaryWriteFailed({ message: defect instanceof Error ? defect.message : String(defect) }))),
  Effect.tapError(() => record({ type: "model-call", call: "summary-visual", error: true })),
);

const captureVisualCheckImage = Effect.fnUntraced(function* (dir: string, svg: string) {
  const fs = yield* FileSystem.FileSystem;
  const capture = yield* MapCapture;
  if (capture.captureSvg === undefined) return yield* new SummaryWriteFailed({ message: "この撮影の実装では要約図を画像で確かめられません" });
  const checkPath = join(dir, "map-summary-check.png");
  yield* capture.captureSvg(svg, checkPath).pipe(
    Effect.mapError((error) => new SummaryWriteFailed({ message: `要約図を画像にできません: ${error.message}` })),
  );
  return yield* fs.readFile(checkPath).pipe(
    Effect.mapError((error) => new SummaryWriteFailed({ message: `要約図の確認画像を読めません: ${fileReason(error)}` })),
    Effect.ensuring(fs.remove(checkPath, { force: true }).pipe(Effect.ignore({ log: "Debug", message: "要約図の確認画像の掃除を諦める" }))),
  );
});

const correctedVisual = Effect.fnUntraced(function* (
  ask: (input: MeetingSummaryVisualInput) => Effect.Effect<import("./core/index.ts").MeetingSummaryVisualResult, SummaryWriteFailed>,
  record: RecordModelCall,
  visualBase: MeetingSummaryVisualInput,
  svg: string,
  problems: readonly string[],
  summary: MeetingSummary,
  allowedClocks: ReadonlySet<string>,
) {
  const corrected = yield* ask({ ...visualBase, previousSvg: svg, problems });
  yield* record({ type: "model-call", call: "summary-visual", ...(corrected.usage === undefined ? {} : { usage: corrected.usage }) });
  return { corrected, inspection: inspectSummarySvg(corrected.svg, summary, allowedClocks) };
});

const generateAiSummarySvg = Effect.fnUntraced(function* (
  dir: string,
  options: WriteExportsOptions,
  record: RecordModelCall,
  visualBase: MeetingSummaryVisualInput,
  summary: MeetingSummary,
  allowedClocks: ReadonlySet<string>,
) {
  if (options.summarizeVisual === undefined) return yield* new SummaryWriteFailed({ message: "このモデルは要約図の生成に対応していません" });
  const ask = askSummaryVisual(options, record);
  const first = yield* ask(visualBase);
  yield* record({ type: "model-call", call: "summary-visual", ...(first.usage === undefined ? {} : { usage: first.usage }) });
  const firstInspection = inspectSummarySvg(first.svg, summary, allowedClocks);
  if ("problems" in firstInspection) {
    const { inspection } = yield* correctedVisual(ask, record, visualBase, first.svg, firstInspection.problems, summary, allowedClocks);
    if ("problems" in inspection) return yield* new SummaryWriteFailed({ message: `AI の描いた SVG を直せませんでした（${inspection.problems.join("、")}）` });
    return inspection.svg;
  }
  if (options.summaryVisualImages !== true) return firstInspection.svg;
  const checkImage = yield* captureVisualCheckImage(dir, firstInspection.svg);
  const checked = yield* ask({ ...visualBase, previousSvg: firstInspection.svg, checkImage });
  yield* record({ type: "model-call", call: "summary-visual", ...(checked.usage === undefined ? {} : { usage: checked.usage }) });
  const checkedInspection = inspectSummarySvg(checked.svg, summary, allowedClocks);
  if ("problems" in checkedInspection) {
    return yield* new SummaryWriteFailed({ message: `画像で確かめた SVG を直せませんでした（${checkedInspection.problems.join("、")}）` });
  }
  return checkedInspection.svg;
});

const timedAiSummarySvg = (
  dir: string,
  options: WriteExportsOptions,
  record: RecordModelCall,
  visualBase: MeetingSummaryVisualInput,
  summary: MeetingSummary,
  allowedClocks: ReadonlySet<string>,
) => Effect.gen(function* () {
  const result = yield* generateAiSummarySvg(dir, options, record, visualBase, summary, allowedClocks).pipe(Effect.timeoutOption("90 seconds"));
  if (Option.isNone(result)) return yield* new SummaryWriteFailed({ message: "AI の図の生成が 90 秒を超えました" });
  return result.value;
});


const definedValues = <T extends Record<string, unknown>>(values: T): Partial<T> =>
  Object.fromEntries(Object.entries(values).filter(([, value]) => value !== undefined)) as Partial<T>;

const readSummaryContext = (dir: string, snapshot: Snapshot) => readSessionLog(dir).pipe(
  Effect.flatMap((log) => log.select([RemarkEvent])),
  Effect.map((events) => events.map((event) => event.type === "remark" ? event.remark : undefined).filter((remark) => remark !== undefined)),
  Effect.orElseSucceed(() => snapshot.remarks),
);

const askMeetingSummary = (options: WriteExportsOptions, record: RecordModelCall) => (input: MeetingSummaryInput) => options.summarize!(input).pipe(
  Effect.mapError((error) => new SummaryWriteFailed({ message: error.message })),
  Effect.catchDefect((defect) => Effect.fail(new SummaryWriteFailed({ message: defect instanceof Error ? defect.message : String(defect) }))),
  Effect.tapError(() => record({ type: "model-call", call: "summary", error: true })),
);

const renderFallbackSummarySvg = (
  summary: MeetingSummary,
  title: string,
  style: MeetingSummaryInput["style"],
  startedAt: string | undefined,
  duration: number | undefined,
) => Effect.try({
  try: () => renderMeetingSummarySvg({ summary, title, style, ...definedValues({ startedAt, duration }) }),
  catch: (error) => new SummaryWriteFailed({ message: error instanceof Error ? error.message : String(error) }),
});

const chooseSummarySvg = Effect.fnUntraced(function* (
  dir: string,
  options: WriteExportsOptions,
  record: RecordModelCall,
  visualBase: MeetingSummaryVisualInput,
  summary: MeetingSummary,
  title: string,
  style: MeetingSummaryInput["style"],
  startedAt: string | undefined,
  duration: number | undefined,
) {
  const wantsAiLayout = visualBase.direction !== undefined || (visualBase.criteria?.length ?? 0) > 0;
  const allowedClocks = visualClocks(summary, title, startedAt, duration);
  const visual = wantsAiLayout
    ? yield* timedAiSummarySvg(dir, options, record, visualBase, summary, allowedClocks).pipe(Effect.match({
      onFailure: (error) => ({ error }),
      onSuccess: (value) => ({ value }),
    }))
    : undefined;
  if (visual !== undefined && "value" in visual) return { svg: visual.value, aiReason: undefined };
  return {
    svg: yield* renderFallbackSummarySvg(summary, title, style, startedAt, duration),
    aiReason: visual !== undefined && "error" in visual ? visual.error.message : undefined,
  };
});


type Warn = (message: string) => Effect.Effect<void>;
type OrWarn = <A, E, R>(effect: Effect.Effect<A, E, R>, warning: (reason: string) => string) => Effect.Effect<A | undefined, never, R>;
type WarningTools = {
  readonly warnings: string[];
  readonly warn: Warn;
  readonly orWarn: OrWarn;
};

const makeWarningTools = (formatReason: (e: unknown) => string): WarningTools => {
  const warnings: string[] = [];
  const warn: Warn = Effect.fnUntraced(function* (message: string) {
    warnings.push(message);
    yield* Console.error(message);
  });
  const orWarn: OrWarn = <A, E, R>(effect: Effect.Effect<A, E, R>, warning: (reason: string) => string) =>
    Effect.catchCauseIf(
      effect,
      (cause) => Cause.hasFails(cause) && !Cause.hasDies(cause) && !Cause.hasInterrupts(cause),
      (cause) => Effect.as(warn(warning(formatReason(Cause.squash(cause)))), undefined),
    ) as Effect.Effect<A | undefined, never, R>;
  return { warnings, warn, orWarn };
};


const writeSummaryFiles = Effect.fnUntraced(function* (
  dir: string,
  snapshot: Snapshot,
  names: ReadonlyMap<string, string>,
  options: WriteExportsOptions,
  { warn, orWarn }: WarningTools,
) {
  const paths: string[] = [];
  // 設定が読めないときは off の可能性があるため、既定値で会議内容を送らない。
  const configuredSummary = options.summary === "off" || options.summarize === undefined ? undefined : yield* orWarn(
    loadModelConfig().pipe(
      Effect.flatMap(({ config }) => Schema.decodeUnknownEffect(Schema.Struct({ summary: Schema.optionalKey(SummaryConfig) }))(config)),
      Effect.map(summaryDefaultsFrom),
    ),
    (reason) => summaryWarning("map-summary.svg", `要約の設定を読めません: ${reason}`),
  );
  const summaryStyle = options.summary ?? configuredSummary?.style;
  if (summaryStyle === undefined || summaryStyle === "off" || options.summarize === undefined) return paths;

  const svgPath = join(dir, "map-summary.svg");
  const pngPath = join(dir, "map-summary.png");
  const writeSummary = Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const title = snapshot.nodes.find((node) => node.id === ROOT_ID)?.text ?? basename(dir);
    const note = options.summaryNote ?? configuredSummary?.note;
    const direction = options.summaryDirection ?? configuredSummary?.direction;
    const criteria = options.summaryCriteria ?? configuredSummary?.criteria;
    const record = (line: Extract<LogEvent, { type: "model-call" }>) => options.logUsage === undefined
      ? Effect.void
      : orWarn(options.logUsage(options.model === undefined ? line : { ...line, model: options.model }), (reason) => `要約の呼び出しを記録できません: ${reason}`).pipe(Effect.asVoid, Effect.orElseSucceed(() => undefined));
    const contextRemarks = yield* readSummaryContext(dir, snapshot);
    const summary = yield* askMeetingSummary(options, record)({
      style: summaryStyle,
      ...definedValues({ note, direction, criteria }),
      snapshot,
      contextRemarks,
      speakerNames: names,
    });
    yield* record({ type: "model-call", call: "summary", ...(summary.usage === undefined ? {} : { usage: summary.usage }) });
    const startedAt = yield* readStartedAt(dir);
    const duration = summaryDuration(snapshot);
    const visualBase: MeetingSummaryVisualInput = {
      summary,
      title,
      style: summaryStyle,
      ...definedValues({ note, direction, criteria, startedAt, duration }),
    };
    const chosen = yield* chooseSummarySvg(dir, options, record, visualBase, summary, title, summaryStyle, startedAt, duration);
    if (chosen.aiReason !== undefined) yield* warn(`map-summary.svg は AI の図を使えず、既存の描画に戻しました: ${chosen.aiReason}`);
    yield* fs.writeFileString(svgPath, chosen.svg.endsWith("\n") ? chosen.svg : `${chosen.svg}\n`);
    return chosen.svg;
  });
  const summarySvg = yield* orWarn(writeSummary, (reason) => summaryWarning("map-summary.svg", reason));
  if (summarySvg === undefined) return paths;
  paths.push(svgPath);
  const summaryPng = yield* orWarn(
    Effect.as(Effect.flatMap(MapCapture, (service) => service.captureSvg === undefined
      ? Effect.fail(new CaptureFailed({ message: "この撮影の実装では SVG から PNG を作れません" }))
      : service.captureSvg(summarySvg, pngPath)), true),
    (reason) => summaryWarning("map-summary.png", reason),
  );
  if (summaryPng) paths.push(pngPath);
  return paths;
});

export const writeExportsAndCapture = Effect.fnUntraced(function* (dir: string, snapshot: Snapshot, formatReason: (e: unknown) => string, names: ReadonlyMap<string, string>, options: WriteExportsOptions = {}) {
  const paths = options.onlySummary === true
    ? []
    : yield* writeExportFiles(dir, snapshot, names).pipe(Effect.mapError((e) => new ExportFilesFailed({ message: `マップを書き出せませんでした: ${dir}（${fileReason(e)}）` })));
  const { warnings, warn, orWarn } = makeWarningTools(formatReason);
  if (options.onlySummary !== true) {
    const png = join(dir, "map.png");
    const captured = yield* orWarn(
      Effect.as(Effect.flatMap(MapCapture, (service) => service.capture(snapshot, png, Object.fromEntries(names))), true),
      captureWarning,
    );
    if (captured) paths.push(png);
  }

  paths.push(...yield* writeSummaryFiles(dir, snapshot, names, options, { warnings, warn, orWarn }));

  if (options.onlySummary !== true) {
    const reviewed = yield* orWarn(writeReviews(dir), (reason) => reviewWarning("map.html", reason));
    if (reviewed) {
      paths.push(...reviewed.paths);
      for (const { file, reason } of reviewed.skipped) yield* warn(reviewWarning(file, reason));
    }
  }
  return { paths, warnings };
});

export const createSessionDir = Effect.fnUntraced(function* (sessionsDir: string, at?: DateTime.DateTime) {
  const fs = yield* FileSystem.FileSystem;
  // session dir は壁時計の公開形式。test では at を渡し、既定値だけ実時刻を使う。
  const base = join(sessionsDir, DateTime.formatIso(at ?? DateTime.nowUnsafe()).replaceAll(":", "-"));
  yield* fs.makeDirectory(sessionsDir, { recursive: true });
  for (let n = 1; ; n++) {
    const dir = n === 1 ? base : `${base}-${n}`;
    const created = yield* fs.makeDirectory(dir).pipe(
      Effect.as(true),
      Effect.catchIf((e) => e.reason._tag === "AlreadyExists", () => Effect.succeed(false)),
    );
    if (created) return dir;
  }
});

export type LoggedSessionOptions = {
  model: ExecutableModel;
  dir: string;
  title?: string;
  criteria?: readonly string[];
  usage?: import("./core/index.ts").SessionUsage;
  agenda?: import("./core/index.ts").Agenda;
  carryover?: import("./core/index.ts").Carryover;
  logShiftMs?: number;
  carriedTerms?: readonly string[];
  send?: SendFrame<NotIntakeFrame>;
  onDiff?: Effect.Effect<void>;
  onSpeakerName?: (event: SpeakerNameLogEvent) => Effect.Effect<void>;
};


const loggedModel = (model: ExecutableModel) => ({
  name: model.name,
  route: model.route,
  local: model.local,
  ...("model" in model ? { model: model.model } : {}),
});

const isDisplayNotice = (event: LogEvent) => event.type === "discussion-notice" || event.type === "agenda-notice";
const sendsSnapshotFor = (event: LogEvent) => event.type === "title" || event.type === "blindspot-rejected";

const openLogged = Effect.fnUntraced(function* ({ dir, title, criteria, usage, agenda, carryover, logShiftMs = 0, carriedTerms, send, onDiff, onSpeakerName, model }: Omit<LoggedSessionOptions, "model"> & { model: ExecutableModel | undefined }, updater: DiffUpdater["Service"] | undefined) {
  const fs = yield* FileSystem.FileSystem;
  const failed = yield* Deferred.make<SessionWriteFailed>();
  const writeFailure = Deferred.await(failed);
  const writeError = Effect.gen(function* () {
    return (yield* Deferred.isDone(failed)) ? yield* writeFailure : undefined;
  });
  const write = Effect.fnUntraced(function* (path: string, data: string, options?: Parameters<FileSystem.FileSystem["writeFileString"]>[2]) {
    const previous = yield* writeError;
    if (previous !== undefined) return yield* previous;
    return yield* fs.writeFileString(path, data, options).pipe(Effect.catch((cause) => Effect.gen(function* () {
      yield* Deferred.succeed(failed, new SessionWriteFailed({ path, cause }));
      const failure = yield* writeFailure;
      return yield* failure;
    })));
  });
  const writeLogLine = (event: LogEvent | IntakeLogEvent | SelfPauseLogEvent) =>
    Effect.suspend(() => write(join(dir, LOG_FILE), JSON.stringify({ at: logTimestamp(logShiftMs), ...event }) + "\n", { flag: "a" }));
  const writeExport = (session: Session) =>
    Effect.flatMap(session.exportJson, (json) => write(join(dir, EXPORT_FILE), JSON.stringify(json)));
  const lock = yield* Semaphore.make(1);
  const serialized = <A, E, R>(effect: Effect.Effect<A, E, R>) => lock.withPermit(Effect.uninterruptible(effect));
  const appendLog = (event: LogEvent | IntakeLogEvent | SelfPauseLogEvent) => serialized(writeLogLine(event));
  const current = yield* Ref.make<Session | undefined>(undefined);
  const log = Layer.succeed(SessionLog)(
    SessionLog.of({
      write: (event) =>
        serialized(Effect.gen(function* () {
          yield* writeLogLine(event.type === "start" && model !== undefined ? { ...event, model: loggedModel(model) } : event);
          const session = yield* Ref.get(current);
          if (!session) return;
          yield* writeExport(session);
          if (send && (event.type === "diff" || event.type === "diff-update-paused" || event.type === "diff-update-state")) {
            yield* send({ type: "diff-update", state: yield* session.diffUpdate });
          }
          if (send && event.type === "speaker-name") {
            const json = yield* session.exportJson;
            yield* send({ type: "speaker-names", names: Object.entries(json.speakerNames ?? {}).map(([label, name]) => ({ label, name })) });
          }
          if (event.type === "speaker-name" && onSpeakerName !== undefined) yield* onSpeakerName(event);
          if (send && isDisplayNotice(event)) yield* send({ type: "discussion-notice", text: event.text });
          if (send && sendsSnapshotFor(event)) yield* Effect.flatMap(session.displaySnapshot, (snapshot) => send({ type: "snapshot", snapshot }));
        })),
      reflected: Effect.fnUntraced(function* (success: boolean) {
        const session = yield* Ref.get(current);
        if (session === undefined) return;
        if (success && send) yield* Effect.flatMap(session.displaySnapshot, (snapshot) => send({ type: "snapshot", snapshot }));
        if (onDiff) yield* onDiff;
      }),
      writeScreen: Effect.fnUntraced(function* (file: string, bytes: Uint8Array) {
        yield* fs.makeDirectory(join(dir, SCREENS_DIR), { recursive: true });
        yield* fs.writeFile(join(dir, SCREENS_DIR, file), bytes);
      }, Effect.orDie),
      readScreen: (file) => fs.readFile(join(dir, SCREENS_DIR, file)).pipe(Effect.orDie),
    }),
  );
  const images = supportsImages(model);
  const options = { title: title ?? basename(dir), criteria, usage, agenda, carryover, images, logShiftMs, carriedTerms };
  const session = yield* (updater === undefined ? makeTranscriptSession(options) : makeSession(options).pipe(Effect.provideService(DiffUpdater, updater))).pipe(Effect.provide(log));
  yield* serialized(Effect.gen(function* () {
    yield* Ref.set(current, session);
    if (send) {
      yield* send({ type: "speaker-names", names: [] });
      yield* send({ type: "diff-update", state: yield* session.diffUpdate });
    }
    yield* writeExport(session);
  }));
  if (send) yield* Effect.flatMap(session.displaySnapshot, (snapshot) => send({ type: "snapshot", snapshot }));
  return { session, appendLog, writeFailure, writeError };
});

export const openLoggedSession = Effect.fnUntraced(function* (options: LoggedSessionOptions) {
  return yield* openLogged(options, yield* DiffUpdater);
});

export const openLoggedTranscriptSession = (options: Omit<LoggedSessionOptions, "model">) => openLogged({ ...options, model: undefined }, undefined);
