import { basename, join } from "node:path";
import { Cause, Console, DateTime, Deferred, Effect, FileSystem, Layer, PlatformError, Predicate, Ref, Result, Schema, Semaphore } from "effect";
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
  SessionLog,
  SessionWriteFailed,
  StartEvent,
  TitleEvent,
  toJsonExport,
  type IntakeLogEvent,
  type MeetingSummaryAsk,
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
  readonly summarize?: MeetingSummaryAsk;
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

export const writeExportsAndCapture = Effect.fnUntraced(function* (dir: string, snapshot: Snapshot, formatReason: (e: unknown) => string, names: ReadonlyMap<string, string>, options: WriteExportsOptions = {}) {
  const paths = yield* writeExportFiles(dir, snapshot, names).pipe(Effect.mapError((e) => new ExportFilesFailed({ message: `マップを書き出せませんでした: ${dir}（${fileReason(e)}）` })));
  const warnings: string[] = [];
  const warn = Effect.fnUntraced(function* (message: string) {
    warnings.push(message);
    yield* Console.error(message);
  });
  const orWarn = <A, E, R>(effect: Effect.Effect<A, E, R>, warning: (reason: string) => string) =>
    Effect.catchCauseIf(
      effect,
      (cause) => Cause.hasFails(cause) && !Cause.hasDies(cause) && !Cause.hasInterrupts(cause),
      (cause) => Effect.as(warn(warning(formatReason(Cause.squash(cause)))), undefined),
    );
  const png = join(dir, "map.png");
  const captured = yield* orWarn(
    Effect.as(Effect.flatMap(MapCapture, (service) => service.capture(snapshot, png, Object.fromEntries(names))), true),
    captureWarning,
  );
  if (captured) paths.push(png);

  // 設定が読めないときは off の可能性があるため、既定値で会議内容を送らない。
  const configuredSummary = options.summary === "off" || options.summarize === undefined ? undefined : yield* orWarn(
    loadModelConfig().pipe(
      Effect.flatMap(({ config }) => Schema.decodeUnknownEffect(Schema.Struct({ summary: Schema.optionalKey(SummaryConfig) }))(config)),
      Effect.map(summaryDefaultsFrom),
    ),
    (reason) => summaryWarning("map-summary.svg", `要約の設定を読めません: ${reason}`),
  );
  const summaryStyle = options.summary ?? configuredSummary?.style;
  if (summaryStyle !== undefined && summaryStyle !== "off" && options.summarize !== undefined) {
    const svgPath = join(dir, "map-summary.svg");
    const pngPath = join(dir, "map-summary.png");
    const writeSummary = Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const title = snapshot.nodes.find((node) => node.id === ROOT_ID)?.text ?? basename(dir);
      const note = options.summaryNote ?? configuredSummary?.note;
      const record = (line: Extract<LogEvent, { type: "model-call" }>) => options.logUsage === undefined
        ? Effect.void
        : orWarn(options.logUsage(line), (reason) => `要約の呼び出しを記録できません: ${reason}`);
      const summary = yield* options.summarize!({
        style: summaryStyle,
        ...(note === undefined ? {} : { note }),
        snapshot,
        speakerNames: names,
      }).pipe(
        Effect.mapError((error) => new SummaryWriteFailed({ message: error.message })),
        Effect.catchDefect((defect) => Effect.fail(new SummaryWriteFailed({ message: defect instanceof Error ? defect.message : String(defect) }))),
        Effect.tapError(() => record({ type: "model-call", call: "summary", error: true })),
      );
      yield* record({ type: "model-call", call: "summary", ...(summary.usage === undefined ? {} : { usage: summary.usage }) });
      const startedAt = yield* readStartedAt(dir);
      const duration = summaryDuration(snapshot);
      const svg = yield* Effect.try({
        try: () => renderMeetingSummarySvg({
          summary,
          title,
          style: summaryStyle,
          ...(startedAt === undefined ? {} : { startedAt }),
          ...(duration === undefined ? {} : { duration }),
        }),
        catch: (error) => new SummaryWriteFailed({ message: error instanceof Error ? error.message : String(error) }),
      });
      yield* fs.writeFileString(svgPath, svg.endsWith("\n") ? svg : `${svg}\n`);
      return svg;
    });
    const summarySvg = yield* orWarn(writeSummary, (reason) => summaryWarning("map-summary.svg", reason));
    if (summarySvg !== undefined) {
      paths.push(svgPath);
      const summaryPng = yield* orWarn(
        Effect.as(Effect.flatMap(MapCapture, (service) => service.captureSvg === undefined
          ? Effect.fail(new CaptureFailed({ message: "この撮影の実装では SVG から PNG を作れません" }))
          : service.captureSvg(summarySvg, pngPath)), true),
        (reason) => summaryWarning("map-summary.png", reason),
      );
      if (summaryPng) paths.push(pngPath);
    }
  }

  const reviewed = yield* orWarn(writeReviews(dir), (reason) => reviewWarning("map.html", reason));
  if (reviewed) {
    paths.push(...reviewed.paths);
    for (const { file, reason } of reviewed.skipped) yield* warn(reviewWarning(file, reason));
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


const isDisplayNotice = (event: LogEvent) => event.type === "discussion-notice" || event.type === "agenda-notice";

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
          yield* writeLogLine(event.type === "start" && model !== undefined ? { ...event, model: { name: model.name, route: model.route, local: model.local } } : event);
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
          if (send && event.type === "title") yield* Effect.flatMap(session.snapshot, (snapshot) => send({ type: "snapshot", snapshot }));
        })),
      reflected: Effect.fnUntraced(function* (success: boolean) {
        const session = yield* Ref.get(current);
        if (session === undefined) return;
        if (success && send) yield* Effect.flatMap(session.snapshot, (snapshot) => send({ type: "snapshot", snapshot }));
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
  if (send) yield* Effect.flatMap(session.snapshot, (snapshot) => send({ type: "snapshot", snapshot }));
  return { session, appendLog, writeFailure, writeError };
});

export const openLoggedSession = Effect.fnUntraced(function* (options: LoggedSessionOptions) {
  return yield* openLogged(options, yield* DiffUpdater);
});

export const openLoggedTranscriptSession = (options: Omit<LoggedSessionOptions, "model">) => openLogged({ ...options, model: undefined }, undefined);
