import { Cause, Console, Context, DateTime, Effect, Fiber, FileSystem, Layer, Queue, type Scope } from "effect";
import { dirname } from "node:path";
import { MapCapture } from "./capture.ts";
import { COMMON_WORDS_PATH, loadCommonWords } from "./commonWords.ts";
import type { UpdaterUnavailable } from "./updaterUnavailable.ts";
import type { ExecutableModel } from "./modelSelection.ts";
import { createSessionDir, ExportFilesFailed, openLoggedSession, openLoggedTranscriptSession, writeExportsAndCapture } from "./sessionFiles.ts";
import { type EmptyTitle, type SessionWriteFailed, DiffUpdater, DiffUpdateReason, emptySpeakerVoiceStore, type HelperPartial, type IntakeLogEvent, type SelfPauseLogEvent, type SettledRemark, type SpeakerLogEvent, type SpeakerNameLogEvent, uniqueSpeakerVoiceMatch, wordsForKatakana, type Track } from "./core/index.ts";
import { startPoolSession, updatePoolFromSession } from "./vocabularyPool.ts";
import { AudioMix } from "./audioMix.ts";
import { Readings } from "./readings.ts";
import { makeSessionVocabulary, modelReadings } from "./sessionVocabulary.ts";
import { recordedFeed, type RecordedFeed, type TrackEnds } from "./recordedFeed.ts";
import { directFeed, makeRemarkFlow, type Ending, type Feed, type Inlet } from "./remarkFlow.ts";
import type { Session } from "./core/index.ts";
import type { DiffUpdateStatusReport } from "./core/diffUpdate.ts";
import { ReviewBuild } from "./review.ts";
import { SpeakerNameRejected } from "./sessionFailure.ts";
import { errorMessage, fileReason } from "./truthFile.ts";
import { readSpeakerVoices, rememberSpeakerVoice, speakerVoicesPath, speakerVoicesUnavailableMessage } from "./speakerVoices.ts";
import type { NotIntakeFrame, SendFrame } from "./viewers.ts";

type Written = {
  paths: string[];
  warnings: ReadonlyArray<string>;
  ocrSummary: typeof import("./core/recordedProgress.ts").OcrSummary.Type;
};

type SinkBase = {
  diffUpdateStatus: Effect.Effect<DiffUpdateStatusReport | undefined>;
  writeFailure: Effect.Effect<SessionWriteFailed>;
  writeError: Effect.Effect<SessionWriteFailed | undefined>;
  dir: string;
  partial: (p: HelperPartial) => Effect.Effect<void, SessionWriteFailed>;
  final: (r: SettledRemark) => Effect.Effect<void, SessionWriteFailed>;
  screen: Inlet["screen"];
  screenOff: (off: { start: number; reason: "指定" | "許可なし" }) => Effect.Effect<void, SessionWriteFailed>;
  end: (ending: Ending) => Effect.Effect<{ writeOut: Effect.Effect<Written, ExportFilesFailed | SessionWriteFailed> }, SessionWriteFailed>;
  stopRelays: Effect.Effect<void>;
  speaker: (event: SpeakerLogEvent) => Effect.Effect<void, SessionWriteFailed>;
  speakersRenumbered: Effect.Effect<void, SessionWriteFailed>;
  nameSpeaker: (speaker: { label: string; name: string }) => Effect.Effect<void, SpeakerNameRejected | SessionWriteFailed>;
  retitle: (title: string) => Effect.Effect<void, EmptyTitle | SessionWriteFailed>;
  appendLog: (event: Exclude<IntakeLogEvent, SpeakerLogEvent> | SelfPauseLogEvent) => Effect.Effect<void, SessionWriteFailed>;
};

export type LiveSink = SinkBase & {
  interrupted: Effect.Effect<void, SessionWriteFailed>;
};

export type RecordedSink = SinkBase & {
  drainForRestart: Effect.Effect<TrackEnds, SessionWriteFailed>;
};

type SinkMode =
  | { noMap?: false; model: ExecutableModel; updaterLayer: Layer.Layer<DiffUpdater, UpdaterUnavailable> }
  | { noMap: true; model?: never; updaterLayer?: never };

export type OpenSessionSink = SinkMode & {
  dir: string;
  title: string | undefined;
  vocab?: ReadonlyArray<string> | undefined;
  criteria?: readonly string[];
  logShiftMs?: number;
  send: SendFrame<NotIntakeFrame>;
};

export type RecordedOptions = {
  realtime: boolean;
  excluded?: (surfaces: ReadonlyArray<string>) => Effect.Effect<void>;
  selfTrack?: boolean;
  progress: (progress: { position: number; rounds: number }) => Effect.Effect<void>;
  paused: (pause: { reason: DiffUpdatePauseReason; retryAt: number } | undefined) => Effect.Effect<void>;
};

type DiffUpdatePauseReason = typeof DiffUpdateReason["Type"];

const TRACKS: Track[] = ["相手", "自分"];

type SpeakerVoiceWork =
  | { readonly kind: "voice"; readonly label: string }
  | { readonly kind: "name"; readonly event: SpeakerNameLogEvent };

type SpeakerVoiceState = {
  latest: readonly number[];
  lastMatchAttempt?: readonly number[];
  matchedVoiceId?: string;
  matchedVoiceName?: string;
  persistedName?: string;
};

export const audioFileNames = (attempt: number): string[] => TRACKS.map((track) => (attempt > 1 ? `${track}-${attempt}.m4a` : `${track}.m4a`));

export class SessionSinks extends Context.Service<SessionSinks, {
  createDir: (sessionsDir: string, at?: DateTime.DateTime) => Effect.Effect<string, ExportFilesFailed>;
  open: (args: OpenSessionSink & { noMap?: false }) => Effect.Effect<LiveSink, SessionWriteFailed, Scope.Scope>;
  openRecorded: (args: OpenSessionSink & { recorded: RecordedOptions }) => Effect.Effect<RecordedSink, SessionWriteFailed, Scope.Scope>;
}>()("live-mindmap/server/SessionSinks") {
  static readonly layer: Layer.Layer<SessionSinks, never, MapCapture | ReviewBuild | AudioMix | Readings | FileSystem.FileSystem> =
    Layer.effect(SessionSinks)(
      Effect.gen(function* () {
        const exportServices = Context.pick(MapCapture, ReviewBuild, AudioMix, FileSystem.FileSystem)(
          yield* Effect.context<MapCapture | ReviewBuild | AudioMix | FileSystem.FileSystem>(),
        );
        const readings = yield* Readings;
        const commonWords = yield* loadCommonWords(COMMON_WORDS_PATH).pipe(Effect.provideContext(exportServices), Effect.orDie);
        const openSink = Effect.fnUntraced(function* <F extends Feed & { observe?: RecordedFeed["observe"] }>(
          args: OpenSessionSink,
          captions: "途中結果から" | "入れた発言だけ",
          makeFeed: (session: Session, inlet: Inlet) => Effect.Effect<F, never, Scope.Scope>,
          excluded?: RecordedOptions["excluded"],
        ) {
          const { dir, title, vocab, criteria, logShiftMs, send } = args;
          // updater を開く。Layer はメモ化されるので、Layer.fresh でセッションごとに別の実体にする（query を使い回さない）。
          const updaterContext = args.noMap === true ? undefined : yield* Layer.build(Layer.fresh(args.updaterLayer)).pipe(Effect.orDie);
          const baseUpdater = updaterContext === undefined ? undefined : Context.get(updaterContext, DiffUpdater);
          const started = yield* startPoolSession(dirname(dir)).pipe(Effect.provideContext(exportServices));
          const voicePath = yield* speakerVoicesPath.pipe(Effect.orDie);
          const carryoverVoices = yield* readSpeakerVoices(voicePath).pipe(
            Effect.catch((error) => Effect.as(Console.error(speakerVoicesUnavailableMessage(error)), emptySpeakerVoiceStore)),
            Effect.provideContext(exportServices),
          );
          const voiceWork = yield* Queue.unbounded<SpeakerVoiceWork, Cause.Done>();
          const voiceStates = new Map<string, SpeakerVoiceState>();
          const voiceNames = new Map<string, string>();
          let observe: RecordedFeed["observe"] | undefined;
          const loggedOptions = {
            dir,
            title,
            criteria,
            logShiftMs,
            carriedTerms: started?.words.map((word) => word.surface) ?? [],
            send: (frame: NotIntakeFrame) => Effect.gen(function* () {
              yield* send(frame);
              if ("type" in frame && frame.type === "diff-update" && observe !== undefined) yield* observe(frame);
            }),
            onDiff: Effect.suspend((): Effect.Effect<void> => flow.captionsChanged),
            onSpeakerName: (event: SpeakerNameLogEvent) => Effect.gen(function* () {
              voiceNames.set(event.label, event.name);
              yield* Queue.offer(voiceWork, { kind: "name", event });
            }),
          };
          const { session, appendLog: appendRecordedLog, writeFailure, writeError } = yield* (args.noMap === true
            ? openLoggedTranscriptSession(loggedOptions)
            : openLoggedSession({ ...loggedOptions, model: args.model }).pipe(Effect.provideService(DiffUpdater, baseUpdater!))).pipe(Effect.provideContext(exportServices));
          if (started !== undefined) yield* appendRecordedLog({ type: "vocab-pool", session: started.session });
          const vocabulary = yield* makeSessionVocabulary({
            read: modelReadings(baseUpdater?.katakana, readings),
            commonWords,
            log: appendRecordedLog,
            carried: started?.words ?? [],
            ...(args.noMap === true && excluded !== undefined ? { excluded: (surfaces: ReadonlyArray<string>) => {
              const words = wordsForKatakana(surfaces);
              return words.length === 0 ? Effect.void : excluded(words);
            } } : {}),
          });
          yield* vocabulary.addUser(vocab ?? []).pipe(Effect.asVoid);
          const applyInheritedNames = Effect.suspend(() => {
            const entries = [...voiceStates].filter(([, state]) => state.matchedVoiceId === undefined && state.lastMatchAttempt !== state.latest);
            if (entries.length === 0) return Effect.void;
            return Effect.forEach(entries, ([label, state]) => {
              state.lastMatchAttempt = state.latest;
              const match = uniqueSpeakerVoiceMatch(carryoverVoices, state.latest);
              if (match === undefined) return Effect.void;
              state.matchedVoiceId = match.voice.id;
              state.matchedVoiceName = match.voice.name;
              return session.nameSpeaker({ label, name: match.voice.name, source: "引き継ぎ" });
            }, { discard: true });
          });
          const flow = yield* makeRemarkFlow({
            session: {
              push: (remark, original, wordTimes) => Effect.andThen(applyInheritedNames, session.push(remark, original, wordTimes)),
              pushScreen: session.pushScreen,
              pushScreenOff: session.pushScreenOff,
              unreflectedRemarks: session.unreflectedRemarks,
            },
            correct: vocabulary.correct, speak: send,
            captions,
            speakers: {
              onVoice: (label, centroid) => {
                const state = voiceStates.get(label);
                if (state === undefined) {
                  voiceStates.set(label, { latest: centroid });
                } else {
                  state.latest = centroid;
                }
                Queue.offerUnsafe(voiceWork, { kind: "voice", label });
              },
            },
            feed: (inlet) => Effect.gen(function* () {
              const feed = yield* makeFeed(session, inlet);
              observe = feed.observe;
              return feed;
            }),
          });
          const rememberVoice = (name: string, centroid: readonly number[], updateId?: string) =>
            rememberSpeakerVoice(voicePath, name, centroid, updateId).pipe(
              Effect.catch((error) => Console.error(speakerVoicesUnavailableMessage(error))),
              Effect.provideContext(exportServices),
            );
          const persistVoice = (label: string, correction?: SpeakerNameLogEvent): Effect.Effect<void> =>
            Effect.suspend(() => {
              const state = voiceStates.get(label);
              const name = voiceNames.get(label);
              if (state === undefined || name === undefined || correction?.source === "引き継ぎ") return Effect.void;
              if (state.matchedVoiceId !== undefined && name === state.matchedVoiceName) return Effect.void;
              if (correction === undefined && state.persistedName === name) return Effect.void;
              state.persistedName = name;
              const updateId = correction !== undefined && correction.name === name && name !== state.matchedVoiceName ? state.matchedVoiceId : undefined;
              return rememberVoice(name, state.latest, updateId);
            });
          const processVoiceWork = (work: SpeakerVoiceWork): Effect.Effect<void> => {
            const label = work.kind === "name" ? work.event.label : work.label;
            const correction = work.kind === "name" ? work.event : undefined;
            return Effect.andThen(applyInheritedNames.pipe(Effect.catchTag("SessionWriteFailed", () => Effect.void)), persistVoice(label, correction));
          };
          const voiceWorker = yield* Effect.forkScoped(Effect.gen(function* () {
            for (;;) yield* processVoiceWork(yield* Queue.take(voiceWork));
          }).pipe(Effect.catchIf(Cause.isDone, () => Effect.void)), { startImmediately: true });
          yield* Effect.addFinalizer(() => Effect.gen(function* () {
            yield* Queue.end(voiceWork);
            yield* Fiber.join(voiceWorker);
          }));
          const sink: SinkBase = {
            diffUpdateStatus: args.noMap === true ? Effect.succeed(undefined) : session.diffUpdateStatus,
            writeFailure, writeError,
            dir,
            partial: flow.partial,
            final: flow.final,
            speaker: (event) => Effect.andThen(appendRecordedLog(event), flow.speaker(event)),
            speakersRenumbered: flow.renumbered,
            nameSpeaker: ({ label, name }) =>
              Effect.gen(function* () {
                if (!flow.labels().includes(label)) return yield* new SpeakerNameRejected({ reason: "ラベルがない" });
                if (name.trim() === "") return yield* new SpeakerNameRejected({ reason: "名前が空" });
                yield* session.nameSpeaker({ label, name, source: "手入力" });
              }),
            retitle: session.retitle,
            screen: (change) => captions === "途中結果から"
              ? Effect.andThen(flow.screen(change), vocabulary.addScreen(change.lines)).pipe(Effect.asVoid)
              : Effect.andThen(vocabulary.addScreen(change.lines, change.start), flow.screen(change)),
            screenOff: flow.screenOff,
            stopRelays: flow.stop,
            appendLog: appendRecordedLog,
            end: Effect.fnUntraced(function* (ending) {
              yield* flow.settle(ending);
              return { writeOut: Effect.gen(function* () {
                yield* applyInheritedNames;
                yield* session.flush;
                yield* applyInheritedNames;
                yield* vocabulary.settled;
                const failure = yield* writeError;
                if (failure !== undefined) return yield* failure;
                yield* updatePoolFromSession(dir, dirname(dir));
                const written = args.noMap === true ? { paths: [], warnings: [] } : yield* Effect.flatMap(
                  Effect.all([session.snapshot, session.exportJson]),
                  ([snapshot, json]) => writeExportsAndCapture(dir, snapshot, errorMessage, new Map(Object.entries(json.speakerNames ?? {}))),
                );
                return { ...written, ocrSummary: yield* flow.ocrSummary };
              }).pipe(
                Effect.provideContext(exportServices),
                Effect.mapError((error) => error._tag === "ExportFilesFailed" || error._tag === "SessionWriteFailed"
                  ? error
                  : new ExportFilesFailed({ message: `セッションを書き出せませんでした: ${dir}（${errorMessage(error)}）` })),
              ) };
            }),
          };
          return { sink, flow };
        });
        return SessionSinks.of({
          createDir: (sessionsDir, at) => createSessionDir(sessionsDir, at).pipe(
            Effect.provideContext(exportServices),
            Effect.mapError((error) => new ExportFilesFailed({ message: `セッションのフォルダを作れませんでした: ${sessionsDir}（${fileReason(error)}）` })),
          ),
          open: Effect.fnUntraced(function* (args) {
            const { sink, flow } = yield* openSink(args, "途中結果から", (_session, inlet) => directFeed(inlet));
            return { ...sink, interrupted: Effect.andThen(flow.drainForRestart, flow.clearSpeaking) };
          }),
          openRecorded: Effect.fnUntraced(function* ({ recorded, ...args }) {
            const { sink, flow } = yield* openSink(args, "入れた発言だけ", (session, inlet) => recordedFeed({
              realtime: recorded.realtime,
              noMap: args.noMap === true,
              selfTrack: recorded.selfTrack === true,
              session: {
                diffUpdate: session.diffUpdate,
                nextRetryAt: session.nextRetryAt,
                unreflectedCount: Effect.map(session.unreflectedRemarks, (remarks) => remarks.length),
                idle: session.idle,
                round: Effect.map(session.snapshot, (snapshot) => snapshot.round),
              },
              progress: recorded.progress,
              paused: recorded.paused,
            })(inlet), recorded.excluded);
            return {
              ...sink,
              drainForRestart: Effect.andThen(flow.drainForRestart, flow.feed.prepareRestart),
            };
          }),
        });
      }),
    );
}
