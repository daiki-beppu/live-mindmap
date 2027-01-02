import { Cause, Clock, Console, Context, DateTime, Effect, Exit, Fiber, Layer, Option, Queue, Ref, Result, Scope, Stream, SubscriptionRef } from "effect";
import { basename, parse } from "node:path";
import {
  type EmptyTitle,
  type BlindspotProposalMissing,
  type SessionWriteFailed,
  type RecordedEvent,
  type RecordedProgress,
  isScreenBrowser,
  makeMeetingTabNotice,
  SCREEN_NOTICE_MS,
  SCREEN_NOTICE_TEXT,
  INITIAL_SELF_PAUSE_STATE,
  TAP_NOTICE_TEXT,
  type HelperEvent,
  type IntakeStatusReport,
  type SelfPauseFrame,
  type SelfPauseState,
  type Track,
  type ReframeResult,
} from "./core/index.ts";
import { openIntake } from "./intakeAttempts.ts";
import { withoutFinalNewline } from "./consoleText.ts";
import { Helpers, HELPER_STOP_TIMEOUT_MS } from "./helpers.ts";
import {
  Aborted,
  IntakeNotStopped,
  NoSession,
  NotForRecordedSession,
  NotForRoomSession,
  ReframeFailed,
  ReframeUnsupported,
  RestartGaveUp,
  ServerStopping,
  SessionBusy,
  SessionTransition,
  type SessionFailure,
  type SpeakerNameRejected,
} from "./sessionFailure.ts";
import { planModel } from "./updatePlan.ts";
import { audioFileNames, SessionSinks, type LiveSink, type RecordedSink } from "./sessionSinks.ts";
import { Viewers, type NotIntakeFrame, type SendFrame } from "./viewers.ts";
import { StartupChecks } from "./startupChecks.ts";
import type { CheckReport } from "./managedDepsProtocol.ts";
import type { WriteExportsOptions } from "./sessionFiles.ts";

const criteriaNotice = (criteria: readonly string[] | undefined, local: boolean): string[] => local && criteria?.length ? ["ローカルモードでは判断軸を表示・保存しますが、ノードへの関係づけは行いません"] : [];

type SessionStartCommon = { title: string | undefined; audio: boolean; vocab: ReadonlyArray<string>; criteria?: readonly string[]; agenda?: import("./core/index.ts").Agenda; carryover?: import("./core/index.ts").Carryover; plan: import("./updatePlan.ts").UpdatePlan };
export type SessionStart = SessionStartCommon & ({ readonly solo?: false; app: string; screen: boolean; screenPicker?: boolean } | { readonly solo: true } | { readonly room: true });

type LaunchTarget =
  | { readonly kind: "meeting"; readonly app: string; readonly screen: boolean; readonly screenPicker?: boolean }
  | { readonly kind: "solo"; readonly screen: false }
  | { readonly kind: "room"; readonly screen: false };

const launchTarget = (input: SessionStart): LaunchTarget => {
  if ("room" in input) return { kind: "room", screen: false };
  if (input.solo === true) return { kind: "solo", screen: false };
  return { kind: "meeting", app: input.app, screen: input.screen, screenPicker: input.screenPicker };
};

export type RecordedStart = { file: string; selfFile?: string; title: string | undefined; vocab: ReadonlyArray<string>; criteria?: readonly string[]; agenda?: import("./core/index.ts").Agenda; realtime: boolean } & ({ noMap: true; plan?: never } | { noMap?: false; plan: import("./updatePlan.ts").UpdatePlan });

export class SessionsDir extends Context.Service<SessionsDir, string>()("live-mindmap/server/SessionsDir") {}

type IntakeKind = "running" | "interrupted" | "stopped";
type IntakeState = IntakeKind | "halted";
const INITIAL_INTAKE: IntakeKind = "running";
const intakeKind = (state: IntakeState): IntakeKind => state === "halted" ? "stopped" : state;

const showIntake = (intake: SubscriptionRef.SubscriptionRef<IntakeState>, send: SendFrame) =>
  Stream.runFoldEffect(Stream.map(SubscriptionRef.changes(intake), intakeKind), (): IntakeKind => INITIAL_INTAKE, (shown, status) =>
    status === shown ? Effect.succeed(shown) : Effect.as(send({ type: "intake", status }), status));

type Intake = Effect.Success<ReturnType<typeof openIntake>>;
type IntakeRun = Effect.Success<ReturnType<Intake["run"]>>;

type Live = {
  model: import("./modelSelection.ts").ExecutableModel;
  dir: string;
  audio: boolean;
  screen: boolean;
  room: boolean;
  noticeShown: Ref.Ref<boolean>;
  meetingTabNotice: Effect.Success<ReturnType<typeof makeMeetingTabNotice>>;
  sink: LiveSink;
  send: SendFrame<NotIntakeFrame>;
  controller: Intake;
  running: Ref.Ref<IntakeRun | undefined>;
  scope: Scope.Closeable;
  intake: SubscriptionRef.SubscriptionRef<IntakeState>;
  origin: Ref.Ref<string | undefined>;
  lastInterruptedAt: Ref.Ref<string | undefined>;
  selfPauseFrame: Ref.Ref<SelfPauseFrame>;
  selfPauseState: Ref.Ref<SelfPauseState>;
  reframeVoiceAt: Ref.Ref<number>;
  reframeVoiceSeq: Ref.Ref<number>;
};

type RecordedProgressState = { position: number; duration: number | null; rounds: number; paused?: RecordedPause };
type RecordedPause = NonNullable<RecordedProgress["paused"]>;

type Recorded = {
  local: boolean;
  dir: string;
  sink: RecordedSink;
  controller: Intake;
  running: Ref.Ref<IntakeRun | undefined>;
  scope: Scope.Closeable;
  events: Queue.Queue<RecordedEvent, Cause.Done>;
  progress: Ref.Ref<RecordedProgressState>;
  from: Ref.Ref<Partial<Readonly<Record<Track, number>>>>;
  announced: Ref.Ref<Announced>;
};

type Announced = { audioTracks: boolean; screenOff: boolean; speakerOff: boolean };

type State =
  | { kind: "idle"; installations: number }
  | { kind: "starting" }
  | { kind: "live"; live: Live }
  | { kind: "recorded"; recorded: Recorded }
  | { kind: "stopping" }
  | { kind: "shuttingDown" };

export type RecordedRun = { dir: string; warnings: ReadonlyArray<string>; events: Stream.Stream<RecordedEvent> };
export type ServerStopAdmission = "accepted" | "session" | "transition";

export class Sessions extends Context.Service<Sessions, {
  apps: Effect.Effect<unknown>;
  start: (input: SessionStart) => Effect.Effect<{ dir: string; warnings: ReadonlyArray<string> }, SessionFailure>;
  startRecorded: (input: RecordedStart) => Effect.Effect<RecordedRun, SessionFailure>;
  stop: Effect.Effect<{ paths: string[]; warnings: ReadonlyArray<string>; ocrSummary: typeof import("./core/recordedProgress.ts").OcrSummary.Type; kind: "live" | "recorded" }, SessionFailure>;
  stopWithOptions: (writeOptions?: WriteExportsOptions) => Effect.Effect<{ paths: string[]; warnings: ReadonlyArray<string>; ocrSummary: typeof import("./core/recordedProgress.ts").OcrSummary.Type; kind: "live" | "recorded" }, SessionFailure>;
  status: Effect.Effect<IntakeStatusReport>;
  resume: Effect.Effect<{ warnings: ReadonlyArray<string> }, SessionFailure>;
  checkResume: Effect.Effect<typeof CheckReport.Type, SessionFailure>;
  reserveDeps: Effect.Effect<void, SessionFailure, Scope.Scope>;
  acceptServerStop: Effect.Effect<ServerStopAdmission>;
  liveSession: Effect.Effect<{ readonly scope: Scope.Scope; readonly local: boolean }, SessionFailure>;
  setSelfPause: (paused: boolean) => Effect.Effect<void, SessionFailure>;
  setReframeVoice: (input: { readonly active: boolean; readonly at: number }) => Effect.Effect<void, SessionFailure>;
  setSpeakerName: (speaker: { label: string; name: string }) => Effect.Effect<void, SessionFailure | SpeakerNameRejected>;
  setTitle: (title: string) => Effect.Effect<void, SessionFailure | EmptyTitle>;
  rejectBlindspot: (id: string) => Effect.Effect<void, SessionFailure | BlindspotProposalMissing>;
  reframe: (instruction: string) => Effect.Effect<ReframeResult, SessionFailure | ReframeUnsupported | ReframeFailed>;
}>()("live-mindmap/server/Sessions") {
  static readonly layer: Layer.Layer<Sessions, never, Helpers | SessionSinks | SessionsDir | Viewers | StartupChecks> = Layer.effect(Sessions)(
    Effect.gen(function* () {
      const helpers = yield* Helpers;
      const sinks = yield* SessionSinks;
      const viewers = yield* Viewers;
      const sessionsDir = yield* SessionsDir;
      const checks = yield* StartupChecks;
      const serverScope = yield* Effect.scope;
      const stopTimeoutMs = yield* HELPER_STOP_TIMEOUT_MS;
      const state = yield* Ref.make<State>({ kind: "idle", installations: 0 });
      type Active = Extract<State, { kind: "live" | "recorded" }>;
      const currentImpl = Effect.fnUntraced(function* (need: "live" | "any", claim?: "stopping") {
        const claimed = yield* Ref.modify(state, (value): [Result.Result<Active, NoSession | ServerStopping | SessionTransition | NotForRecordedSession>, State] => {
          switch (value.kind) {
            case "idle":
              return [Result.fail(new NoSession()), value];
            case "starting":
            case "stopping":
              return [Result.fail(new SessionTransition()), value];
            case "shuttingDown":
              return [Result.fail(new ServerStopping()), value];
            case "recorded":
              if (need === "live") return [Result.fail(new NotForRecordedSession()), value];
              break;
            case "live":
              break;
          }
          return [Result.succeed(value), claim === "stopping" ? { kind: "stopping" } : value];
        });
        if (Result.isFailure(claimed)) return yield* claimed.failure;
        const target = claimed.success;
        return need === "live" && target.kind === "live" ? target.live : target;
      });
      function current(need: "live", claim?: "stopping"): Effect.Effect<Live, NoSession | ServerStopping | SessionTransition | NotForRecordedSession>;
      function current(need: "any", claim?: "stopping"): Effect.Effect<Active, NoSession | ServerStopping | SessionTransition>;
      function current(need: "live" | "any", claim?: "stopping"): Effect.Effect<Live | Active, NoSession | ServerStopping | SessionTransition | NotForRecordedSession> {
        return currentImpl(need, claim);
      }

      type Idle = Extract<State, { kind: "idle" }>;
      const claimIdle = (admit: (idle: Idle) => State | undefined): Effect.Effect<void, SessionFailure> =>
        Effect.flatten(Ref.modify(state, (value): [Effect.Effect<void, SessionFailure>, State] => {
          const next = value.kind === "idle" ? admit(value) : undefined;
          return next !== undefined
            ? [Effect.void, next]
            : [Effect.fail(value.kind === "live" || value.kind === "recorded" ? new SessionBusy() : value.kind === "shuttingDown" ? new ServerStopping() : new SessionTransition()), value];
        }));

      const reserveDeps = Effect.acquireRelease(
        claimIdle((idle) => ({ kind: "idle", installations: idle.installations + 1 })),
        () => Ref.update(state, (value): State => value.kind === "idle" ? { kind: "idle", installations: value.installations - 1 } : value),
      );

      const acceptServerStop = Ref.modify(state, (value): [ServerStopAdmission, State] => {
        switch (value.kind) {
          case "idle":
          case "shuttingDown":
            return ["accepted", { kind: "shuttingDown" }];
          case "starting":
          case "stopping":
            return ["transition", value];
          case "live":
          case "recorded":
            return ["session", value];
        }
      });

      const note = (text: string) => Console.error(withoutFinalNewline(text));

      const runReframeVoice = Effect.fn("sessions.runReframeVoice")(function* (live: Live, instruction: string, seq: number) {
        if ((yield* Ref.get(live.reframeVoiceSeq)) !== seq) return;
        yield* live.send({ type: "reframe", status: "running", instruction });
        const result = yield* Effect.result(live.sink.reframe(instruction));
        if ((yield* Ref.get(live.reframeVoiceSeq)) !== seq) return;
        if (Result.isFailure(result)) {
          yield* live.send({ type: "reframe", status: "failed", instruction, error: result.failure.message });
          return;
        }
        yield* live.send({ type: "reframe", status: "done", instruction, result: result.success });
      });

      const applyInstructionRemark = (live: Live, event: Extract<HelperEvent, { type: "instruction-remark" }>): Effect.Effect<void, SessionWriteFailed> => {
        const instruction = event.text.trim();
        if (instruction === "") return Effect.void;
        return Effect.flatMap(Ref.updateAndGet(live.reframeVoiceSeq, (seq) => seq + 1), (seq) => {
          if (instruction.length > 500) return live.send({ type: "reframe", status: "failed", instruction: instruction.slice(0, 500), error: "声の指示が長すぎます" });
          return Effect.asVoid(Effect.forkIn(runReframeVoice(live, instruction, seq), live.scope));
        });
      };

      const applyEvent = (live: Live, event: HelperEvent): Effect.Effect<void, SessionWriteFailed> => {
        switch (event.type) {
          case "origin":
            return Effect.andThen(
              Ref.update(live.origin, (origin) => origin ?? event.hostTime),
              live.send({ type: "tap-notice", text: null }),
            );
          case "instruction-partial":
            return Effect.void;
          case "instruction-remark":
            return applyInstructionRemark(live, event);
          case "remark": {
            const { type: _type, ...settled } = event;
            return live.sink.final(settled);
          }
          case "partial": {
            const { type: _type, ...partial } = event;
            return live.sink.partial(partial);
          }
          case "screen":
            return Effect.andThen(
              live.meetingTabNotice.screen({ start: event.start, hasImage: event.image !== null, meetingTabTitle: event.meetingTabTitle }),
              live.sink.screen({ start: event.start, image: event.image, lines: event.lines, ...(event.ocrFailed === true ? { ocrFailed: event.ocrFailed } : {}) }),
            );
          case "screen-off":
            return Effect.andThen(live.meetingTabNotice.screenOff,
              Effect.andThen(live.sink.screenOff({ start: event.start, reason: event.reason }), showScreenNotice(live)));
          case "tap-silent":
            return Effect.andThen(
              live.sink.appendLog({ type: "tap-silent", start: event.start }),
              live.send({ type: "tap-notice", text: TAP_NOTICE_TEXT }),
            );
          case "self-pause": {
            const frame: SelfPauseFrame = event.paused ? { type: "self-pause", paused: true, reason: event.reason } : { type: "self-pause", paused: false };
            return Effect.flatMap(
              Ref.modify(live.selfPauseFrame, (current): ["transition" | "reason" | "same", SelfPauseFrame] => [
                current.paused !== frame.paused ? "transition" : current.paused && frame.paused && current.reason !== frame.reason ? "reason" : "same",
                frame,
              ]),
              (change) =>
                change === "transition"
                  ? Effect.andThen(
                      live.sink.appendLog({ type: event.paused ? "self-paused" : "self-resumed", reason: event.reason, start: event.start }),
                      live.send(frame),
                    )
                  : change === "reason" ? live.send(frame) : Effect.void,
            );
          }
          case "self-pause-state": {
            const { type: _type, handled: _handled, ...state } = event;
            return Ref.set(live.selfPauseState, state);
          }
          case "file-duration":
          case "file-audio-tracks":
            return Effect.void;
          case "speaker":
          case "speaker-off":
          case "speaker-settled":
          case "speaker-mixed":
          case "speaker-centroid":
            return live.sink.speaker(event);
        }
      };

      const showScreenNotice = Effect.fnUntraced(function* (live: Live) {
        const first = yield* Ref.modify(live.noticeShown, (shown): [boolean, boolean] => [!shown, true]);
        if (!first) return;
        yield* live.send({ type: "screen-notice", text: SCREEN_NOTICE_TEXT });
        yield* Effect.forkIn(
          Effect.andThen(Effect.sleep(SCREEN_NOTICE_MS), live.send({ type: "screen-notice", text: null })),
          live.scope,
        );
      });

      const runLive = (live: Live, trigger: "auto" | "resume") => live.controller.run({
        trigger, exitZero: "restart", log: live.sink.appendLog,
        apply: (event) => applyEvent(live, event),
        observe: Effect.fnUntraced(function* (transition) {
          switch (transition.kind) {
            case "connected":
              if ((yield* live.controller.stats).attempt > 1) yield* live.sink.speakersRenumbered;
              break;
            case "crashed":
              yield* live.meetingTabNotice.reset;
              yield* live.sink.interrupted;
              yield* Ref.set(live.lastInterruptedAt, DateTime.formatIso(DateTime.makeUnsafe(yield* Clock.currentTimeMillis)));
              break;
            case "running":
            case "interrupted":
            case "stopped": {
              const kind = transition.kind;
              yield* SubscriptionRef.updateSome(live.intake, (state) => state === "halted" ? Option.none() : Option.some(kind));
            }
          }
        }),
      });

      const claimStart = claimIdle((idle) => idle.installations === 0 ? { kind: "starting" } : undefined);

      const openSession = <A>(body: (scope: Scope.Closeable, send: SendFrame<NotIntakeFrame>) => Effect.Effect<{
        active: Active;
        local: boolean;
        result: A;
        sessionId: string;
        beforePublish?: Effect.Effect<void, SessionFailure>;
        afterPublish?: Effect.Effect<void>;
      }, SessionFailure>): Effect.Effect<A, SessionFailure> => Effect.uninterruptibleMask((restore) => Effect.gen(function* () {
        yield* claimStart;
        return yield* Effect.gen(function* () {
          const scope = yield* Scope.fork(serverScope, "sequential");
          const send = yield* viewers.forSession.pipe(Scope.provide(scope));
          return yield* restore(Effect.gen(function* () {
            const opened = yield* body(scope, send);
            if (opened.active.kind === "live") yield* Effect.forkIn(showIntake(opened.active.live.intake, send), scope);
            if (opened.beforePublish !== undefined) yield* opened.beforePublish;
            yield* Ref.set(state, opened.active);
            if (opened.afterPublish !== undefined) yield* opened.afterPublish;
            yield* send({ type: "session-mode", local: opened.local, session: opened.sessionId, ...(opened.active.kind === "live" && opened.active.live.room ? { room: true } : {}) });
            return opened.result;
          })).pipe(Effect.onError(() => Scope.close(scope, Exit.void)));
        }).pipe(Effect.onExit((exit) => Exit.isFailure(exit) ? Ref.set(state, { kind: "idle", installations: 0 }) : Effect.void));
      }));

      const prepareMap = Effect.fnUntraced(function* (
        plan: SessionStart["plan"],
        options: { mode: "start"; screen: boolean } | { mode: "recorded" },
        scope: Scope.Closeable,
      ) {
        const model = planModel(plan);
        const prepared = yield* checks.prepare(options.mode === "start"
          ? { entry: "start", route: model.route, screen: options.screen, plan }
          : { entry: "recorded", route: model.route, noMap: false, plan }).pipe(Scope.provide(scope), Effect.provideService(Helpers, helpers));
        return { model, ...prepared };
      });

      const start = (input: SessionStart) => openSession((scope, send) => Effect.gen(function* () {
        const target = launchTarget(input);
        const { model, updaterLayer, warnings: preparedWarnings } = yield* prepareMap(input.plan, { mode: "start", screen: target.screen }, scope);
        const warnings = [...preparedWarnings, ...criteriaNotice(input.criteria, model.local)];
        const dir = yield* sinks.createDir(sessionsDir);
        const origin = yield* Ref.make<string | undefined>(undefined);
        const selfPauseState = yield* Ref.make<SelfPauseState>(INITIAL_SELF_PAUSE_STATE);
        const controller = yield* openIntake({
          scope,
          launchOptions: Effect.fnUntraced(function* (attemptNo) {
            const recording = {
              audio: input.audio ? { dir, attempt: attemptNo } : undefined,
              origin: yield* Ref.get(origin),
              selfPause: yield* Ref.get(selfPauseState),
            };
            switch (target.kind) {
              case "solo": return { kind: "solo", ...recording };
              case "room": return { kind: "room", audio: recording.audio, origin: recording.origin };
              case "meeting": return { kind: "run", app: target.app, screen: target.screen, screenPicker: target.screenPicker, ...recording };
            }
          }),
        }).pipe(Effect.provideService(Helpers, helpers));
        const sink = yield* sinks.open({ dir, title: input.title, vocab: input.vocab, criteria: input.criteria, usage: target.kind === "solo" ? "solo" : "meeting", agenda: input.agenda, carryover: input.carryover, model, updaterLayer, send }).pipe(Scope.provide(scope));
        if (!target.screen) yield* sink.screenOff({ start: 0, reason: "指定" });
        const live: Live = {
          model,
          dir,
          audio: input.audio,
          screen: target.screen,
          room: target.kind === "room",
          noticeShown: yield* Ref.make(false),
          meetingTabNotice: yield* makeMeetingTabNotice({ enabled: target.kind === "meeting" && target.screen && isScreenBrowser(target.app), notify: note }).pipe(Scope.provide(scope)),
          sink,
          send,
          scope,
          controller,
          running: yield* Ref.make<IntakeRun | undefined>(undefined),
          intake: yield* SubscriptionRef.make<IntakeState>(INITIAL_INTAKE),
          origin,
          lastInterruptedAt: yield* Ref.make<string | undefined>(undefined),
          selfPauseFrame: yield* Ref.make<SelfPauseFrame>({ type: "self-pause", paused: false }),
          selfPauseState,
          reframeVoiceAt: yield* Ref.make(0),
          reframeVoiceSeq: yield* Ref.make(0),
        };
        return {
          active: { kind: "live", live } satisfies Active,
          local: model.local,
          result: { dir, warnings },
          sessionId: basename(dir),
          beforePublish: Effect.gen(function* () {
            yield* Ref.set(live.running, yield* runLive(live, "auto"));
            yield* Effect.forkIn(Effect.gen(function* () {
              yield* sink.writeFailure;
              yield* SubscriptionRef.set(live.intake, "halted");
              yield* live.meetingTabNotice.stop;
              yield* controller.stop;
              yield* sink.stopRelays;
            }), scope);
          }),
        };
      }));

      const closeSession = Effect.fn("sessions.closeSession")(function* (sink: Pick<LiveSink, "stopRelays">, scope: Scope.Closeable) {
        yield* sink.stopRelays;
        yield* Scope.close(scope, Exit.void);
      }, Effect.ensuring(Ref.set(state, { kind: "idle", installations: 0 })));

      const publishProgress = ({ progress, events }: Pick<Recorded, "progress" | "events">) =>
        Effect.flatMap(Ref.get(progress), (current) => Queue.offer(events, { type: "progress", ...current }));

      const announceOnce = (recorded: Recorded, key: "audioTracks" | "screenOff" | "speakerOff") =>
        Ref.modify(recorded.announced, (announced): [boolean, Announced] => [!announced[key], { ...announced, [key]: true }]);

      const applyRecordedEvent = (recorded: Recorded, event: HelperEvent): Effect.Effect<void, SessionWriteFailed> => {
        switch (event.type) {
          case "instruction-remark":
          case "instruction-partial":
            return Effect.void;
          case "remark": {
            const { type: _type, ...settled } = event;
            return recorded.sink.final(settled);
          }
          case "partial": {
            const { type: _type, ...partial } = event;
            return recorded.sink.partial(partial);
          }
          case "file-duration":
            return Effect.andThen(Ref.update(recorded.progress, (p) => ({ ...p, duration: event.duration })), publishProgress(recorded));
          case "file-audio-tracks":
            return event.count > 1
              ? Effect.flatMap(announceOnce(recorded, "audioTracks"), (first) => first ? Queue.offer(recorded.events, { type: "audio-tracks", count: event.count }) : Effect.void)
              : Effect.void;
          case "screen":
            return recorded.sink.screen({ start: event.start, image: event.image, lines: event.lines, ...(event.ocrFailed === true ? { ocrFailed: event.ocrFailed } : {}) });
          case "screen-off":
            return Effect.flatMap(announceOnce(recorded, "screenOff"), (first) =>
              Effect.andThen(recorded.sink.screenOff({ start: event.start, reason: event.reason }), first ? Queue.offer(recorded.events, { type: "screen-off" }) : Effect.void));
          case "speaker":
          case "speaker-settled":
          case "speaker-mixed":
          case "speaker-centroid":
            return recorded.sink.speaker(event);
          case "speaker-off":
            return Effect.flatMap(announceOnce(recorded, "speakerOff"), (first) =>
              Effect.andThen(recorded.sink.speaker(event), first ? Queue.offer(recorded.events, { type: "speaker-off", reason: event.reason }) : Effect.void));
          case "origin":
          case "tap-silent":
          case "self-pause":
          case "self-pause-state":
            return Effect.void;
        }
      };

      const applyRecordedEventFrom = (recorded: Recorded, event: HelperEvent): Effect.Effect<void, SessionWriteFailed> =>
        event.type === "remark" || event.type === "partial"
          ? Effect.flatMap(Ref.get(recorded.from), (from) => from[event.track] !== undefined && event.start < from[event.track]! ? Effect.void : applyRecordedEvent(recorded, event))
          : applyRecordedEvent(recorded, event);

      const closeRecorded = (recorded: Recorded) => Effect.andThen(Queue.end(recorded.events), closeSession(recorded.sink, recorded.scope));

      const finishRecorded = Effect.fn("sessions.finishRecorded")(function* (recorded: Recorded, writeOut: Effect.Success<ReturnType<RecordedSink["end"]>>["writeOut"], failure: { code: number | null; signal: string | null; stderrTail: ReadonlyArray<string> } | undefined) {
        const { paths, ocrSummary, warnings } = yield* writeOut;
        yield* Queue.offer(recorded.events, { type: "finished", paths, ocrSummary, ...(warnings.length ? { warnings } : {}), ...(failure === undefined ? {} : { failure }) });
        return { paths, ocrSummary, warnings };
      });

      const concludeRecorded = Effect.fnUntraced(function* (recorded: Recorded, prepare: ReturnType<RecordedSink["end"]>, failure: { code: number | null; signal: string | null; stderrTail: ReadonlyArray<string> } | undefined) {
        const prepared = yield* Effect.exit(prepare);
        const claimed = yield* Ref.modify(state, (current): [boolean, State] =>
          current.kind === "recorded" && current.recorded === recorded ? [true, { kind: "stopping" }] : [false, current]);
        if (!claimed) return;
        const finishing = Exit.isFailure(prepared)
          ? Effect.andThen(note(`録画の取り込みの終了処理に失敗した: ${Cause.pretty(prepared.cause)}\n`), Effect.failCause(prepared.cause))
          : finishRecorded(recorded, prepared.value.writeOut, failure === undefined ? undefined : { code: failure.code, signal: failure.signal, stderrTail: [...failure.stderrTail] });
        yield* Effect.forkIn(finishing.pipe(Effect.ensuring(closeRecorded(recorded))), serverScope);
      });

      const startRecorded = (input: RecordedStart) => openSession((scope, send) => Effect.gen(function* () {
        const prepared = input.noMap === true
          ? { noMap: true as const, ...yield* checks.prepare({ entry: "recorded", noMap: true }).pipe(Effect.provideService(Helpers, helpers)) }
          : { noMap: false as const, ...yield* prepareMap(input.plan, { mode: "recorded" }, scope) };
        const warnings = [...prepared.warnings, ...criteriaNotice(input.criteria, !prepared.noMap && prepared.model.local)];
        // 録画 session の dir と logShiftMs は既存の壁時計ログ形式に合わせる。TestClock でずれると実ファイルの時刻と食い違う。
        const now = DateTime.nowUnsafe();
        const created = yield* helpers.creationDate(input.file).pipe(
          Effect.catchTag("HelperCreationDateFailure", (failure) =>
            Effect.as(note(`作成日時を読めないので、今の時刻でセッションを作ります: ${failure.message}\n`), null)),
        );
        const createdAt = created === null ? Option.none() : DateTime.make(created);
        const base = Option.getOrElse(createdAt, () => now);
        const dir = yield* sinks.createDir(sessionsDir, base);
        const from = yield* Ref.make<Partial<Readonly<Record<Track, number>>>>({});
        const controller = yield* openIntake({
          scope,
          launchOptions: (attemptNo) => Effect.map(Ref.get(from), (position) => ({
            kind: "transcribe-file", file: input.file, selfFile: input.selfFile,
            from: position, audioDir: attemptNo === 1 ? dir : undefined,
          })),
        }).pipe(Effect.provideService(Helpers, helpers));
        const events = yield* Queue.unbounded<RecordedEvent, Cause.Done>();
        const progress = yield* Ref.make<RecordedProgressState>({ position: 0, duration: null, rounds: 0 });
        const sink = yield* sinks.openRecorded({
          dir, title: input.title ?? parse(input.file).name, logShiftMs: DateTime.toEpochMillis(base) - DateTime.toEpochMillis(now),
          ...(prepared.noMap ? { noMap: true as const } : { model: prepared.model, updaterLayer: prepared.updaterLayer }), vocab: input.vocab, criteria: input.criteria, agenda: input.agenda, send,
          recorded: {
            realtime: input.realtime,
            excluded: (surfaces) => Effect.asVoid(Queue.offer(events, { type: "vocabulary-excluded", surfaces })),
            selfTrack: input.selfFile !== undefined,
            progress: ({ position, rounds }) =>
              Effect.andThen(
                Ref.update(progress, (p) => ({ ...p, position: Math.max(p.position, position), rounds })),
                publishProgress({ progress, events }),
              ),
            paused: Effect.fnUntraced(function* (pause) {
              const changedState = yield* Ref.modify(progress, (p): [boolean, RecordedProgressState] => {
                const { paused: before, ...rest } = p;
                return [(before !== undefined) !== (pause !== undefined), pause === undefined ? rest : { ...rest, paused: pause }];
              });
              if (changedState) yield* controller.send({ type: "reading-pause", paused: pause !== undefined });
              yield* publishProgress({ progress, events });
            }),
          },
        }).pipe(Scope.provide(scope));
        const recorded: Recorded = {
          local: prepared.noMap ? false : prepared.model.local,
          dir,
          sink,
          scope,
          controller,
          running: yield* Ref.make<IntakeRun | undefined>(undefined),
          events,
          progress,
          from,
          announced: yield* Ref.make({ audioTracks: false, screenOff: false, speakerOff: false }),
        };
        const running = yield* controller.run({
          trigger: "auto", exitZero: "finish", log: sink.appendLog,
          apply: (event) => applyRecordedEventFrom(recorded, event),
          observe: Effect.fnUntraced(function* (transition) {
            if (transition.kind === "crashed") yield* Ref.set(from, yield* sink.drainForRestart);
            if (transition.kind === "connected" && (yield* controller.stats).attempt > 1) yield* sink.speakersRenumbered;
          }),
        });
        yield* Ref.set(recorded.running, running);
        return {
          active: { kind: "recorded", recorded } satisfies Active,
          local: recorded.local,
          result: { dir, warnings, events: Stream.fromQueue(events) },
          sessionId: basename(dir),
          afterPublish: Effect.asVoid(Effect.forkIn(Effect.flatMap(running.end, (end) => {
            if (end.kind === "stopped") return Effect.void;
            return end.kind === "finished"
              ? concludeRecorded(recorded, sink.end({ kind: "入れ切る" }), undefined)
              : concludeRecorded(recorded, sink.end({ kind: "捨てる", quiesce: Effect.void }), { ...end.last.exit, stderrTail: end.last.stderrTail });
          }).pipe(Effect.catchTag("SessionWriteFailed", (failure) => concludeRecorded(recorded, Effect.fail(failure), undefined))), scope)),
        };
      }));

      const stopLive = Effect.fn("sessions.stopLive")(function* (live: Live, writeOptions?: WriteExportsOptions) {
        yield* live.meetingTabNotice.stop;
        yield* live.controller.stop;
        const running = yield* Ref.get(live.running);
        const end = running === undefined ? { kind: "stopped" as const, exit: undefined } : yield* running.end.pipe(
          Effect.catchTag("SessionWriteFailed", () => Effect.succeed({ kind: "stopped" as const, exit: undefined })),
        );
        const failure = yield* live.sink.writeError;
        if (failure !== undefined) return yield* failure;
        const { writeOut } = yield* live.sink.end({ kind: "入れ切る" }, writeOptions);
        if (end.kind === "stopped" && end.exit?.signal === "SIGKILL") {
          yield* note(`ヘルパーが SIGTERM から ${stopTimeoutMs}ms 経っても終了しないので、SIGKILL で止めます\n`);
          if (live.audio) {
            const names = audioFileNames((yield* live.controller.stats).attempt).join("・");
            yield* note(`録音の書き終わりを確認できないまま、セッションを閉じます。${live.dir} の ${names} が不完全なことがあります\n`);
          }
        }
        return yield* writeOut;
      }, (effect, live, _writeOptions?: WriteExportsOptions) => Effect.ensuring(effect, closeSession(live.sink, live.scope)));

      const stopRecorded = Effect.fn("sessions.stopRecorded")(function* (recorded: Recorded, writeOptions?: WriteExportsOptions) {
        const { writeOut } = yield* recorded.sink.end({ kind: "捨てる", quiesce: Effect.gen(function* () {
          yield* recorded.controller.stop;
          const running = yield* Ref.get(recorded.running);
          if (running !== undefined) yield* running.end;
        }) }, writeOptions);
        return yield* finishRecorded(recorded, writeOut, undefined);
      }, (effect, recorded, _writeOptions?: WriteExportsOptions) => Effect.ensuring(effect, closeRecorded(recorded)));

      const stop = (writeOptions?: WriteExportsOptions) => Effect.uninterruptible(
        Effect.gen(function* () {
          const target = yield* current("any", "stopping");
          const body = target.kind === "live" ? stopLive(target.live, writeOptions) : stopRecorded(target.recorded, writeOptions);
          const running = yield* Effect.forkIn(Effect.interruptible(body), serverScope);
          return { ...yield* Effect.interruptible(Fiber.join(running)), kind: target.kind };
        }),
      );

      const resume = Effect.gen(function* () {
        const live = yield* current("live");
        const failure = yield* live.sink.writeError;
        if (failure !== undefined) return yield* failure;
        if ((yield* SubscriptionRef.get(live.intake)) !== "stopped") return yield* new IntakeNotStopped();
        const { warnings } = yield* checks.prepare({ entry: "resume", route: live.model.route, screen: live.screen }).pipe(Effect.provideService(Helpers, helpers));
        const afterCheck = yield* Ref.get(state);
        if (afterCheck.kind !== "live" || afterCheck.live !== live) return yield* new Aborted();
        const taken = yield* SubscriptionRef.modifySome(live.intake, (state): [IntakeState, Option.Option<IntakeState>] => [state, state === "stopped" ? Option.some("interrupted") : Option.none()]);
        if (taken === "halted") return yield* yield* live.sink.writeFailure;
        if (taken !== "stopped") return yield* new IntakeNotStopped();
        const previous = yield* Ref.get(live.running);
        if (previous !== undefined) yield* previous.end;
        const beforeRun = yield* Ref.get(state);
        if (beforeRun.kind !== "live" || beforeRun.live !== live) return yield* new Aborted();
        const resumed = yield* Effect.forkIn(Effect.gen(function* () {
          const running = yield* runLive(live, "resume");
          yield* Ref.set(live.running, running);
          return yield* running.reached;
        }), live.scope, { startImmediately: true });
        const exit = yield* Fiber.await(resumed);
        if (Exit.isFailure(exit) && Cause.hasInterruptsOnly(exit.cause)) return yield* new Aborted();
        const result = yield* exit;
        if (result.kind === "gaveUp") return yield* new RestartGaveUp({ stderrTail: result.stderrTail });
        if (result.kind === "aborted") return yield* new Aborted();
        return { warnings };
      });

      const checkResume = Effect.gen(function* () {
        const live = yield* current("live");
        return yield* checks.report({ entry: "resume", route: live.model.route, screen: live.screen }).pipe(Effect.provideService(Helpers, helpers));
      });

      const status: Effect.Effect<IntakeStatusReport> = Effect.gen(function* () {
        const current = yield* Ref.get(state);
        if (current.kind === "recorded") {
          const diffUpdate = yield* current.recorded.sink.diffUpdateStatus;
          return { status: "running", dir: current.recorded.dir, restarts: 0, ...(diffUpdate === undefined ? {} : { diffUpdate }) };
        }
        if (current.kind === "starting" || current.kind === "stopping") return { status: "transition" };
        if (current.kind !== "live") return { status: "none" };
        const { live } = current;
        const lastInterruptedAt = yield* Ref.get(live.lastInterruptedAt);
        const failure = yield* live.sink.writeError;
        const meetingTab = yield* live.meetingTabNotice.status;
        const diffUpdate = yield* live.sink.diffUpdateStatus;
        return {
          status: intakeKind(yield* SubscriptionRef.get(live.intake)),
          dir: live.dir,
          restarts: (yield* live.controller.stats).restarts,
          ...(lastInterruptedAt === undefined ? {} : { lastInterruptedAt }),
          ...(failure === undefined ? {} : { stoppedReason: failure.message }),
          ...(meetingTab === undefined ? {} : { meetingTab }),
          ...(diffUpdate === undefined ? {} : { diffUpdate }),
        };
      });

      const liveSession: Effect.Effect<{ readonly scope: Scope.Scope; readonly local: boolean }, SessionFailure> = Effect.gen(function* () {
        const target = yield* current("any");
        return target.kind === "live"
          ? { scope: target.live.scope, local: target.live.model.local }
          : { scope: target.recorded.scope, local: target.recorded.local };
      });

      const setSelfPause = Effect.fn("sessions.setSelfPause")(function* (paused: boolean): Effect.fn.Return<void, SessionFailure> {
        const live = yield* current("live");
        if (live.room) return yield* new NotForRoomSession();
        yield* live.controller.send({ type: "self-pause", paused });
      });

      const setReframeVoice = Effect.fn("sessions.setReframeVoice")(function* ({ active, at }: { readonly active: boolean; readonly at: number }): Effect.fn.Return<void, SessionFailure> {
        const live = yield* current("live");
        if (live.room) return yield* new NotForRoomSession();
        const accepted = yield* Ref.modify(live.reframeVoiceAt, (current): [boolean, number] => at <= current ? [false, current] : [true, at]);
        if (accepted) yield* live.controller.send({ type: "reframe-voice", active });
      });

      const setSpeakerName = Effect.fn("sessions.setSpeakerName")(function* (speaker: { label: string; name: string }): Effect.fn.Return<void, SessionFailure | SpeakerNameRejected> {
        const target = yield* current("any");
        const sink = target.kind === "live" ? target.live.sink : target.recorded.sink;
        yield* sink.nameSpeaker(speaker);
      });

      const setTitle = Effect.fn("sessions.setTitle")(function* (title: string): Effect.fn.Return<void, SessionFailure | EmptyTitle> {
        const target = yield* current("any");
        const sink = target.kind === "live" ? target.live.sink : target.recorded.sink;
        yield* sink.retitle(title);
      });

      const rejectBlindspot = Effect.fn("sessions.rejectBlindspot")(function* (id: string): Effect.fn.Return<void, SessionFailure | BlindspotProposalMissing> {
        const target = yield* current("any");
        const sink = target.kind === "live" ? target.live.sink : target.recorded.sink;
        yield* sink.rejectBlindspot(id);
      });

      const reframe = Effect.fn("sessions.reframe")(function* (instruction: string): Effect.fn.Return<ReframeResult, SessionFailure | ReframeUnsupported | ReframeFailed> {
        const target = yield* current("any");
        const sink = target.kind === "live" ? target.live.sink : target.recorded.sink;
        return yield* sink.reframe(instruction);
      });

      return Sessions.of({ apps: helpers.apps, start, startRecorded, stop: stop(), stopWithOptions: stop, status, resume, checkResume, reserveDeps, acceptServerStop, liveSession, setSelfPause, setReframeVoice, setSpeakerName, setTitle, rejectBlindspot, reframe });
    }),
  );
}
