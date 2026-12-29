#!/usr/bin/env node
import { basename, dirname, join, resolve } from "node:path";
import { NodeChildProcessSpawner, NodeHttpClient, NodeRuntime, NodeServices } from "@effect/platform-node";
import { AppleIntelligence, appleCommand } from "./appleIntelligence.ts";
import { Cause, Clock, Console, DateTime, Effect, Exit, Fiber, FileSystem, Layer, Option, PlatformError, Predicate, Result, Schedule, Schema, Stream, type Runtime } from "effect";
import { HttpClient, HttpClientRequest, type HttpClientResponse } from "effect/http";
import { Argument, Command, Flag, Param } from "effect/cli";
import { ChildProcessSpawner } from "effect/process";
import { AudioMix } from "./audioMix.ts";
import { MapCapture } from "./capture.ts";
import { Playwright } from "./playwright.ts";
import { cloudflareAccountIdConfig, cloudflareApiTokenConfig, depsDirConfig, portConfig, sessionsDirConfig, shareAllowConfig } from "./config.ts";
import { ManagedDeps } from "./managedDeps.ts";
import { missingItems } from "./startupItems.ts";
import { StdoutIsTty, withoutFinalNewline } from "./consoleText.ts";
import { loginChatgpt } from "./chatgptAuth.ts";
import { logoutChatgpt, ChatgptUnavailable } from "./chatgptAuthStore.ts";
import { needsTransferToken, planBody, planLayer, planModel, resolvePlan, resolvePlanFrom, type UpdatePlan } from "./updatePlan.ts";
import { UpdaterUnavailable } from "./updaterUnavailable.ts";
import { configuredModels, loadModelConfig, modelConfigLocation, ModelRefused, resolveModelCandidate } from "./modelConfig.ts";
import type { ExecutableModel } from "./modelSelection.ts";
import { MODEL_TRANSFER_HEADER, readModelTransferToken } from "./modelTransferToken.ts";
import { startDefaultsFrom } from "./startConfig.ts";
import {
  parseAgendaText,
  agendaTextFromExport,
  carryoverItemsFromExport,
  formatIntakeStatus,
  isScreenBrowser,
  formatShareAlreadyOpen,
  formatShareOpened,
  formatShareStatus,
  SHARE_OPEN_OUTCOME_HEADER,
  ShareOpenOutcome,
  formatPoolTable,
  formatSpeakerVoiceTable,
  formatTable,
  forgetPoolWord,
  DiffEvent,
  SupplementEvent,
  DiffUpdater,
  fromTranscript,
  JsonExport,
  RecordedEvent,
  RemarkEvent,
  formatOcrSummary,
  formatAudioTracksNotice,
  formatScreenOffNotice,
  formatSpeakerOffNotice,
  formatRecordedPosition,
  formatRecordedProgress,
  type RecordedProgress,
  ScreenEvent,
  ScreenOffEvent,
  StartEvent,
  PUBLISH_DEFAULT_DAYS,
  PUBLISH_MAX_ASSET_BYTES,
  PUBLISH_CONTENTS,
  PUBLISH_MAX_DAYS,
  formatPublishList,
  type PublishRecord,
  selectListedRecords,
  expiredPublishedRecords,
  publishConfirmationMessage,
  generatePassphrase,
  lockedPublishPage,
  publishWorkerScript,
  sealWithPassphrase,
  replaceHeadForPublish,
  VocabEvent,
  SessionLog,
  playback,
  PlaybackInterruptedWhilePaused,
  type PlaybackRemark,
  type PlaybackScreen,
  restoreSession,
  restoreState,
  snapshotOf,
  speakerNameMap,
  SessionWriteFailed,
  logTimestamp,
  toMarkdown,
  TranscriptFile,
  type IntakeStatusReport,
  type Run,
} from "./core/index.ts";
import type { Agenda, Carryover, SessionUsage } from "./core/index.ts";
import { COMMON_WORDS_PATH, loadCommonWords } from "./commonWords.ts";
import { withReplayCorrection } from "./replayCorrection.ts";
import { openListener, serveFeed } from "./http.ts";
import { resolveHelperPath } from "./helperPath.ts";
import { poolUnavailableMessage, readPool, updatePoolFromLog, vocabularyPoolPath, writePool } from "./vocabularyPool.ts";
import { forgetStoredSpeakerVoice, readSpeakerVoices, speakerVoicesPath, speakerVoicesUnavailableMessage } from "./speakerVoices.ts";
import { accountSubdomain, CloudflareFailed, deleteWorker, deployWorker, describeCloudflareFailure, listWorkerNames, newWorkerName, workerUrl, type CloudflareCredentials } from "./cloudflareWorkers.ts";
import { appendPublishRecord, markRecordStatus, readPublishRecords } from "./publishRecords.ts";
import { renderReviewPages, ReviewBuild, type ReviewVariant, writeReviewPages } from "./review.ts";
import { ScreenJpeg } from "./screenJpeg.ts";
import { parseSlides, slideChanges } from "./screenSlides.ts";
import {
  BrokenLogLine,
  createSessionDir,
  EXPORT_FILE,
  LOG_FILE,
  isLocal,
  latestSessionDir,
  MissingSessionLog,
  MissingStartLine,
  NoSavedSession,
  openLoggedSession,
  SCREENS_DIR,
  reviewVariants,
  readSessionLog,
  startOf,
  type SessionLogRead,
  reviewWarning,
  selfReviewVariants,
  writeExportsAndCapture,
} from "./sessionFiles.ts";
import { describe, fileReason, formatIssues, InvalidTruthFile, oneLine, readScreenTruthFile, readTextFile, readTruthFile } from "./truthFile.ts";
import { Viewers, type SendFrame } from "./viewers.ts";
import { StartupRefusal } from "./managedDepsProtocol.ts";
import { ServerRoutes, SessionStopBody, type ServerRoute } from "./serverProtocol.ts";
import { StartupChecks } from "./startupChecks.ts";
import { exitCodeTeardown, reportEntryFailure } from "./entryFailure.ts";
import { StartupDepsMissing } from "./startupDepsMissing.ts";
import { formatNativeGuiOutcome, makeLiveNativeGui, settingsConfigPathProblem, NativeGuiFailed, type NativeGuiTab } from "./nativeGui.ts";
import { planServerStop, readServerPid, removeServerPid, ServerProcess } from "./serverProcess.ts";
import { formatSkillInstall, formatSkillUninstall, installSkill, SkillLinkError, uninstallSkill } from "./skillLinks.ts";

const VERSION = "0.1.0";

class ServerUnreachable extends Schema.TaggedError<ServerUnreachable>()("ServerUnreachable", {}) {}
class ServerFailed extends Schema.TaggedError<ServerFailed>()("ServerFailed", { message: Schema.String, status: Schema.optionalKey(Schema.Finite) }) {}
class ServerStreamClosed extends Schema.TaggedError<ServerStreamClosed>()("ServerStreamClosed", { reason: Schema.String }) {}
class RequiredDepsMissing extends Schema.TaggedError<RequiredDepsMissing>()("RequiredDepsMissing", {}) {}
class MissingRunExport extends Schema.TaggedError<MissingRunExport>()("MissingRunExport", { path: Schema.String }) {}
class InvalidTranscriptFile extends Schema.TaggedError<InvalidTranscriptFile>()("InvalidTranscriptFile", {
  path: Schema.String,
  reason: Schema.String,
}) {}
class CommandFailed extends Schema.TaggedError<CommandFailed>()("CommandFailed", { message: Schema.String }) {}

const CliFailure = Schema.Union([
  ServerUnreachable,
  ServerFailed,
  NoSavedSession,
  MissingSessionLog,
  MissingStartLine,
  MissingRunExport,
  InvalidTruthFile,
  InvalidTranscriptFile,
  BrokenLogLine,
  CommandFailed,
  UpdaterUnavailable,
  ChatgptUnavailable,
  SkillLinkError,
  NativeGuiFailed,
]);
type CliFailure = typeof CliFailure.Type;

const failureLine = (failure: CliFailure): string => {
  switch (failure._tag) {
    case "ServerUnreachable":
      return "サーバーにつながりません（pnpm dev で起動）";
    case "ServerFailed":
      return failure.message;
    case "NoSavedSession":
      return `セッションがありません: ${failure.sessionsDir}`;
    case "MissingSessionLog":
      return `${LOG_FILE} がありません: ${failure.path}`;
    case "MissingStartLine":
      return `${LOG_FILE} に start の行がありません: ${failure.path}`;
    case "MissingRunExport":
      return `セッションのマップがありません: ${failure.path}`;
    case "InvalidTruthFile":
      return `正解ファイルが不正です: ${failure.path}（${failure.reason}）`;
    case "InvalidTranscriptFile":
      return `文字起こしファイルが不正です: ${failure.path}（${failure.reason}）`;
    case "BrokenLogLine":
      return failure.kind === "json"
        ? `${failure.path} の ${failure.line} 行目が JSON として読めません: ${failure.reason}`
        : `${failure.path} の ${failure.line} 行目が読めません: ${failure.reason}`;
    case "CommandFailed":
    case "UpdaterUnavailable":
    case "ChatgptUnavailable":
    case "SkillLinkError":
    case "NativeGuiFailed":
      return failure.message;
  }
};

const isCliFailure = Schema.is(CliFailure);

const decodeReason = (error: Schema.SchemaError): string =>
  oneLine(
    formatIssues(error.issue)
      .issues.map(({ message, path }) => {
        const keys = (path ?? []).map((segment) => (Predicate.isObject(segment) ? segment.key : segment));
        const [kind, index, ...rest] = keys;
        const item = Predicate.isString(kind) && Predicate.isNumber(index) ? `「${kind}」の ${index + 1} 件目` : undefined;
        const where = (item === undefined ? keys : rest).map(String).join(".");
        const at = [item, where === "" ? undefined : where].filter((part) => part !== undefined).join(" ");
        return at === "" ? message : `${at}: ${message}`;
      })
      .join(" / "),
  );

const write = (text: string) => Console.log(withoutFinalNewline(text));
const writeWarnings = (warnings: ReadonlyArray<string>) => Effect.forEach(warnings, (warning) => Console.error(warning), { discard: true });

const fileFailed = (e: PlatformError.PlatformError) => new CommandFailed({ message: fileReason(e) });
const orFileFailed = <A, E, R>(effect: Effect.Effect<A, E | PlatformError.PlatformError, R>) =>
  effect.pipe(Effect.catchIf(PlatformError.isPlatformError, (e) => Effect.fail(fileFailed(e))));

const listenFailed = (port: number, e: { readonly cause: unknown }) =>
  new CommandFailed({
    message: Predicate.hasProperty(e.cause, "code") && e.cause.code === "EADDRINUSE"
      ? `ポート ${port} は別のプロセスが使っています（LIVE_MINDMAP_PORT で変えられます）`
      : `ポート ${port} で待ち受けられません: ${describe(e.cause)}`,
  });

const pathExists = (fs: FileSystem.FileSystem, path: string) =>
  fs.exists(path).pipe(
    Effect.catchIf(
      (e) => PlatformError.isPlatformError(e) && Predicate.hasProperty(e.cause, "code") && e.cause.code === "ENOTDIR",
      () => Effect.succeed(false),
    ),
  );

const ServerErrorBody = Schema.Struct({ error: Schema.optionalKey(Schema.String) });
type ServerRequestOptions<R extends ServerRoute> =
  & (R extends { readonly body: infer B extends Schema.Top } ? { readonly body: B["Encoded"] } : { readonly body?: never })
  & { readonly query?: Record<string, string>; readonly headers?: Record<string, string> };

type ServerRequestArgs<R extends ServerRoute> = R extends { readonly body: Schema.Top } ? [options: ServerRequestOptions<R>] : [options?: ServerRequestOptions<R>];

const executeServerRequest = Effect.fnUntraced(function* <R extends ServerRoute>(
  port: number,
  route: R,
  ...[options]: ServerRequestArgs<NoInfer<R>>
) {
  const client = yield* HttpClient.HttpClient;
  const query = options?.query === undefined ? "" : `?${new URLSearchParams(options.query).toString()}`;
  const base = HttpClientRequest.make(route.method)(`http://127.0.0.1:${port}${route.path}${query}`, { headers: options?.headers });
  const request = options?.body === undefined ? base : HttpClientRequest.bodyJsonUnsafe(base, options.body);
  const response = yield* client.execute(request).pipe(Effect.mapError(() => new ServerUnreachable()));
  if (response.status < 200 || response.status >= 300) {
    const raw = yield* response.json.pipe(Effect.orElseSucceed((): unknown => ({})));
    const refusal = Schema.decodeUnknownResult(StartupRefusal)(raw);
    if (Result.isSuccess(refusal)) return yield* new StartupDepsMissing({ items: refusal.success.items });
    const reported = yield* Schema.decodeUnknownEffect(ServerErrorBody)(raw).pipe(
      Effect.orElseSucceed((): { readonly error?: string } => ({})),
    );
    return yield* new ServerFailed({ message: reported.error ?? `サーバーがエラーを返しました: ${response.status}`, status: response.status });
  }
  return response;
});

const decodeServerBody = Effect.fnUntraced(function* <S extends Schema.Decoder<unknown>>(response: HttpClientResponse.HttpClientResponse, schema: S): Effect.fn.Return<S["Type"], ServerFailed, S["DecodingServices"]> {
  const unreadable = (reason: string) => new ServerFailed({ message: `サーバーの応答が読めません: ${reason}` });
  const text = yield* response.text.pipe(Effect.mapError((e) => unreadable(e.message)));
  return yield* Schema.decodeEffect(Schema.fromJsonString(Schema.Unknown))(text).pipe(
    Effect.flatMap(Schema.decodeUnknownEffect(schema)),
    Effect.mapError((e) => unreadable(decodeReason(e))),
  );
});

const requestServer = <R extends ServerRoute & { readonly response: Schema.Decoder<unknown> }>(
  port: number,
  route: R,
  ...args: ServerRequestArgs<NoInfer<R>>
): Effect.Effect<R["response"]["Type"], ServerUnreachable | ServerFailed | StartupDepsMissing, HttpClient.HttpClient> =>
  executeServerRequest(port, route, ...args).pipe(Effect.flatMap((response) => decodeServerBody(response, route.response)));

const forEachServerEvent = <A, R>(
  response: HttpClientResponse.HttpClientResponse,
  route: { readonly response: Schema.Decoder<A> },
  handle: (event: A) => Effect.Effect<void, ServerFailed, R>,
) =>
  response.stream.pipe(
    Stream.decodeText,
    Stream.splitLines,
    Stream.runForEach((line) => Schema.decodeEffect(Schema.fromJsonString(route.response))(line).pipe(
      Effect.mapError((error) => new ServerFailed({ message: `サーバーの応答が読めません: ${decodeReason(error)}` })),
      Effect.flatMap(handle),
    )),
    Effect.catchIf((error) => !Schema.is(ServerFailed)(error), (error) => Effect.fail(new ServerStreamClosed({ reason: String(error) }))),
  );

const loadScreens = Effect.fn("loadScreens")(function* (tsv: string) {
  const text = yield* readTextFile(tsv).pipe(Effect.mapError((e) => new CommandFailed({ message: `${tsv} が読めません: ${fileReason(e)}` })));
  const rows = yield* Effect.fromResult(parseSlides(text)).pipe(Effect.mapError((reason) => new CommandFailed({ message: `${tsv} が不正です: ${reason}` })));
  const converter = yield* ScreenJpeg;
  const fs = yield* FileSystem.FileSystem;
  const jpegFailed = (path: string, reason: string) => new CommandFailed({ message: `${path} を JPEG にできません: ${reason}` });
  const tmp = yield* fs.makeTempDirectoryScoped({ prefix: "live-mindmap-screens-" }).pipe(Effect.mapError((e) => new CommandFailed({ message: describe(e) })));
  const jpegPath = (index: number) => join(tmp, `${index}.jpg`);
  for (const [i, row] of rows.entries()) {
    const path = resolve(dirname(tsv), row.image);
    const bytes = yield* converter.toJpeg(path).pipe(Effect.mapError((e) => jpegFailed(path, e.message)));
    yield* fs.writeFile(jpegPath(i), bytes).pipe(Effect.mapError((e) => jpegFailed(path, e.message)));
  }
  return slideChanges(rows, (i) => fs.readFile(jpegPath(i)).pipe(Effect.mapError((e) => new CommandFailed({ message: `${jpegPath(i)} が読めません: ${e.message}` }))));
});

const replayableRemark = (decoded: (typeof RemarkEvent)["Type"]): PlaybackRemark =>
  decoded.raw !== undefined && decoded.words !== undefined ? { ...decoded.remark, raw: decoded.raw, words: decoded.words } : decoded.remark;

const recordedScreen = (fs: FileSystem.FileSystem, dir: string, decoded: (typeof ScreenEvent)["Type"], lineNo: number): Effect.Effect<PlaybackScreen<CommandFailed>, CommandFailed> => {
  const { start, image } = decoded;
  const recordedLines = decoded.ocrFailed === true ? { ocrFailed: decoded.ocrFailed } : decoded.lines === undefined ? {} : { lines: decoded.lines };
  if (image === null) return Effect.succeed({ start, image: null, ...recordedLines });
  const screensDir = resolve(dir, SCREENS_DIR);
  const path = resolve(screensDir, image);
  if (basename(image) !== image || dirname(path) !== screensDir) {
    return Effect.fail(new CommandFailed({ message: `${LOG_FILE} ${lineNo} 行目の image が screens/ 直下のファイル名ではありません: ${image}` }));
  }
  return Effect.succeed({
    start,
    ...recordedLines,
    image: {
      id: image,
      load: fs.readFile(path).pipe(Effect.mapError((e) => new CommandFailed({ message: `${path} が読めません: ${e.message}` }))),
    },
  });
};

const loadSessionLog = Effect.fn("loadSessionLog")(function* (dir: string) {
  const log = yield* readSessionLog(dir).pipe(orFileFailed);
  const { title, criteria, usage, agenda, carryover } = yield* startOf(log);
  const fs = yield* FileSystem.FileSystem;
  const remarks: PlaybackRemark[] = [];
  const vocabulary: (typeof VocabEvent)["Type"][] = [];
  const screens: PlaybackScreen<CommandFailed>[] = [];
  for (const decoded of yield* log.select([StartEvent, RemarkEvent, VocabEvent, ScreenEvent, ScreenOffEvent])) {
    switch (decoded.type) {
      case "remark":
        remarks.push(replayableRemark(decoded));
        break;
      case "vocab":
        vocabulary.push(decoded);
        break;
      case "screen":
        screens.push(yield* recordedScreen(fs, dir, decoded, log.lineOf(decoded)));
        break;
      case "screen-off":
        screens.push({ start: decoded.start, reason: decoded.reason });
        break;
    }
  }
  return { title, criteria, usage, agenda, carryover, remarks, screens, vocabulary };
});

const readTranscriptRemarks = Effect.fn("readTranscriptRemarks")(function* (transcript: string) {
  const text = yield* readTextFile(transcript).pipe(Effect.mapError((e) => new InvalidTranscriptFile({ path: transcript, reason: fileReason(e) })));
  const file = yield* Schema.decodeEffect(Schema.fromJsonString(TranscriptFile))(text).pipe(
    Effect.mapError((e) => new InvalidTranscriptFile({ path: transcript, reason: decodeReason(e) })),
  );
  return [...fromTranscript(file)];
});

const isDirectory = Effect.fn("isDirectory")(function* (path: string) {
  const fs = yield* FileSystem.FileSystem;
  return (yield* fs.exists(path)) && (yield* fs.stat(path)).type === "Directory";
}, orFileFailed);

const judgeFlag = Flag.String("judge").pipe(
  Flag.withDescription("判定のモデルの名前、または off（判定を使わない）。環境変数 LIVE_MINDMAP_JUDGE・設定の judge より優先。開始時に決め、途中で変えない"),
  Flag.optional,
);
const modelFlag = Flag.String("model").pipe(Flag.withDescription("設定した差分更新モデルの名前（環境変数・設定の既定値より優先）"), Flag.optional);
const localFlag = Flag.Boolean("local").pipe(Flag.withDescription("ローカルモードを求める（Apple Intelligence の子プロセスだけを使い、会議の中身を Mac の外に出さない。--model は apple だけ組み合わせられる）"), Flag.withDefault(false));

const recordPlayback = Effect.fn("recordPlayback")(function* (
  input: { title: string; criteria?: readonly string[]; usage?: SessionUsage; agenda?: Agenda; carryover?: Carryover; remarks: Iterable<PlaybackRemark>; screens: Iterable<PlaybackScreen<CommandFailed>>; realtime: boolean; vocabulary?: ReadonlyArray<(typeof VocabEvent)["Type"]>; pause?: "wait" | "fail"; writePaths?: boolean },
  model: ExecutableModel,
  send?: SendFrame,
) {
  const sessionsDir = yield* sessionsDirConfig;
  const dir = yield* createSessionDir(sessionsDir).pipe(Effect.mapError((e) => new CommandFailed({ message: describe(e) })));
  const carriedTerms = input.vocabulary?.flatMap((line) => line.words.filter((word) => word.source === "carried").map((word) => word.surface)) ?? [];
  const { session, appendLog } = yield* openLoggedSession({ dir, title: input.title, criteria: input.criteria, usage: input.usage, agenda: input.agenda, carryover: input.carryover, send, model, carriedTerms });
  if (send !== undefined) yield* send({ type: "session-mode", local: model.local, session: basename(dir) });
  const updater = yield* DiffUpdater;
  const replaying = input.vocabulary === undefined
    ? session
    : yield* withReplayCorrection(session, {
        vocab: input.vocabulary,
        commonWords: yield* loadCommonWords(COMMON_WORDS_PATH).pipe(Effect.orDie),
        appendLog,
        ...(updater.judgeCorrection === undefined ? {} : { judgeCorrection: updater.judgeCorrection }),
      });
  return yield* Effect.uninterruptibleMask((restore) =>
    Effect.gen(function* () {
      const played = yield* Effect.exit(restore(playback(replaying, input.remarks, { ...(input.realtime ? { sleep: (ms: number) => Effect.sleep(ms) } : {}), screens: input.screens, ...(input.pause === undefined ? {} : { pause: input.pause }) })));
      if (Exit.isFailure(played)) {
        const failure = Cause.findError(played.cause);
        const interruptedWhilePaused = input.pause === "wait" && Result.isSuccess(failure) && Schema.is(PlaybackInterruptedWhilePaused)(failure.success);
        if (!interruptedWhilePaused) return yield* Effect.failCause(played.cause);
      }
      const json = yield* session.exportJson;
      const { paths } = yield* writeExportsAndCapture(dir, yield* session.snapshot, describe, new Map(Object.entries(json.speakerNames ?? {})), { summary: "off" }).pipe(
        Effect.mapError((e) => new CommandFailed({ message: e.message })),
      );
      if (input.writePaths === true) yield* write(paths.map((path) => `${path}\n`).join(""));
      return { dir, paths };
    }),
  );
});

const preparePlaybackUpdater = Effect.fnUntraced(function* (plan: UpdatePlan) {
  const selected = planModel(plan);
  const { updaterLayer, warnings } = yield* (yield* StartupChecks).prepare({ entry: "play", route: selected.route, plan });
  yield* writeWarnings(warnings);
  return updaterLayer;
});

const play = Command.make(
  "play",
  {
    model: modelFlag,
    judge: judgeFlag,
    local: localFlag,
    transcript: Argument.String("source").pipe(
      Argument.withDescription(
        "再生する文字起こしファイル（kanary transcribe の JSON）、または過去のセッションのフォルダ（log.jsonl を持つフォルダ）。"
          + "フォルダのときは、ログの発言と共有画面の変化（screen・screen-off）を元の時刻のまま流し、画像は元のフォルダの screens/ から読む。題名は元のログの最後の題名（start の行か、あとから変えた title の行）を使う。"
          + "発言は、ログの vocab の行（読み）・screen の lines・発言の raw と words から今の補正の規則で直し直す（読みのサブコマンドは呼ばない。判定による振り分けを使うときは、置き換え候補のある発言だけ判定モデルへ送る。raw と words の無い古い発言は直さない）",
      ),
    ),
    realtime: Flag.Boolean("realtime").pipe(
      Flag.withDescription("発言と共有画面の変化の時刻どおりに等速で再生する（既定は待ち時間なし）"),
      Flag.withDefault(false),
    ),
    screen: Flag.File("screen", { mustExist: true }).pipe(
      Flag.withDescription(
        "共有画面の一覧 slides.tsv（1 行目は見出し、列は start end slide image。start・end は会議の秒、image は tsv のあるフォルダからの PNG の相対パス）。"
          + "画面が変わった時刻の画像（隙間と最後の行の後は「なし」）を、発言より前に Claude へのメッセージへ添え、セッションのフォルダの screens/ とログに残す。"
          + "セッションのフォルダを渡したときは一緒に使えない",
      ),
      Flag.optional,
    ),
  },
  Effect.fn("play")(
    function* ({ realtime, screen, transcript, model, judge, local }) {
      const plan = yield* resolvePlan({ model: Option.getOrUndefined(model), judge: Option.getOrUndefined(judge), local });
      const selected = planModel(plan);
      const updaterLayer = yield* preparePlaybackUpdater(plan);
      return yield* Effect.gen(function* () {
        const port = yield* portConfig;
        const folder = yield* isDirectory(transcript);
        if (folder && Option.isSome(screen)) {
          return yield* new CommandFailed({ message: "セッションのフォルダと --screen は一緒に使えません" });
        }
        const recorded = folder ? yield* loadSessionLog(resolve(transcript)) : undefined;
        const screens: Iterable<PlaybackScreen<CommandFailed>> = recorded
          ? recorded.screens
          : Option.isSome(screen) ? yield* loadScreens(screen.value) : [];
        const listener = yield* openListener(port).pipe(
          Effect.mapError((e) => listenFailed(port, e)),
        );
        const send = yield* Effect.gen(function* () {
          yield* serveFeed;
          const viewers = yield* Viewers;
          yield* Effect.addFinalizer(() => viewers.drained);
          return yield* viewers.forSession;
        }).pipe(Effect.provide(listener));
        const remarks = recorded ? recorded.remarks : yield* readTranscriptRemarks(transcript);
        yield* recordPlayback({
          title: recorded ? recorded.title : basename(transcript).replace(/\.transcript\.json$/, ""),
          remarks, screens, realtime, pause: "wait", writePaths: true, ...(recorded ? { vocabulary: recorded.vocabulary, criteria: recorded.criteria, usage: recorded.usage, agenda: recorded.agenda, carryover: recorded.carryover } : {}),
        }, selected, send);
      }).pipe(Effect.provide(updaterLayer));
    },
    Effect.scoped,
    Effect.provide(StartupChecks.layer({ prepareUpdater: planLayer })),
  ),
).pipe(
  Command.withDescription(
    "録音サンプルの文字起こし、または過去のセッションのフォルダ（log.jsonl を持つフォルダ）を再生し、マップを組み立てる（既定は待ち時間なし、--realtime で等速）。"
      + "フォルダのときは、ログの発言と共有画面の変化を元の時刻のまま流し、新しいセッションのフォルダにライブと同じ形でログと screens/ を書く（発言は今の補正の規則で直し直す）。"
      + "再生中は WebSocket で、反映のたびにマップ全体をブラウザへ送る。"
      + "終わると、セッションのフォルダに map.md・map.json・map.drawnix・map.png・map.html を書き出し、そのパスを出す（play のセッションには録音が無いので map-audio.html は作らない）。"
      + "管理依存は入れる前に利用者に確認する",
  ),
);

const models = Command.make("models", {}, Effect.fn("models")(function* () {
  const entries = yield* configuredModels();
  const routes: Record<ExecutableModel["route"], string> = {
    claude: "Claude",
    apple: "子プロセス",
    "openai-compatible": "OpenAI 互換",
    chatgpt: "ChatGPT",
    antigravity: "Antigravity",
    devin: "Devin",
  };
  yield* write(["名前  経路  ローカル  使えるか", ...entries.map((model) =>
    `${model.name}  ${routes[model.route]}  ${model.local ? "はい" : "-"}  ${model.reason === undefined ? "はい" : `いいえ: ${model.reason}`}`,
  )].join("\n") + "\n");
})).pipe(Command.withDescription("モデルの名前・経路・ローカル可否・現在の利用可否を一覧する"));

const apps = Command.make(
  "apps",
  {},
  Effect.fn("apps")(function* () {
    const port = yield* portConfig;
    const list = yield* requestServer(port, ServerRoutes.apps);
    yield* write(JSON.stringify(list, null, 2) + "\n");
  }),
).pipe(Command.withDescription("会議アプリの一覧（JSON）を出す。常駐サーバー（pnpm dev）に頼む"));

const vocabFlag = Flag.File("vocab", { mustExist: true }).pipe(
  Flag.withDescription("利用者が足す語のファイル（1 行 1 語、表記\\t読み で読み指定可、空行は無視）。この語で発言を直す。足せるのは開始時だけ（resume では受け取らない）"),
  Flag.optional,
);
const criteriaFlag = Flag.File("criteria", { mustExist: true }).pipe(Flag.withDescription("判断軸のファイル（1 行に 1 軸、記載順が優先順）。開始時だけ指定できる"), Flag.optional);
const liveVocabFlag = Flag.File("vocab", { mustExist: true }).pipe(
  Flag.withDescription("利用者が足す語のファイル（1 行 1 語、表記\\t読み で読み指定可、空行は無視）。省略すると設定の start.vocab の本文。足せるのは開始時だけ"),
  Flag.optional,
);
const liveCriteriaFlag = Flag.File("criteria", { mustExist: true }).pipe(
  Flag.withDescription("判断軸のファイル（1 行に 1 軸、記載順が優先順）。省略すると設定の start.criteria の本文。開始時だけ指定できる"),
  Flag.optional,
);
const agendaFlag = Flag.File("agenda", { mustExist: true }).pipe(Flag.withDescription("会議の目的と議題のファイル（1 行目は `目的: ...`、2 行目から 1 行 1 議題、末尾に `(15分)` で予定時間）。開始時だけ指定できる"), Flag.optional);
const continueFlag = Flag.String("continue").pipe(Flag.withDescription("前回のセッションのフォルダ（または保存先直下の名前）。終了時の未決論点と未完了 TODO を持ち越しの枝に載せる"), Flag.optional);
const noAudioFlag = Flag.Boolean("no-audio").pipe(
  Flag.withDescription("トラックごとの録音（相手.m4a・自分.m4a）をセッションのフォルダに残さない。会議で共有画面を使うときは画面の動画も残さない（省略すると設定の start.audio、なければ残す）"),
  Flag.withDefault(false),
);
const titleFlag = Flag.String("title").pipe(Flag.withDescription("会議の名前（省略するとセッションの開始時刻）"), Flag.optional);
const lineList = (text: string) => text.split(/\r?\n/).map((line) => line.trim()).filter((line) => line !== "");

const readLineFile = Effect.fnUntraced(function* (vocab: Option.Option<string>) {
  if (Option.isNone(vocab)) return [];
  const text = yield* readTextFile(vocab.value).pipe(Effect.mapError((e) => new CommandFailed({ message: `${vocab.value} が読めません: ${fileReason(e)}` })));
  return lineList(text);
});

const configuredLines = Effect.fnUntraced(function* (flag: Option.Option<string>, configured: string | undefined) {
  if (Option.isSome(flag)) return yield* readLineFile(flag);
  return configured === undefined ? [] : lineList(configured);
});

const criteriaField = (criteria: readonly string[]) => criteria.length ? { criteria } : {};
const agendaField = (agenda: Agenda | undefined) => agenda === undefined ? {} : { agenda };

const readAgendaFile = Effect.fnUntraced(function* (path: Option.Option<string>) {
  if (Option.isNone(path)) return undefined;
  const text = yield* readTextFile(path.value).pipe(Effect.mapError((e) => new CommandFailed({ message: `${path.value} が読めません: ${fileReason(e)}` })));
  const parsed = parseAgendaText(text);
  if (!parsed.ok) return yield* new CommandFailed({ message: `${path.value}: ${parsed.reason}` });
  return parsed.agenda;
});

const readCarryover = Effect.fnUntraced(function* (session: Option.Option<string>) {
  if (Option.isNone(session)) return undefined;
  const input = session.value;
  const direct = resolve(input);
  const sessionsDir = yield* sessionsDirConfig;
  const named = basename(input) === input ? resolve(join(sessionsDir, input)) : undefined;
  const dir = (yield* isDirectory(direct))
    ? direct
    : named !== undefined && (yield* isDirectory(named))
      ? named
      : undefined;
  if (dir === undefined) return yield* new CommandFailed({ message: `セッションのフォルダがありません: ${input}` });
  const fs = yield* FileSystem.FileSystem;
  const exportPath = join(dir, EXPORT_FILE);
  const finalPath = join(dir, "map.json");
  const path = (yield* fs.exists(exportPath)) ? exportPath : (yield* fs.exists(finalPath)) ? finalPath : undefined;
  if (path === undefined) return yield* new CommandFailed({ message: `セッションのマップがありません: ${exportPath} または ${finalPath}` });
  const text = yield* readTextFile(path).pipe(Effect.mapError((e) => new CommandFailed({ message: `${path} が読めません: ${fileReason(e)}` })));
  const exported = yield* Schema.decodeEffect(Schema.fromJsonString(JsonExport))(text).pipe(
    Effect.mapError((e) => new CommandFailed({ message: `${path} が読めません: ${decodeReason(e)}` })),
  );
  const items = carryoverItemsFromExport(exported);
  return items.length === 0 ? undefined : { source: basename(dir), items };
});

const modelTransferHeaders = Effect.fnUntraced(function* (plan: UpdatePlan, port: number) {
  if (!needsTransferToken(plan)) return undefined;
  const sessionsDir = yield* sessionsDirConfig;
  const token = yield* readModelTransferToken(sessionsDir, port).pipe(
    Effect.mapError(() => new ServerFailed({ message: "モデル・判定の転送用トークンを読めません\nサーバーを起動し、保存先設定が CLI と同じか確かめてください" })),
  );
  if (!token) return yield* new ServerFailed({ message: "モデル・判定の転送用トークンが空です\nサーバーを起動し直してください" });
  return { [MODEL_TRANSFER_HEADER]: token };
});

type LiveStartFlags = {
  readonly model: Option.Option<string>;
  readonly judge: Option.Option<string>;
  readonly local: boolean;
  readonly title: Option.Option<string>;
  readonly noAudio: boolean;
  readonly vocab: Option.Option<string>;
  readonly criteria: Option.Option<string>;
  readonly agenda: Option.Option<string>;
  readonly continue: Option.Option<string>;
};

type LiveStartTarget =
  | { readonly kind: "meeting"; readonly app: Option.Option<string>; readonly noScreen: boolean; readonly screenPicker: boolean }
  | { readonly kind: "solo" }
  | { readonly kind: "room" };

const requestLiveStart = Effect.fnUntraced(function* (flags: LiveStartFlags, target: LiveStartTarget) {
  const location = yield* Effect.orDie(modelConfigLocation);
  const loaded = yield* loadModelConfig(location.configPath);
  const plan = yield* resolvePlanFrom(loaded, { model: Option.getOrUndefined(flags.model), judge: Option.getOrUndefined(flags.judge), local: flags.local });
  const defaults = startDefaultsFrom(loaded.config);
  const vocabulary = yield* configuredLines(flags.vocab, defaults.vocab);
  const axes = yield* configuredLines(flags.criteria, defaults.criteria);
  const agenda = yield* readAgendaFile(flags.agenda);
  const carryover = yield* readCarryover(flags.continue);
  const targetBody: { readonly solo: true } | { readonly room: true } | { readonly app: string; readonly screen: boolean; readonly screenPicker?: boolean } = yield* Effect.gen(function* () {
    if (target.kind === "solo") return { solo: true as const };
    if (target.kind === "room") return { room: true as const };
    const app = Option.getOrUndefined(target.app) ?? defaults.app;
    if (app === undefined) {
      return yield* new CommandFailed({ message: "会議アプリの bundle id がありません\n--app で指定するか、設定ファイルの start.app に書いてください" });
    }
    return { app, screen: target.noScreen ? false : target.screenPicker || defaults.screen, ...(target.screenPicker ? { screenPicker: true } : {}) };
  });
  const port = yield* portConfig;
  const headers = yield* modelTransferHeaders(plan, port);
  const { dir, warnings } = yield* requestServer(port, ServerRoutes.sessionStart, { body: {
    ...targetBody,
    title: Option.getOrUndefined(flags.title),
    audio: flags.noAudio ? false : defaults.audio,
    ...(vocabulary.length > 0 ? { vocab: vocabulary } : {}),
    ...criteriaField(axes),
    ...agendaField(agenda),
    ...(carryover === undefined ? {} : { carryover }),
    ...planBody(plan),
  }, headers });
  yield* writeWarnings(warnings ?? []);
  if ("app" in targetBody && isScreenBrowser(targetBody.app)) yield* Console.error("マップの表示は、会議のページと別のウィンドウで開いてください");
  return dir;
});

const start = Command.make(
  "start",
  {
    model: modelFlag,
    judge: judgeFlag,
    local: localFlag,
    app: Flag.String("app").pipe(Flag.withDescription("会議アプリの bundle id（例 us.zoom.xos。省略すると設定の start.app）"), Flag.optional),
    title: titleFlag,
    noAudio: noAudioFlag,
    noScreen: Flag.Boolean("no-screen").pipe(
      Flag.withDescription("共有画面を AI に渡さず、動画も残さない（取り込まない。省略すると設定の start.screen、なければ取り込む）"),
      Flag.withDefault(false),
    ),
    screenPicker: Flag.Boolean("screen-picker").pipe(
      Flag.withDescription("会議の開始時に macOS の画面選択 UI で撮るウィンドウまたはディスプレイを選ぶ（その回は start.screen=false より優先。選ばず閉じると会議アプリのウィンドウを使う）"),
      Flag.withDefault(false),
    ),
    vocab: liveVocabFlag,
    criteria: liveCriteriaFlag,
    agenda: agendaFlag,
    continue: continueFlag,
  },
  Effect.fn("start")(function* ({ app, noScreen, screenPicker, ...flags }) {
    if (noScreen && screenPicker) return yield* new CommandFailed({ message: "--no-screen と --screen-picker はいっしょに使えません" });
    const dir = yield* requestLiveStart(flags, { kind: "meeting", app, noScreen, screenPicker });
    yield* write(`${dir}\n`);
  }),
).pipe(
  Command.withDescription(
    "ライブのセッションを開始する。サーバーがヘルパーを起動し、セッションのフォルダを出す。同時に 1 つだけ。"
      + "管理依存は入れる前に利用者に確認する",
  ),
);

const solo = Command.make(
  "solo",
  {
    model: modelFlag,
    judge: judgeFlag,
    local: localFlag,
    title: titleFlag,
    noAudio: noAudioFlag,
    vocab: liveVocabFlag,
    criteria: liveCriteriaFlag,
    agenda: agendaFlag,
    continue: continueFlag,
  },
  Effect.fn("solo")(function* (flags) {
    const dir = yield* requestLiveStart(flags, { kind: "solo" });
    yield* write(`${dir}\n`);
  }),
).pipe(
  Command.withDescription(
    "会議アプリを指定しないで、自分のマイクだけの壁打ちセッションを開始する。サーバーがヘルパーを起動し、セッションのフォルダを出す。同時に 1 つだけ。"
      + "停止は stop、状態は status、再開は resume",
  ),
);

const room = Command.make(
  "room",
  {
    model: modelFlag,
    judge: judgeFlag,
    local: localFlag,
    title: titleFlag,
    noAudio: noAudioFlag,
    vocab: liveVocabFlag,
    criteria: liveCriteriaFlag,
    agenda: agendaFlag,
    continue: continueFlag,
  },
  Effect.fn("room")(function* (flags) {
    const dir = yield* requestLiveStart(flags, { kind: "room" });
    yield* write(`${dir}\n`);
  }),
).pipe(
  Command.withDescription(
    "会議アプリを指定しないで、部屋の音声を話者分離する対面会議のセッションを開始する。サーバーがヘルパーを起動し、セッションのフォルダを出す。同時に 1 つだけ。"
      + "停止は stop、状態は status、再開は resume",
  ),
);

const followRecorded = Effect.fnUntraced(function* (response: HttpClientResponse.HttpClientResponse, onStarted: (dir: string) => void) {
  const tty = yield* StdoutIsTty;
  let finished: Extract<RecordedEvent, { type: "finished" }> | undefined;
  let lastProgress: RecordedProgress | undefined;
  let drawing = false;
  const notify = (text: string) => tty && drawing
    ? Effect.sync(() => {
      drawing = false;
      process.stderr.write(`\r\x1b[K${text}\n`);
    })
    : Console.error(text);
  yield* forEachServerEvent(response, ServerRoutes.sessionRecorded, (event) => Effect.gen(function* () {
    switch (event.type) {
      case "started":
        onStarted(event.dir);
        yield* writeWarnings(event.warnings);
        break;
      case "progress": {
        lastProgress = event;
        const text = formatRecordedProgress(event);
        if (tty) {
          drawing = true;
          yield* Effect.sync(() => { process.stderr.write(`\r\x1b[K${text}`); });
        } else {
          yield* Console.error(text);
        }
        break;
      }
      case "audio-tracks":
        yield* notify(formatAudioTracksNotice(event.count));
        break;
      case "vocabulary-excluded":
        yield* notify(`語彙「${event.surfaces.join("、")}」はモデルなしでは読みを作れないため、今回の補正対象から除外します`);
        break;
      case "screen-off":
        yield* notify(formatScreenOffNotice());
        break;
      case "speaker-off":
        yield* notify(formatSpeakerOffNotice(event.reason));
        break;
      case "finished":
        finished = event;
        break;
    }
  })).pipe(Effect.ensuring(Effect.suspend(() => drawing ? Effect.sync(() => { process.stderr.write("\n"); }) : Effect.void)));
  return { finished, lastProgress };
});

const disconnectedFailure = (dir: string | undefined, reason: string | undefined) =>
  new ServerFailed({
    message: [
      `録画からのセッションが終わる前に接続が終了しました${reason === undefined ? "" : `: ${reason}`}`,
      ...(dir === undefined ? [] : [`途中までのセッションのフォルダ: ${dir}`]),
      "もう一度 cli recorded を呼べば、頭から組み直せます",
    ].join("\n"),
  });

const writeRecordedResult = Effect.fnUntraced(function* (
  dir: string | undefined,
  finished: Extract<RecordedEvent, { type: "finished" }>,
  lastProgress: RecordedProgress | undefined,
) {
  yield* writeWarnings((finished.warnings ?? []).map(oneLine));
  if (finished.ocrSummary.failed > 0) yield* Console.error(formatOcrSummary(finished.ocrSummary));
  yield* write([...(dir === undefined ? [] : [dir]), ...finished.paths].map((line) => `${line}\n`).join(""));
  if (finished.failure !== undefined) {
    const { code, signal, stderrTail } = finished.failure;
    const position = formatRecordedPosition(lastProgress?.position ?? 0, lastProgress?.duration ?? null);
    yield* Console.error(stderrTail.join("\n"));
    return yield* new CommandFailed({ message: `文字起こしのヘルパーが落ち続け、起動し直しを諦めました（${code ?? signal ?? "不明"}）。${position} まで組めたところで終えました` });
  }
});

const recordedTitleFlag = Flag.String("title").pipe(Flag.withDescription("会議の名前（省略するとファイル名。拡張子は除く）"), Flag.optional);

const recorded = Command.make(
  "recorded",
  {
    file: Argument.File("file", { mustExist: true }).pipe(Argument.withDescription("録画の音声（または動画）のファイル")),
    self: Flag.File("self", { mustExist: true }).pipe(
      Flag.withDescription("自分用の録音のファイル（音声または動画）。足すと、file を 相手、これを 自分 の 2 トラックで組む"),
      Flag.optional,
    ),
    noMap: Flag.Boolean("no-map").pipe(Flag.withDescription("モデルを使わず、補正・話者付きの発言だけを log.jsonl に保存する"), Flag.withDefault(false)),
    model: modelFlag,
    local: localFlag,
    title: recordedTitleFlag,
    judge: judgeFlag,
    vocab: vocabFlag,
    criteria: criteriaFlag,
    agenda: agendaFlag,
    realtime: Flag.Boolean("realtime").pipe(
      Flag.withDescription("発言と共有画面の変化を、音声の時刻どおりに等速で入れる（既定は待ち時間なし）"),
      Flag.withDefault(false),
    ),
  },
  Effect.fn("recorded")(function* ({ file, self, model, judge, local, title, vocab, criteria, agenda: agendaPath, realtime, noMap }) {
    if (noMap && (Option.isSome(model) || Option.isSome(judge) || local || realtime)) {
      return yield* new CommandFailed({ message: "--no-map と --model・--judge・--local・--realtime は併用できません" });
    }
    const vocabulary = yield* readLineFile(vocab);
    const axes = yield* readLineFile(criteria);
    const agenda = yield* readAgendaFile(agendaPath);
    const plan = noMap ? undefined : yield* resolvePlan({ model: Option.getOrUndefined(model), judge: Option.getOrUndefined(judge), local });
    const port = yield* portConfig;
    const headers = plan === undefined ? undefined : yield* modelTransferHeaders(plan, port);
    let dir: string | undefined;
    yield* Effect.scoped(Effect.uninterruptibleMask((restore) =>
      Effect.gen(function* () {
        const response = yield* restore(executeServerRequest(port, ServerRoutes.sessionRecorded, { body: {
          file: resolve(file),
          ...(Option.isSome(self) ? { selfFile: resolve(self.value) } : {}),
          title: Option.getOrUndefined(title),
          ...(vocabulary.length > 0 ? { vocab: vocabulary } : {}),
          ...criteriaField(axes),
          ...agendaField(agenda),
          ...(realtime ? { realtime } : {}),
          ...(plan === undefined ? { noMap: true } : planBody(plan)),
        }, headers }));
        const receiving = yield* Effect.forkScoped(Effect.interruptible(followRecorded(response, (started) => { dir = started; })));
        const waited = yield* Effect.exit(restore(Fiber.join(receiving)));
        let result: Effect.Success<ReturnType<typeof followRecorded>>;
        if (Exit.isSuccess(waited)) {
          result = waited.value;
        } else {
          if (!Cause.hasInterruptsOnly(waited.cause)) return yield* Effect.failCause(waited.cause);
          const stopped = yield* Effect.result(requestServer(port, ServerRoutes.sessionStop, { body: {} }));
          if (Result.isSuccess(stopped)) {
            yield* Fiber.interrupt(receiving);
            result = { finished: { type: "finished", ...stopped.success }, lastProgress: undefined };
          } else {
            result = yield* Fiber.join(receiving);
          }
        }
        if (result.finished === undefined || (dir === undefined && Exit.isSuccess(waited))) return yield* disconnectedFailure(dir, undefined);
        yield* writeRecordedResult(dir, result.finished, result.lastProgress);
        if (Exit.isFailure(waited)) return yield* Effect.failCause(waited.cause);
      }),
    )).pipe(
      Effect.catchTag("ServerStreamClosed", (closed) => Effect.fail(disconnectedFailure(dir, closed.reason))),
    );
  }),
).pipe(
  Command.withDescription(
    "--no-map はモデルの準備・鍵確認・呼び出しをせず、発言を log.jsonl に保存し、フォルダだけを出す。マップは後から cli play <フォルダ> で作れる。--model・--judge・--local・--realtime とは併用できない。日本語・略語・保存済みの読みは補正に使う。新しい英単語は読みなしで記録し、補正対象から外したことを知らせる。"
      + "音声 1 本（--self で自分用の 2 本目も）の録画から、常駐サーバーでセッションを組む。終わるまで待ち、進み具合（入れた位置 / 全体の長さ・マップの更新回数）を標準エラーに出す。"
      + "通常は、終わったらセッションのフォルダと map.* のパスを出す。Ctrl-C ではそこまでの分で終える。同時に 1 つだけ。"
      + "<file> の 相手 は話者を分けて「相手 A」のようなラベルで呼ぶ（話者分離のモデルが無いときは、話者を分けずに続けると標準エラーに知らせる）。"
      + "話者のラベルは会議全体で 8 人（自分を含む）まで。1 本の録音では自分も 1 人に数える。確実に分けたいときは --self で自分用の録音を足す",
  ),
);

const stop = Command.make(
  "stop",
  {
    summary: Flag.Literals("summary", ["brief", "alerts", "detail", "off"]).pipe(
      Flag.withDescription("会議の要約の型（brief / alerts / detail / off。省略すると設定の summary.style、なければ detail）"),
      Flag.optional,
    ),
    summaryNote: Flag.String("summary-note").pipe(
      Flag.withDescription("この回の要約にだけ添える注文（500字まで。省略すると設定の summary.note）"),
      Flag.optional,
    ),
    summaryDirection: Flag.String("summary-direction").pipe(
      Flag.withDescription("この回の要約図の方向性（誰が何のために読むか。省略すると設定の summary.direction）"),
      Flag.optional,
    ),
    summaryCriteria: Param.variadic(Flag.String("summary-criterion")).pipe(
      Param.withDescription("この回の要約図の良し悪しの指標（繰り返し指定。省略すると設定の summary.criteria）"),
    ),
  },
  Effect.fn("stop")(function* ({ summary, summaryNote, summaryDirection, summaryCriteria }) {
    const port = yield* portConfig;
    const body = {
      ...(Option.isSome(summary) ? { summary: summary.value } : {}),
      ...(Option.isSome(summaryNote) ? { summaryNote: summaryNote.value } : {}),
      ...(Option.isSome(summaryDirection) ? { summaryDirection: summaryDirection.value } : {}),
      ...(summaryCriteria.length > 0 ? { summaryCriteria } : {}),
    };
    const { paths, ocrSummary, kind, warnings } = yield* requestServer(port, ServerRoutes.sessionStop, { body });
    yield* writeWarnings((warnings ?? []).map(oneLine));
    if (kind === "live" && ocrSummary.failed > 0) yield* Console.error(formatOcrSummary(ocrSummary));
    yield* write(paths.map((path) => `${path}\n`).join(""));
  }),
).pipe(
  Command.withDescription(
    "ライブのセッションを終了し、map.md・map.json・map.drawnix・map.png・map-summary.svg・map-summary.png・map.html（録音があれば、その後に音声つきの map-audio.html も）を書き出して、そのパスを出す。要約は --summary で型を変えられる（off で作らない）。--summary-direction または --summary-criterion があるときは AI に図の配置も組ませ、要約の生成には差分更新と同じモデルを最大 3 回呼び（ないときは 1 回）、AI の描画は 90 秒で打ち切る",
  ),
);

const status = Command.make(
  "status",
  {},
  Effect.fn("status")(function* () {
    const port = yield* portConfig;
    const report: IntakeStatusReport = yield* requestServer(port, ServerRoutes.sessionStatus);
    const share = yield* requestServer(port, ServerRoutes.shareStatus);
    yield* write(formatIntakeStatus(report) + formatShareStatus(share));
  }),
).pipe(
  Command.withDescription(
    "取り込みの状態（動いている／途切れている／止まった／セッションなし）・セッションのフォルダ・"
      + "起動し直した回数・最後の途切れの時刻、差分更新の状態（動いている／一時停止／止まった）・一時停止の理由と次に試す時刻・最後の失敗と、閲覧の共有の状態（共有中／切れた／無し）・URL・許可の範囲を出す",
  ),
);

const titleCommand = Command.make(
  "title",
  { title: Argument.String("title").pipe(Argument.withDescription("新しい題名（前後の空白は除く。空にはできない）")) },
  Effect.fn("title")(function* ({ title }) {
    const port = yield* portConfig;
    yield* executeServerRequest(port, ServerRoutes.sessionTitle, { body: { title } });
  }),
).pipe(
  Command.withDescription(
    "進行中のセッションの題名（マップのルートの文字）を変える。変えた題名は開いているマップの画面にすぐ出て、stop で書き出す map.* にも載る。止めたあとのセッションの題名は変えられない",
  ),
);

const shareOpenBody = (anyone: boolean, mails: readonly string[]): typeof ServerRoutes.shareOpen.body["Encoded"] =>
  anyone ? { anyone: true } : mails.length > 0 ? { mails: [...new Set(mails)] } : {};

const share = Command.make(
  "share",
  {
    mails: Argument.String("mail").pipe(
      Argument.withDescription("閲覧を許すメール（a@example.com）かドメイン（*@example.com）。LIVE_MINDMAP_SHARE_ALLOW の既定の許可に足される"),
      Argument.variadic(),
    ),
    anyone: Flag.Boolean("anyone").pipe(
      Flag.withDescription("URL を知っていれば誰でも見られる閲覧の共有を開く"),
      Flag.withDefault(false),
    ),
    stop: Flag.Boolean("stop").pipe(
      Flag.withDescription("閲覧の共有を閉じる（共有していなくても成功する）"),
      Flag.withDefault(false),
    ),
  },
  Effect.fn("share")(function* ({ mails, anyone, stop }) {
    if (stop && anyone) return yield* new CommandFailed({ message: "--stop と --anyone は一緒に指定できません" });
    if (stop && mails.length > 0) return yield* new CommandFailed({ message: "--stop とメール・ドメインは一緒に指定できません" });
    if (anyone && mails.length > 0) return yield* new CommandFailed({ message: "--anyone とメール・ドメインは一緒に指定できません" });
    const port = yield* portConfig;
    const defaults = yield* shareAllowConfig;
    if (stop) {
      yield* requestServer(port, ServerRoutes.shareClose);
      return;
    }
    const response = yield* executeServerRequest(port, ServerRoutes.shareOpen, { body: shareOpenBody(anyone, [...defaults, ...mails]) });
    const outcome = yield* Schema.decodeUnknownEffect(ShareOpenOutcome)(response.headers[SHARE_OPEN_OUTCOME_HEADER]).pipe(
      Effect.mapError(() => new ServerFailed({ message: "サーバーの応答が読めません: 共有の結果を示すヘッダーがありません" })),
    );
    const status = yield* decodeServerBody(response, ServerRoutes.shareOpen.response);
    if (outcome === "already-open") return yield* new CommandFailed({ message: formatShareAlreadyOpen(status).trimEnd() });
    yield* write(formatShareOpened(status));
  }),
).pipe(
  Command.withDescription(
    "閲覧の共有を開き、URL・許可の範囲・稼働の保証が無い旨を出す（cli share <メール・ドメイン...>。LIVE_MINDMAP_SHARE_ALLOW の既定の許可に足す。誰でも見られてよいなら --anyone）。--stop で閉じる。セッションの終了でも閉じる",
  ),
);

const resume = Command.make(
  "resume",
  {},
  Effect.fn("resume")(function* () {
    const port = yield* portConfig;
    const { warnings } = yield* requestServer(port, ServerRoutes.sessionResume);
    yield* writeWarnings(warnings ?? []);
  }),
).pipe(
  Command.withDescription(
    "止まった状態（起動し直しを諦めた状態）から、ヘルパーを起動し直して同じセッションを続ける。"
      + "管理依存は入れる前に利用者に確認する",
  ),
);

const exportCommand = Command.make(
  "export",
  {
    format: Flag.Literals("format", ["md", "json", "agenda"]).pipe(
      Flag.withDescription("出す形式（md は Markdown、json は map.json と同じ内容、agenda は次回の --agenda 用）"),
      Flag.withDefault("md"),
    ),
  },
  Effect.fn("export")(function* ({ format }) {
    const sessionsDir = yield* sessionsDirConfig;
    const latest = yield* latestSessionDir(sessionsDir, EXPORT_FILE).pipe(orFileFailed);
    const path = join(latest, EXPORT_FILE);
    const text = yield* readTextFile(path).pipe(Effect.mapError(fileFailed));
    if (format === "json") {
      const raw = yield* Schema.decodeEffect(Schema.fromJsonString(Schema.Unknown))(text).pipe(
        Effect.mapError((e) => new CommandFailed({ message: `${path} が JSON として読めません: ${decodeReason(e)}` })),
      );
      yield* write(JSON.stringify(raw, null, 2) + "\n");
      return;
    }
    const exported = yield* Schema.decodeEffect(Schema.fromJsonString(JsonExport))(text).pipe(
      Effect.mapError((e) => new CommandFailed({ message: `${path} が読めません: ${decodeReason(e)}` })),
    );
    if (format === "agenda") {
      const agenda = agendaTextFromExport(exported);
      if (!agenda.ok) return yield* new CommandFailed({ message: agenda.reason });
      yield* write(agenda.text);
      return;
    }
    yield* write(toMarkdown(exported));
  }),
).pipe(Command.withDescription("最新のセッションのマップを標準出力に出す（既定は md。agenda は次回の --agenda に渡せる形。ファイルは作らない）"));

const restore = Command.make(
  "restore",
  {},
  Effect.fn("restore")(function* () {
    const sessionsDir = yield* sessionsDirConfig;
    const dir = yield* latestSessionDir(sessionsDir, LOG_FILE).pipe(orFileFailed);
    const log = yield* readSessionLog(dir).pipe(orFileFailed);
    const { events } = log;
    const session = yield* restoreSession(events).pipe(
      Effect.provide(
        Layer.mergeAll(
          Layer.succeed(DiffUpdater)(DiffUpdater.of({ update: () => Effect.die("restore では差分更新を呼べません") })),
          Layer.succeed(SessionLog)(SessionLog.of({ write: () => Effect.void, writeScreen: () => Effect.void, readScreen: () => Effect.die("restore は共有画面を読まない") })),
        ),
      ),
      Effect.catchTag("InvalidLogEvent", (error) => Effect.fail(log.brokenAt(error))),
    );
    const exported = yield* session.exportJson;
    const fs = yield* FileSystem.FileSystem;
    yield* fs.writeFileString(join(dir, EXPORT_FILE), JSON.stringify(exported)).pipe(orFileFailed);
    yield* updatePoolFromLog(sessionsDir, events, yield* loadCommonWords(COMMON_WORDS_PATH).pipe(Effect.orDie));
    yield* write(`${dir}\n`);
  }, Effect.scoped),
).pipe(Command.withDescription("最新のセッションのログから、差分更新を呼ばずにマップを戻す。終了の処理を通らなかったセッションの語は、語彙の溜まりにも入れる"));

const sessionLog = Effect.fnUntraced(function* (session: Option.Option<string>) {
  const dir = Option.isSome(session)
    ? resolve(session.value)
    : yield* Effect.gen(function* () {
        const sessionsDir = yield* sessionsDirConfig;
        return resolve(yield* latestSessionDir(sessionsDir, LOG_FILE).pipe(orFileFailed));
      });
  return yield* readSessionLog(dir).pipe(orFileFailed);
});

const review = Command.make(
  "review",
  {
    session: Argument.String("session").pipe(
      Argument.withDescription("見返し用の map.html（録音があれば map-audio.html も）を作り直すセッションのフォルダ（省略すると log.jsonl を持つ最新のセッション）"),
      Argument.optional,
    ),
    selfOnly: Flag.Boolean("self-only").pipe(
      Flag.withDescription("`自分` の声だけを埋め込んだ map-audio-自分.html だけを作る（map.html・map-audio.html は触らない。自分*.m4a が無ければ失敗する）"),
      Flag.withDefault(false),
    ),
  },
  Effect.fn("review")(function* ({ session, selfOnly }) {
    const { dir, events } = yield* sessionLog(session);
    if (selfOnly) {
      const variants = yield* selfReviewVariants(dir).pipe(Effect.mapError((e) => new CommandFailed({ message: describe(e) })));
      if (variants.length === 0) return yield* new CommandFailed({ message: `自分の録音がありません: ${dir}` });
      const self = yield* writeReviewPages(dir, events, variants).pipe(
        Effect.mapError((e) => new CommandFailed({ message: reviewWarning("map-audio-自分.html", describe(e)) })),
      );
      for (const { file, reason } of self.skipped) return yield* new CommandFailed({ message: reviewWarning(file, reason) });
      yield* write(self.paths.map((path) => `${path}\n`).join(""));
      return;
    }
    const { paths, skipped } = yield* Effect.gen(function* () {
      const variants = yield* reviewVariants(dir);
      return yield* writeReviewPages(dir, events, variants);
    }).pipe(
      Effect.mapError((e) => new CommandFailed({ message: reviewWarning("map.html", describe(e)) })),
    );
    for (const { file, reason } of skipped) yield* Console.error(reviewWarning(file, reason));
    yield* write(paths.map((path) => `${path}\n`).join(""));
  }),
).pipe(
  Command.withDescription(
    "セッションの log.jsonl から、見返し用の map.html を作り直してパスを出す。フォルダに録音（相手*.m4a・自分*.m4a）があれば、その後に音声つきの map-audio.html も作る。--self-only を付けると、自分*.m4a があるときだけ、自分の声だけを埋め込んだ map-audio-自分.html だけを作り（map.html・map-audio.html は触らない。上書きは確認しない。録音が無い・mix が失敗したら 0 以外で終わる）。--self-only なしでは、mix が失敗したら map-audio.html だけ諦めて、理由を標準エラーに出す。サーバーは要らない",
  ),
);


const summaryCommand = Command.make(
  "summary",
  {
    session: Argument.String("session").pipe(
      Argument.withDescription("要約図を作り直すセッションのフォルダ（省略すると log.jsonl を持つ最新のセッション）"),
      Argument.optional,
    ),
    style: Flag.Literals("style", ["brief", "alerts", "detail", "off"]).pipe(
      Flag.withDescription("要約の型（省略すると設定の summary.style）"),
      Flag.optional,
    ),
    note: Flag.String("note").pipe(
      Flag.withDescription("この作り直しにだけ添える注文（省略すると設定の summary.note）"),
      Flag.optional,
    ),
    direction: Flag.String("direction").pipe(
      Flag.withDescription("要約図の方向性（誰が何のために読むか。省略すると設定の summary.direction）"),
      Flag.optional,
    ),
    criteria: Param.variadic(Flag.String("criterion")).pipe(
      Param.withDescription("要約図の良し悪しの指標（繰り返し指定。省略すると設定の summary.criteria）"),
    ),
    model: modelFlag,
    local: localFlag,
  },
  Effect.fn("summary")(
    function* ({ session, style, note, direction, criteria, model, local }) {
      if (Option.isSome(style) && style.value === "off") {
        return yield* new CommandFailed({ message: "summary コマンドでは --style off は使えません。要約を作らないときは実行しないでください" });
      }
      const summaryOptions = {
        ...(Option.isSome(style) ? { summary: style.value } : {}),
        ...(Option.isSome(note) ? { summaryNote: note.value } : {}),
        ...(Option.isSome(direction) ? { summaryDirection: direction.value } : {}),
        ...(criteria.length > 0 ? { summaryCriteria: criteria } : {}),
      };
      if (!Schema.is(SessionStopBody)(summaryOptions)) {
        return yield* new CommandFailed({ message: "--note と --direction は各500字以内、--criterion は各180字以内で12件までです" });
      }
      const log = yield* sessionLog(session);
      const start = yield* startOf(log);
      const loggedModel = start.model?.name;
      const requestedModel = Option.isSome(model) ? model.value : local ? undefined : loggedModel;
      const plan = yield* resolvePlan({ ...(requestedModel === undefined ? {} : { model: requestedModel }), judge: "off", local });
      const summaryModel = planModel(plan);
      const updaterLayer = yield* preparePlaybackUpdater(plan);
      return yield* Effect.gen(function* () {
        const state = yield* restoreState(log.events).pipe(
          Effect.catchTag("InvalidLogEvent", (error) => Effect.fail(log.brokenAt(error))),
        );
        const snapshot = snapshotOf(state);
        const updater = yield* DiffUpdater;
        const fs = yield* FileSystem.FileSystem;
        const logPath = join(log.dir, LOG_FILE);
        const { paths, warnings } = yield* writeExportsAndCapture(log.dir, snapshot, describe, speakerNameMap(state.speakerNames), {
          ...summaryOptions,
          ...(updater.summarize === undefined ? {} : { summarize: updater.summarize }),
          ...(updater.summarizeVisual === undefined ? {} : { summarizeVisual: updater.summarizeVisual }),
          ...(updater.summaryVisualImages === undefined ? {} : { summaryVisualImages: updater.summaryVisualImages }),
          ...("model" in summaryModel ? { model: summaryModel.model } : {}),
          onlySummary: true,
          logUsage: (line) => fs.writeFileString(logPath, `${JSON.stringify({ at: logTimestamp(), ...line })}\n`, { flag: "a" }).pipe(
            Effect.mapError((cause) => new SessionWriteFailed({ path: logPath, cause })),
          ),
        }).pipe(Effect.mapError((error) => new CommandFailed({ message: error.message })));
        if (paths.length === 0 && warnings.length > 0) return yield* new CommandFailed({ message: "要約図を作り直せませんでした" });
        if (paths.length === 0 && updater.summarize === undefined) return yield* new CommandFailed({ message: "指定したモデルは要約に対応していません" });
        if (paths.length === 0) return yield* new CommandFailed({ message: "要約の設定が off です。--style を指定するか、設定の summary.style を変えてください" });
        yield* write(paths.map((path) => `${path}\n`).join(""));
      }).pipe(Effect.provide(updaterLayer));
    },
    Effect.scoped,
    Effect.provide(StartupChecks.layer({ prepareUpdater: planLayer })),
  ),
).pipe(
  Command.withDescription(
    "止めたセッションの log.jsonl から差分更新を呼ばずにマップを戻し、map-summary.svg・map-summary.png だけを作り直す。--direction や --criterion を変えると、AI が組む配置や図の種類を見比べられる。要約にはセッション開始時のモデル（--model で変更可）を使い、呼び出しは log.jsonl に記録する。サーバーは要らない",
  ),
);

const replayedRunDir = Effect.fnUntraced(function* (source: string, plan: UpdatePlan) {
  const recorded = yield* loadSessionLog(resolve(source));
  const { updaterLayer, warnings } = yield* (yield* StartupChecks).prepare({ entry: "play", route: planModel(plan).route, plan });
  yield* writeWarnings(warnings);
  return (yield* recordPlayback({ ...recorded, realtime: false, pause: "fail" }, planModel(plan)).pipe(
    Effect.catchTag("PlaybackPaused", (paused) => Effect.fail(new CommandFailed({ message: `差分更新が${paused.reason}で一時停止したため、欠けたマップを採点せず終了します` }))),
    Effect.provide(updaterLayer),
  )).dir;
}, Effect.provide(StartupChecks.layer({ prepareUpdater: planLayer })));

const evaluatedRun = Effect.fnUntraced(function* (fs: FileSystem.FileSystem, dir: string) {
  const path = join(dir, EXPORT_FILE);
  if (!(yield* pathExists(fs, path).pipe(orFileFailed))) return yield* new MissingRunExport({ path });
  const text = yield* readTextFile(path).pipe(Effect.mapError(fileFailed));
  const exp = yield* Schema.decodeEffect(Schema.fromJsonString(JsonExport))(text).pipe(
    Effect.mapError((e) => new CommandFailed({ message: `${path} が読めません: ${decodeReason(e)}` })),
  );
  const saved = yield* readSessionLog(dir).pipe(
    orFileFailed,
    Effect.catchTag("MissingSessionLog", () => Effect.succeed(undefined)),
  );
  if (saved === undefined) return { name: basename(dir), title: exp.root.text, exp };
  yield* restoreState(saved.events).pipe(Effect.mapError(saved.brokenAt));
  const schemas = [StartEvent, RemarkEvent, DiffEvent, SupplementEvent];
  const selected = Schema.is(Schema.Struct({ type: Schema.Literals(schemas.map((schema) => schema.fields.type.literal)) }));
  const raw = saved.events.filter(selected);
  const events = yield* saved.select(schemas);
  const timestamp = Schema.decodeUnknownEffect(Schema.Struct({ at: Schema.optionalKey(Schema.DateTimeUtcFromString) }));
  const log = yield* Effect.forEach(events, (event, index) => timestamp(raw[index]).pipe(
    Effect.map(({ at }) => ({ ...event, ...(at === undefined ? {} : { loggedAt: at }) })),
    Effect.mapError(() => new BrokenLogLine({ path: saved.path, line: saved.lineOf(event), kind: "event", reason: "at は実時刻の文字列で書く" })),
  ));
  return { name: basename(dir), title: exp.root.text, exp, log };
});

const evaluate = Command.make(
  "eval",
  {
    model: modelFlag,
    truth: Flag.File("truth").pipe(
      Flag.withDescription("正解ファイル（JSON）。形は core/evaluate.ts の Truth が正本"),
      Flag.optional,
    ),
    screenTruth: Flag.File("screen-truth").pipe(
      Flag.withDescription("共有画面の正解ファイル（JSON）。形は core/evaluate.ts の ScreenTruth が正本"),
      Flag.optional,
    ),
    sessions: Argument.String("session").pipe(
      Argument.withDescription("play で作ったセッションのフォルダ"),
      Argument.atLeast(1),
    ),
  },
  Effect.fn("eval")(function* ({ sessions, truth, screenTruth, model }) {
    const plan = Option.isSome(model) ? yield* resolvePlan({ model: model.value }) : undefined;
    const expected = Option.isNone(truth) ? undefined : yield* readTruthFile(truth.value);
    const screen = Option.isNone(screenTruth) ? undefined : yield* readScreenTruthFile(screenTruth.value);
    const fs = yield* FileSystem.FileSystem;
    const runs: Run[] = [];
    for (const source of sessions) {
      const dir = plan === undefined ? source : yield* replayedRunDir(source, plan).pipe(Effect.scoped);
      runs.push(yield* evaluatedRun(fs, dir));
    }
    const table = yield* formatTable(runs, expected, screen).pipe(
      Effect.catchTag("InvalidLogEvent", (e) => Effect.fail(new CommandFailed({ message: `log.jsonl の指標が数えられません: ${e.reason}` }))),
    );
    yield* write(table);
  }),
).pipe(
  Command.withDescription(
    "play で作ったランの指標を 1 ラン 1 行の表で出す。log.jsonl があれば、本文の書き換えの回数÷発言の数・1 ノードの書き換えの最多・話し中の兄弟の最多も出す（無ければ -）。--truth を渡すと決定・TODO の再現率と種別違い（正解が別の種別のノードとして出た数）も、--screen-truth を渡すと指す発言・うち記憶・話だけ・出てはいけないの列も出す"
      + "（当たる条件と 1 対 1 の数え方は core/evaluate.ts の matches・recall が持つ）。"
      + "--model を明示したときだけ元ログを選んだモデルで再生し、新しいランを評価する。指定なしでは環境変数・設定の default に関係なく保存済み結果を集計する",
  ),
);

const checkCommand = Command.make(
  "check",
  {
    for: Flag.Literals("for", ["start", "resume", "play", "recorded", "share"]).pipe(Flag.withDefault("start"), Flag.withDescription("確認する入口（既定 start）")),
    noScreen: Flag.Boolean("no-screen").pipe(Flag.withDefault(false)),
    noMap: Flag.Boolean("no-map").pipe(Flag.withDefault(false), Flag.withDescription("recorded のマップを作らない行を確認する（helper・speech-ja のみ）")),
  },
  Effect.fn("check")(function* ({ for: entry, noScreen, noMap }) {
    const report = yield* Effect.gen(function* () {
      if (entry === "share") {
        const checked = yield* requestServer(yield* portConfig, ServerRoutes.depsCheck, { query: { names: "cloudflared" } });
        const items = checked.map((item) => ({ ...item, need: "required" as const, install: `pnpm cli install ${item.name}` }));
        return { ready: missingItems(items).length === 0, items, warnings: [] };
      }
      if (entry === "resume") return yield* requestServer(yield* portConfig, ServerRoutes.check, { query: { for: "resume" } });
      if (entry === "recorded" && noMap) return yield* requestServer(yield* portConfig, ServerRoutes.check, { query: { for: entry, noMap: "true" } });
      const model = yield* resolveModelCandidate({});
      if (entry === "play") return yield* Effect.flatMap(StartupChecks, (checks) => checks.report({ entry, route: model.route })).pipe(Effect.provide(StartupChecks.layer({ prepareUpdater: planLayer })));
      if (entry === "recorded") return yield* requestServer(yield* portConfig, ServerRoutes.check, { query: { for: entry, route: model.route, noMap: "false" } });
      return yield* requestServer(yield* portConfig, ServerRoutes.check, { query: { for: entry, route: model.route, screen: String(!noScreen) } });
    });
    yield* write(JSON.stringify(report));
    if (missingItems(report.items).length > 0) return yield* new RequiredDepsMissing();
  }),
).pipe(Command.withDescription(
  "開始せず依存を JSON で確認する。--for start|resume|play|recorded|share（既定 start）。play はサーバーを使わず、resume は開始時モデルを使う。"
    + "recorded は既定でマップあり、--no-map で helper・speech-ja だけを確認する。recorded の確認には常駐サーバーが必要。"
    + "--for share は cloudflared を必須として確認する。共有の確認には常駐サーバーが必要。"
    + "管理依存は入れる前に利用者に確認する",
));

const installFromServer = Effect.fnUntraced(function* (send: ReturnType<typeof executeServerRequest>) {
    if (!(yield* StdoutIsTty)) yield* Console.error("時間がかかるので run_in_background で呼んでよい");
    const response = yield* send;
    let result: Extract<typeof ServerRoutes.depsInstall.response.Type, { type: "result" }> | undefined;
    yield* forEachServerEvent(response, ServerRoutes.depsInstall, (event) => Effect.gen(function* () {
      if (result !== undefined) return yield* new ServerFailed({ message: "完了後にイベントを受信しました" });
      switch (event.type) {
        case "progress": yield* Console.error(oneLine(event.message)); break;
        case "error": return yield* new ServerFailed({ message: event.message });
        case "result": result = event; break;
      }
    })).pipe(Effect.catchTag("ServerStreamClosed", (closed) => Effect.fail(new ServerFailed({ message: closed.reason }))));
    if (result === undefined) return yield* new ServerFailed({ message: "導入結果を受信する前に接続が終了しました" });
    yield* write(JSON.stringify(result.items));
});

const installCommand = Command.make(
  "install",
  { names: Argument.String("name").pipe(Argument.atLeast(1)) },
  Effect.fn("install")(function* ({ names }) {
    yield* installFromServer(executeServerRequest(yield* portConfig, ServerRoutes.depsInstall, { body: { names: names as typeof ServerRoutes.depsInstall.body["Encoded"]["names"] } }));
  }),
).pipe(Command.withDescription(
  "常駐サーバーに chromium・claude・cloudflared・speech-ja の導入を依頼し、進捗と導入した items を出す。"
    + "管理依存は入れる前に利用者に確認する",
));

const updateCommand = Command.make(
  "update",
  { names: Argument.Literals("name", ["chromium", "claude", "speech-ja"]).pipe(Argument.variadic()) },
  Effect.fn("update")(function* ({ names }) {
    const speech = names.includes("speech-ja");
    const managed = names.length === 0 ? ["chromium", "claude"] : names.filter((name) => name !== "speech-ja");
    if (managed.length > 0) {
      const port = yield* portConfig;
      const items = yield* requestServer(port, ServerRoutes.depsCheck, { query: { names: managed.join(",") } });
      const missing = names.length === 0 ? [] : items.filter((item) => item.state === "missing");
      if (missing.length > 0) return yield* new CommandFailed({ message: missing.map((item) => `未導入です。cli install ${item.name} で入れる`).join("\n") });
      const outdated = items.flatMap((item) => item.state === "outdated" && (item.name === "chromium" || item.name === "claude") ? [item.name] : []);
      if (outdated.length > 0) yield* installFromServer(executeServerRequest(port, ServerRoutes.update, { body: { names: outdated } }));
      else yield* write("[]");
    }
    if (speech) yield* Console.error("OS が更新するので不要");
  }),
).pipe(Command.withDescription("常駐サーバーに版違いの管理依存だけの更新を依頼する。名前を省くと全対象。speech-ja は OS が更新するので不要"));

const SERVER_EXIT_TIMEOUT_MS = 15_000;
const SERVER_EXIT_POLL_MS = 100;

const predatesServerStopRoute = (port: number) =>
  new CommandFailed({ message: `ポート ${port} のサーバーは server stop に対応していない版です。起動した端末で Ctrl-C で止めてください` });

const nativeGuiServerStatus = (port: number, commandName: string) =>
  requestServer(port, ServerRoutes.settings).pipe(
    Effect.catchTags({
      ServerUnreachable: () => Effect.fail(new CommandFailed({
        message: `設定サーバーにつながりません。pnpm dev で常駐サーバーを起動してから、もう一度 live-mindmap ${commandName} を実行してください`,
      })),
      ServerFailed: (failure) => failure.status === 404
        ? Effect.fail(new CommandFailed({ message: `ポート ${port} のサーバーはネイティブ GUI に対応していない版です。pnpm dev を起動し直してください` }))
        : Effect.fail(failure),
    }),
  );

export const checkStartGuiServer = (port: number) =>
  requestServer(port, ServerRoutes.sessionConfiguredStartCheck, { body: {} }).pipe(
    Effect.asVoid,
    Effect.catchTag("ServerFailed", (failure) => {
      // アプリ未設定などの入力エラーは開始画面で修正できる。
      if (failure.status === 400) return Effect.void;
      if (failure.status === 404) {
        return Effect.fail(new CommandFailed({ message: `ポート ${port} のサーバーは会議開始 GUI に対応していない版です。pnpm dev を起動し直してください` }));
      }
      return Effect.fail(new CommandFailed({
        message: `会議開始 GUI の対応状況を確認できませんでした: ${failure.message}\npnpm dev のログを確認してから、もう一度 live-mindmap start-gui を実行してください`,
      }));
    }),
  );

const openNativeGui = (tab: NativeGuiTab, commandName: string) => Effect.gen(function* () {
  const gui = makeLiveNativeGui(yield* ChildProcessSpawner.ChildProcessSpawner);
  const prepared = yield* gui.prepare(tab);
  const port = yield* portConfig;
  const status = yield* nativeGuiServerStatus(port, commandName);
  const location = yield* Effect.orDie(modelConfigLocation);
  const configProblem = yield* Effect.try({
    try: () => settingsConfigPathProblem(location.configPath, status.path),
    catch: (error) => new CommandFailed({
      message: `設定ファイルの場所を確かめられませんでした: ${describe(error)}
LIVE_MINDMAP_CONFIG の指定とファイルの権限を確かめてください`,
    }),
  });
  if (configProblem !== undefined) return yield* new CommandFailed({ message: configProblem });
  if (tab === "start") yield* checkStartGuiServer(port);
  const outcome = yield* gui.open(prepared, port, tab);
  yield* write(`${formatNativeGuiOutcome(outcome, tab)}\n`);
});

const settingsCommand = Command.make("settings", {}, () => openNativeGui("settings", "settings")).pipe(Command.withDescription(
  "ネイティブの設定 GUI を開く（macOS だけ）。常駐サーバー（pnpm dev）が必要。LIVE_MINDMAP_CONFIG を使うときは絶対パスが必要。GUI が閉じるのは待たない。すでに開いていれば新しいウィンドウは開かず成功する",
));

const startGuiCommand = Command.make("start-gui", {}, () => openNativeGui("start", "start-gui")).pipe(Command.withDescription(
  "ネイティブの会議開始 GUI を開く（macOS だけ）。常駐サーバー（pnpm dev）が必要。LIVE_MINDMAP_CONFIG を使うときは絶対パスが必要。GUI が閉じるのは待たない。すでに開いていれば新しいウィンドウは開かず成功する",
));

const serverStop = Command.make(
  "stop",
  {},
  Effect.fn("server stop")(function* () {
    const port = yield* portConfig;
    const sessionsDir = yield* sessionsDirConfig;
    const processes = yield* ServerProcess;
    const recorded = yield* orFileFailed(readServerPid(sessionsDir, port)).pipe(
      Effect.catchTag("BrokenServerPid", (e) => Effect.fail(new CommandFailed({ message: e.message }))),
    );
    const stopResponse = yield* requestServer(port, ServerRoutes.serverStop).pipe(
      Effect.catchTags({
        ServerUnreachable: () => Effect.succeed(undefined),
        ServerFailed: (failure) => failure.status === 404 ? Effect.fail(predatesServerStopRoute(port)) : Effect.fail(failure),
      }),
    );
    const plan = planServerStop({ stop: stopResponse, recorded, recordedAlive: recorded === undefined ? false : yield* processes.alive(recorded) });
    switch (plan.action) {
      case "not-running":
        if (plan.stale !== undefined) yield* orFileFailed(removeServerPid(sessionsDir, port));
        yield* write(`ポート ${port} のサーバーは動いていません\n`);
        return;
      case "unresponsive":
        return yield* new CommandFailed({
          message: `ポート ${port} のサーバーが応答しません。記録の pid ${plan.pid} が live-mindmap のサーバーか確かめてから止めてください（ps -p ${plan.pid} -o command=）`,
        });
      case "refuse":
        return yield* new CommandFailed({
          message: plan.reason === "transition"
            ? "セッションの開始・終了の処理中です。終わってから、もう一度 server stop を打ってください"
            : "セッションが進行中です。先に cli stop で書き出してから、もう一度 server stop を打ってください",
        });
      case "wait": {
        const exited = yield* processes.alive(plan.pid).pipe(
          Effect.repeat({ until: (alive) => !alive, schedule: Schedule.spaced(SERVER_EXIT_POLL_MS) }),
          Effect.timeoutOption(SERVER_EXIT_TIMEOUT_MS),
        );
        if (Option.isNone(exited)) return yield* new CommandFailed({ message: `サーバー（pid ${plan.pid}）が ${SERVER_EXIT_TIMEOUT_MS / 1000} 秒たっても終わりません` });
        yield* write(`サーバーを止めました（ポート ${port}、pid ${plan.pid}）\n`);
      }
    }
  }),
).pipe(Command.withDescription(
  "常駐サーバー（pnpm dev）を止める。LIVE_MINDMAP_PORT のポートで応答したサーバーに終了を依頼し、その PID が消えるまで待つ。"
    + "セッションが進行中なら断る（先に stop）。動いていなければ何もしない。pkill などで止めない",
));

const serverCommand = Command.make("server").pipe(
  Command.withDescription("常駐サーバー（pnpm dev）そのものの操作。止めるのは server stop"),
  Command.withSubcommands([serverStop]),
);

const skillCommand = Command.make("skill").pipe(
  Command.withDescription("エージェント向け skill と live-mindmap コマンドのリンクを管理する。サーバーは要らない"),
  Command.withSubcommands([
    Command.make(
      "install",
      {},
      Effect.fn("skill install")(function* () {
        yield* write(formatSkillInstall(yield* installSkill()));
      }),
    ).pipe(
      Command.withDescription(
        "~/.agents/skills/live-mindmap・~/.claude/skills/live-mindmap と ~/.local/bin/live-mindmap に symlink を作る（既存の symlink は置き換える。symlink 以外があれば何も変えずに終了コード 1）。サーバーは要らない",
      ),
    ),
    Command.make(
      "uninstall",
      {},
      Effect.fn("skill uninstall")(function* () {
        yield* write(formatSkillUninstall(yield* uninstallSkill()));
      }),
    ).pipe(
      Command.withDescription(
        "~/.agents/skills/live-mindmap・~/.claude/skills/live-mindmap の symlink だけを外す（~/.local/bin/live-mindmap は残す。symlink 以外があれば何も変えずに終了コード 1）。サーバーは要らない",
      ),
    ),
  ]),
);

const login = Command.make("login").pipe(Command.withSubcommands([
  Command.make("chatgpt", {}, () => loginChatgpt).pipe(Command.withDescription("システムブラウザで ChatGPT にサインインする")),
]));
const logout = Command.make("logout").pipe(Command.withSubcommands([
  Command.make("chatgpt", {}, () => logoutChatgpt).pipe(Command.withDescription("ChatGPT の保存済み資格情報を削除する")),
]));

const vocab = Command.make("vocab").pipe(Command.withSubcommands([
  Command.make(
    "list",
    {},
    Effect.fn("vocab list")(function* () {
      const path = vocabularyPoolPath(yield* sessionsDirConfig);
      const pool = yield* readPool(path).pipe(Effect.mapError((e) => new CommandFailed({ message: poolUnavailableMessage(e) })));
      yield* write(formatPoolTable(pool));
    }),
  ).pipe(Command.withDescription("全セッションをまたぐ語彙の溜まり（vocabulary.json）の語を表で出す（表記・読み・出どころ・最後に話されてからのセッション数・自動改善）。サーバーは要らない。ファイルは変えない")),
  Command.make(
    "forget",
    { word: Argument.String("word").pipe(Argument.withDescription("溜まりから消す語（表記が完全一致するもの）")) },
    Effect.fn("vocab forget")(function* ({ word }) {
      const path = vocabularyPoolPath(yield* sessionsDirConfig);
      const pool = yield* readPool(path).pipe(Effect.mapError((e) => new CommandFailed({ message: poolUnavailableMessage(e) })));
      const forgotten = forgetPoolWord(pool, word);
      if (forgotten === undefined) return yield* new CommandFailed({ message: `溜まりにありません: ${word}` });
      yield* writePool(path, forgotten).pipe(Effect.mapError((e) => new CommandFailed({ message: poolUnavailableMessage(e) })));
      yield* write(`溜まりから消しました: ${word}`);
    }),
  ).pipe(Command.withDescription("語を語彙の溜まりから消す（表記の完全一致）。効くのは次のセッションから。今のセッションの語彙と字幕は変わらない。サーバーは要らない。消した語も、次のセッションで話されるか --vocab で足されれば溜まりに戻る")),
]));

const readSpeakerVoicesOrFail = (path: string) =>
  readSpeakerVoices(path).pipe(Effect.mapError((e) => new CommandFailed({ message: speakerVoicesUnavailableMessage(e) })));

const speakerCommand = Command.make("speaker").pipe(
  Command.withDescription("次のセッションに名前を引き継ぐために残している声の特徴を見る・消す。サーバーは要らない"),
  Command.withSubcommands([
    Command.make(
      "list",
      {},
      Effect.fn("speaker list")(function* () {
        const path = yield* speakerVoicesPath;
        yield* write(formatSpeakerVoiceTable(yield* readSpeakerVoicesOrFail(path)));
      }),
    ).pipe(Command.withDescription("残している話者の声の特徴と名前を表で出す（声の特徴そのものは出さない）。サーバーは要らない。ファイルは変えない")),
    Command.make(
      "forget",
      { target: Argument.String("target").pipe(Argument.withDescription("消す話者の id（list の表示）または名前（同じ名前が 1 人だけのとき）")) },
      Effect.fn("speaker forget")(function* ({ target }) {
        const path = yield* speakerVoicesPath;
        const forgotten = yield* forgetStoredSpeakerVoice(path, target).pipe(Effect.mapError((e) => new CommandFailed({ message: speakerVoicesUnavailableMessage(e) })));
        if (forgotten === "ambiguous") return yield* new CommandFailed({ message: `複数の話者に当たります。list の id で指定してください: ${target}` });
        if (forgotten === undefined) return yield* new CommandFailed({ message: `残っている声の特徴にはありません: ${target}` });
        yield* write(`声の特徴を消しました: ${forgotten.name}`);
      }),
    ).pipe(Command.withDescription("残している話者の声の特徴と名前を消す（id は list の表示。名前は同じ名前が 1 人だけのとき）。効くのは次の照合から。サーバーは要らない")),
  ]),
);

const MISSING_CREDENTIALS_MESSAGE = [
  "CLOUDFLARE_ACCOUNT_ID と CLOUDFLARE_API_TOKEN の両方を環境変数に設定してください。",
  "API トークンは Cloudflare のダッシュボードで、Workers Admin（Workers の編集）の権限を 1 つだけ付けて作ります。",
  "アカウントが要る理由: アカウント無しの一時の置き場は 60 分・5 MiB までで使えないので、あなた自身のアカウントの workers.dev に置きます。",
].join("\n");
const DAY_MS = 24 * 60 * 60 * 1000;

const workerMayRemain = (name: string, cleanup: CloudflareFailed) =>
  `Worker ${name} が残っているかもしれません。Cloudflare のダッシュボードで消してください（削除の失敗: ${cleanup.detail}）`;

const withWorkerRollback = <A, R>(credentials: CloudflareCredentials, name: string, place: Effect.Effect<A, CommandFailed, R>) => {
  const rollback = deleteWorker(credentials, name).pipe(Effect.uninterruptible);
  return place.pipe(
    Effect.onInterrupt(() => rollback.pipe(Effect.catch((cleanup) => Console.error(workerMayRemain(name, cleanup))))),
    Effect.tapError((failure) =>
      rollback.pipe(Effect.mapError((cleanup) => new CommandFailed({ message: `${failure.message}\n${workerMayRemain(name, cleanup)}` }))),
    ),
  );
};

const STILL_THERE = "取り下げられなかった物は、まだ置き場にあります。--anyone で置いた物は、期限まで URL を知る誰でも見られます";
const WORKER_PREFIX = "lmm-";

const readRecords = readPublishRecords().pipe(Effect.mapError((e) => new CommandFailed({ message: describe(e) })));

// 記録の 1 件の Worker を消す。消すのは記録のアカウントの Worker。環境変数のアカウントで消すと、別のアカウントの物は 404（成功扱い）になり、消えていないのに消せた扱いになる
const deleteRecordedWorker = (record: PublishRecord, token: string) =>
  deleteWorker({ accountId: record.accountId, token }, record.name).pipe(Effect.match({ onSuccess: () => undefined, onFailure: (e) => e }));

const sweepExpiredPublishes = Effect.fn("publish.sweepExpired")(function* (token: string | undefined) {
  const now = yield* Clock.currentTimeMillis;
  const records = yield* readPublishRecords();
  const expired = expiredPublishedRecords(records, now);
  if (expired.length === 0) return;
  if (token === undefined) {
    yield* Console.error(`期限切れの後片付けができませんでした: 期限が過ぎた公開が ${expired.length} 件、置き場に残っています。資格情報が無いので消していません。次の公開・一覧・取り下げで消し直します。期限の後は 410 を返すので中身は見えません`);
    return;
  }
  const deleted: string[] = [];
  for (const record of expired) {
    const outcome = yield* deleteRecordedWorker(record, token);
    if (outcome === undefined) {
      deleted.push(record.name);
      yield* Console.error(`期限が過ぎたので置き場から消しました: ${record.url}`);
    } else {
      yield* Console.error(`期限切れの後片付けができませんでした: ${record.url}（${describeCloudflareFailure(outcome, "期限切れの後片付け")}）。次の公開・一覧・取り下げで消し直します`);
    }
  }
  if (deleted.length > 0) {
    yield* markRecordStatus(deleted, "expired").pipe(
      Effect.catch((e) => Console.error(`Worker は消しましたが、公開の記録を書き換えられませんでした。次の機会に直します: ${PlatformError.isPlatformError(e) ? fileReason(e) : describe(e)}`)),
    );
  }
}, Effect.catch((e) => Console.error(`期限切れの後片付けができませんでした: ${describe(e)}`)));

const publishList = Command.make(
  "list",
  { all: Flag.Boolean("all").pipe(Flag.withDescription("取り下げた物も含めて全部出す（既定は公開中だけ）"), Flag.withDefault(false)) },
  Effect.fn("publish list")(function* ({ all }) {
    const token = yield* cloudflareApiTokenConfig;
    yield* sweepExpiredPublishes(token);
    const records = yield* readRecords;
    const now = yield* Clock.currentTimeMillis;
    yield* write(formatPublishList(selectListedRecords(records, all), now, all));
    const accountId = yield* cloudflareAccountIdConfig;
    if (accountId === undefined || token === undefined) return;
    const known = new Set(records.map((record) => record.name));
    yield* listWorkerNames({ accountId, token }).pipe(
      Effect.flatMap((names) => writeWarnings(names.filter((name) => name.startsWith(WORKER_PREFIX) && !known.has(name)).map((name) => `記録に無い ${WORKER_PREFIX} の Worker がアカウントにあります（消していません）: ${name}`))),
      Effect.catch((e) => Console.error(`Worker の一覧を取れませんでした。記録に無い Worker は確かめていません: ${describeCloudflareFailure(e, "Worker の一覧の取得")}`)),
    );
  }),
).pipe(Command.withDescription("公開の記録（~/.live-mindmap/publish/records.jsonl）から、公開中の物を表で出す（URL・合言葉・期限・中身の段・元のセッション・状態）。--all で取り下げた物も出す。資格情報があれば、記録に無い lmm- の Worker を知らせるだけで消さない。サーバーもローカルモードも関係しない"));

const matchWithdrawTargets = Effect.fnUntraced(function* (records: ReadonlyArray<PublishRecord>, targets: ReadonlyArray<string>) {
  const found = new Map<string, PublishRecord>();
  let unmatched = 0;
  for (const target of targets) {
    const wanted = target.replace(/\/$/, "");
    const record = records.find((r) => r.name === wanted || r.url === wanted);
    if (record === undefined) {
      unmatched += 1;
      yield* Console.error(`記録にありません: ${target}`);
    } else found.set(record.name, record);
  }
  return { found: [...found.values()], unmatched };
});

const deletePublishedWorkers = Effect.fnUntraced(function* (records: ReadonlyArray<PublishRecord>, token: string) {
  const withdrawn: string[] = [];
  let failed = 0;
  for (const record of records) {
    const outcome = yield* deleteRecordedWorker(record, token);
    if (outcome === undefined) {
      withdrawn.push(record.name);
      yield* write(`取り下げました: ${record.url}`);
    } else {
      failed += 1;
      yield* Console.error(`取り下げられませんでした: ${record.url}（${describeCloudflareFailure(outcome, "取り下げ")}）`);
    }
  }
  return { withdrawn, failed };
});

const publishWithdraw = Command.make(
  "withdraw",
  { targets: Argument.String("target").pipe(Argument.withDescription("取り下げる Worker の名前か URL（1 つ以上）"), Argument.atLeast(1)) },
  Effect.fn("publish withdraw")(function* ({ targets }) {
    const accountId = yield* cloudflareAccountIdConfig;
    const token = yield* cloudflareApiTokenConfig;
    if (accountId === undefined || token === undefined) return yield* new CommandFailed({ message: `${MISSING_CREDENTIALS_MESSAGE}\n${STILL_THERE}` });
    yield* sweepExpiredPublishes(token);
    const records = yield* readRecords;
    const { found: matched, unmatched } = yield* matchWithdrawTargets(records, targets);
    const found = matched.filter((record) => record.status !== "expired");
    for (const record of matched) {
      if (record.status === "expired") yield* write(`期限が過ぎたので既に消してあります: ${record.url}`);
    }
    const { withdrawn, failed } = yield* deletePublishedWorkers(found, token);
    if (withdrawn.length > 0) {
      const remaining = unmatched > 0 || failed > 0 ? `\n${STILL_THERE}` : "";
      yield* markRecordStatus(withdrawn, "withdrawn").pipe(
        Effect.mapError((e) => new CommandFailed({ message: `Worker は消しましたが、公開の記録を書き換えられませんでした: ${PlatformError.isPlatformError(e) ? fileReason(e) : describe(e)}${remaining}` })),
      );
    }
    if (unmatched > 0 || failed > 0) return yield* new CommandFailed({ message: STILL_THERE });
  }),
).pipe(Command.withDescription("公開した Worker を、期限の前にすぐ消す（引数は名前か URL。1 つ以上）。記録の行は残し、状態を「取り下げた」にする。Cloudflare 側に既に無い（404）物は成功。記録に無い名前・URL や消せなかった物があれば 0 以外で返す。まとめて取り下げる口・セッション単位の口は無い。CLOUDFLARE_ACCOUNT_ID と CLOUDFLARE_API_TOKEN が要る。サーバーもローカルモードも関係しない"));
export class ConfirmationRequired extends Schema.TaggedError<ConfirmationRequired>()("ConfirmationRequired", {
  content: Schema.Literals(["remarks", "audio"]),
  anyone: Schema.Boolean,
}) {
  override get message(): string {
    return publishConfirmationMessage({ content: this.content, anyone: this.anyone });
  }
}

const publishVariant = (content: (typeof PUBLISH_CONTENTS)[number]): ReviewVariant =>
  content === "map" ? { file: "index.html", audio: false, mapOnly: true } : { file: "index.html", audio: content === "audio" };

const publishableSession = Effect.fnUntraced(function* (session: Option.Option<string>, content: (typeof PUBLISH_CONTENTS)[number]) {
  const log = yield* sessionLog(session);
  if (isLocal(log)) {
    return yield* new CommandFailed({ message: "ローカルモードのセッションは公開できません。会議の中身を Mac の外に出さないためです" });
  }
  if (content === "audio") {
    const variants = yield* reviewVariants(log.dir).pipe(Effect.mapError((e) => new CommandFailed({ message: describe(e) })));
    if (!variants.some((variant) => variant.audio)) return yield* new CommandFailed({ message: `録音がありません: ${log.dir}` });
  }
  return log;
});

const publishedMapHtml = Effect.fnUntraced(function* (log: SessionLogRead, content: (typeof PUBLISH_CONTENTS)[number]) {
  if (content === "map") yield* log.select([RemarkEvent, ScreenEvent]);
  const rendered = yield* renderReviewPages(log.dir, log.events, [publishVariant(content)]).pipe(
    Effect.catchTag("ReviewPageFailed", (e) => Effect.fail(new CommandFailed({ message: e.message }))),
    Effect.catchIf((e) => e instanceof Error, (e) => Effect.fail(new CommandFailed({ message: e.message }))),
  );
  for (const { file, reason } of rendered.skipped) return yield* new CommandFailed({ message: reviewWarning(file, reason) });
  return yield* Effect.try({ try: () => replaceHeadForPublish(rendered.pages[0]!.html), catch: (e) => new CommandFailed({ message: e instanceof Error ? e.message : String(e) }) });
});

const publish = Command.make(
  "publish",
  {
    session: Argument.String("session").pipe(
      Argument.withDescription("置くセッションのフォルダ（省略すると log.jsonl を持つ最新のセッション）"),
      Argument.optional,
    ),
    anyone: Flag.Boolean("anyone").pipe(Flag.withDescription("合言葉なしで、リンクを知る誰でも見られる形で置く（付けないと、製品が作った合言葉で暗号化して置き、URL と合言葉を出す）"), Flag.withDefault(false)),
    content: Flag.Literals("content", PUBLISH_CONTENTS).pipe(Flag.withDescription("置く中身の段（積み上げ式）。map = マップだけ（既定）、remarks = 発言の文字・共有画面の文字も、audio = 録音も（録音が無いセッションでは失敗）"), Flag.withDefault("map")),
    confirmed: Flag.Boolean("confirmed").pipe(Flag.withDescription("利用者に確かめて了解を得たことを示す。remarks・audio ではこれが無いと、何も置かずに終了コード 4 で止まる。map では効果がない"), Flag.withDefault(false)),
    days: Flag.String("days").pipe(Flag.withDescription(`置く期間の日数（1〜${PUBLISH_MAX_DAYS}）。省略すると ${PUBLISH_DEFAULT_DAYS} 日`), Flag.withDefault(String(PUBLISH_DEFAULT_DAYS))),
  },
  Effect.fn("publish")(function* ({ session, anyone, content, confirmed, days }) {
    const dayCount = /^\d+$/.test(days) ? Number(days) : Number.NaN;
    if (!(dayCount >= 1 && dayCount <= PUBLISH_MAX_DAYS)) return yield* new CommandFailed({ message: `--days は 1〜${PUBLISH_MAX_DAYS} の整数で指定してください: ${days}` });
    const log = yield* publishableSession(session, content);
    const { dir } = log;
    const accountId = yield* cloudflareAccountIdConfig;
    const token = yield* cloudflareApiTokenConfig;
    if (accountId === undefined || token === undefined) return yield* new CommandFailed({ message: MISSING_CREDENTIALS_MESSAGE });
    const credentials: CloudflareCredentials = { accountId, token };
    if (content !== "map" && !confirmed) return yield* new ConfirmationRequired({ content, anyone });
    yield* sweepExpiredPublishes(token);

    const mapHtml = yield* publishedMapHtml(log, content);
    const passphrase = anyone ? undefined : generatePassphrase();
    const html = passphrase === undefined
      ? mapHtml
      : lockedPublishPage(yield* Effect.tryPromise({ try: () => sealWithPassphrase(mapHtml, passphrase), catch: (e) => new CommandFailed({ message: `暗号化に失敗しました: ${describe(e)}` }) }));
    if (Buffer.byteLength(html, "utf8") > PUBLISH_MAX_ASSET_BYTES) {
      return yield* new CommandFailed({ message: `見返しの HTML が Cloudflare の上限（25 MiB）を超えています: ${Buffer.byteLength(html, "utf8")} バイト` });
    }

    const cloudflareFailed = (e: CloudflareFailed) => new CommandFailed({ message: describeCloudflareFailure(e) });
    const subdomain = yield* accountSubdomain(credentials).pipe(Effect.mapError(cloudflareFailed));
    const name = newWorkerName();
    const publishedAt = yield* Clock.currentTimeMillis;
    const expiresAt = publishedAt + dayCount * DAY_MS;
    const url = workerUrl(name, subdomain);
    yield* withWorkerRollback(
      credentials,
      name,
      Effect.gen(function* () {
        yield* deployWorker(credentials, name, html, publishWorkerScript(expiresAt)).pipe(Effect.mapError(cloudflareFailed));
        yield* appendPublishRecord({
          name, url, accountId, dir, level: content, anyone,
          ...(passphrase === undefined ? {} : { passphrase }),
          publishedAt: DateTime.formatIso(DateTime.makeUnsafe(publishedAt)), expiresAt: DateTime.formatIso(DateTime.makeUnsafe(expiresAt)), status: "published",
        }).pipe(Effect.mapError((e) => new CommandFailed({ message: `公開の記録を書けませんでした: ${PlatformError.isPlatformError(e) ? fileReason(e) : describe(e)}` })));
      }),
    );
    yield* write(`${url}\n期限: ${DateTime.formatIso(DateTime.makeUnsafe(expiresAt))}（${dayCount} 日後。期限の後は 410 を返します）\nURL にはアカウントのサブドメイン（${subdomain}）が出ます\n${passphrase === undefined ? "" : `合言葉: ${passphrase}\nURL と合言葉は別々に渡してください（合言葉は公開の記録 ~/.live-mindmap/publish/records.jsonl にも残ります）\n`}`);
  }),
).pipe(
  Command.withDescription(
    `セッションの見返しを、あなたの Cloudflare アカウントの workers.dev に期限つきで置き、URL・期限・URL に出るアカウントのサブドメイン（合言葉つきなら合言葉も）を出す。既定では製品が作った合言葉で暗号化して置き（置いた中身は Cloudflare からも読めない）、URL と合言葉を出す。--anyone を付けると合言葉なしで、リンクを知る誰でも見られる。期限は既定 ${PUBLISH_DEFAULT_DAYS} 日、--days で 1〜${PUBLISH_MAX_DAYS}。`
      + "--content で中身の段を選ぶ（積み上げ式）。map = マップだけ（既定。発言の文字・共有画面の文字は含めない）、remarks = 発言の文字・共有画面の文字も（map.html と同じ中身）、audio = 録音も（map-audio.html と同じ中身。録音が無いセッションでは失敗）。"
      + "発言の文字・録音を含む公開は、実行する前に利用者に確かめる。remarks・audio で --confirmed が無いと、何も置かずに終了コード 4 で止まり、確かめる内容を出すので、利用者に聞いて了解を得てから --confirmed を付けて実行し直す。map では --confirmed の有無で振る舞いは変わらない。"
      + "CLOUDFLARE_ACCOUNT_ID と CLOUDFLARE_API_TOKEN（Workers Admin の権限 1 つ）が要る。ローカルモードのセッションは拒む。サーバーは要らない。"
      + "サブコマンド: list（公開中の一覧）、withdraw（期限の前の取り下げ）",
  ),
  Command.withSubcommands([publishList, publishWithdraw]),
);

const root = Command.make("live-mindmap").pipe(
  Command.withDescription(
    "エージェント向け skill の導入: live-mindmap skill install\n"
      + "  会議の文字起こし・ライブのセッションから、議論のマインドマップを組み立てる（ADR 0003）。"
      + "exit code 3 = 開始に要るものが未導入。exit code 4 = 発言の文字・録音を含む公開で、利用者の確認（--confirmed）が無い",
  ),
  Command.withSubcommands([login, logout, vocab, speakerCommand, play, apps, start, startGuiCommand, solo, room, recorded, stop, status, titleCommand, share, resume, exportCommand, restore, review, summaryCommand, publish, evaluate, models, checkCommand, installCommand, updateCommand, settingsCommand, serverCommand, skillCommand]),
);

export const runCli = Command.runWith(root, { version: VERSION });

export const reportFailure = reportEntryFailure((failure) => {
  if (Schema.is(RequiredDepsMissing)(failure)) return Effect.void;
  if (Schema.is(ModelRefused)(failure) || Schema.is(ConfirmationRequired)(failure)) return Console.error(failure.message);
  return Console.error(isCliFailure(failure) ? (failure._tag === "UpdaterUnavailable" || failure._tag === "ChatgptUnavailable" || failure._tag === "ServerFailed" ? failureLine(failure) : oneLine(failureLine(failure))) : describe(failure));
});

export const teardown: Runtime.Teardown = exitCodeTeardown((failure) => (Schema.is(RequiredDepsMissing)(failure) || Schema.is(StartupDepsMissing)(failure) ? 3 : Schema.is(ConfirmationRequired)(failure) ? 4 : undefined));

if (import.meta.main) {
  const helper = resolveHelperPath(process.env);
  const screenJpegLayer = ScreenJpeg.layer.pipe(Layer.provide(NodeServices.layer));
  const audioMixLayer = "error" in helper
    ? AudioMix.unavailable(helper.error)
    : AudioMix.layer({ command: helper.path, args: [] }).pipe(Layer.provide(NodeServices.layer));
  const managedDeps = Layer.unwrap(Effect.gen(function* () {
    const root = yield* depsDirConfig;
    return ManagedDeps.layer({ root }).pipe(Layer.provide(NodeServices.layer));
  }));
  runCli(process.argv.slice(2)).pipe(
    Effect.tapCause(reportFailure),
    Effect.provide(Layer.mergeAll(managedDeps, NodeServices.layer, MapCapture.layer.pipe(Layer.provide(Playwright.layer.pipe(Layer.provide(managedDeps)))), ReviewBuild.layer.pipe(Layer.provide(NodeServices.layer)), audioMixLayer, screenJpegLayer, NodeHttpClient.layerUndici, AppleIntelligence.layer(appleCommand).pipe(Layer.provide(NodeChildProcessSpawner.layer), Layer.provide(NodeServices.layer)))),
    NodeRuntime.runMain({ disableErrorReporting: true, teardown }),
  );
}
