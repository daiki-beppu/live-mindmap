import type { SessionWriteFailed } from "./sessionWriteFailed.ts";
import { diffFailureMessage } from "./diffFailureMessage.ts";
import type { DiffUpdateStatusReport } from "./diffUpdate.ts";
import { Cause, Clock, Context, DateTime, Effect, Exit, Fiber, Predicate, Ref, Result, Schema, Stream, type Scope } from "effect";
import { makeScreenTransitions } from "./screenTransitions.ts";
import { DIFF_UPDATE_RETRY_MS, DiffUpdatePaused, DiffUpdatePausedEvent, DiffUpdateRetryEvent, DiffUpdateResumedEvent, DiffUpdateStateEvent, type DiffUpdateLifecycle, type DiffUpdateState } from "./diffUpdate.ts";
import { Agenda } from "./agenda.ts";
import { Carryover, mapWithAgendaAndCarryover } from "./carryover.ts";
import { AgendaNoticeEvent, createAgendaNoticeState, nextAgendaNotice, observeAgendaNotice, recordAgendaNotice, type AgendaNoticeState } from "./agendaNotice.ts";
import { createDiscussionNoticeState, DISCUSSION_NOTICE_INTERVAL, DiscussionNoticeEvent, nextDiscussionNotice, observeDiscussion, recordDiscussionNotice, type DiscussionNoticeState } from "./discussionNotice.ts";
import { BlindspotPromotedEvent, BlindspotProposalMissing, BlindspotProposalsEvent, BlindspotRejectedEvent, createBlindspotState, isBlindspotEvent, observeBlindspots, recordBlindspotPromoted, recordBlindspotProposals, recordBlindspotRejected, rejectBlindspot as rejectBlindspotState, type BlindspotState } from "./blindspot.ts";
import type { KatakanaAnswer } from "./latinWords.ts";
import { toJsonExport, type JsonExport } from "./export.ts";
import { attributePeople } from "./people.ts";
import { cloneNode, Dropped, Op, pointStatus, ROOT_ID, withTitle, type DiffOutput, type MeetingMap } from "./map.ts";
import { reflectDiff, reflectSupplement, type ReflectionState } from "./reflection.ts";
import { SupplementCategory, SupplementOperation } from "./supplement.ts";
import type { SupplementAsk } from "./supplement.ts";
import { forkSupplementWorker, SupplementInvalid, validateSupplement } from "./sessionSupplement.ts";
import * as ScreenQueue from "./screenQueue.ts";
import { hasContent, Remark } from "./remark.ts";
import { isConservativeNoop } from "./noopFilter.ts";
import { acceptInferredNames, nameSpeaker as updateSpeakerName, restoreSpeakerName, speakerNameMap, SpeakerNameLogEvent, type SpeakerNameChange, type SpeakerNameTable } from "./speakerNames.ts";
import type { ChangeEntry, Snapshot, SnapshotNode } from "./snapshot.ts";
import { Word, WordTime } from "./words.ts";
import type { Replacement } from "./correction.ts";
import type { ReframeAsk } from "./reframe.ts";
import type { MeetingSummaryAsk, MeetingSummaryVisualAsk } from "./summary.ts";
import { DiffUsage } from "./usage.ts";

export type ScreenChange = {
  readonly start: number;
  readonly image: { readonly id: string; readonly bytes: Uint8Array } | null;
};

export const SessionUsage = Schema.Literals(["meeting", "solo"]);
export type SessionUsage = typeof SessionUsage["Type"];

export type DiffInput = {
  readonly criteria?: readonly string[];
  readonly usage?: SessionUsage;
  map: MeetingMap;
  recent: Remark[];
  fresh: Remark[];
  screens?: readonly ScreenChange[];
  previousResponse?: PreviousResponse;
  speakerNames?: ReadonlyMap<string, string>;
};
export type PreviousResponse = {
  readonly refs: Readonly<Record<string, string>>;
  readonly dropped: readonly Dropped[];
};
export type DiffUpdateError = { readonly _tag: string; readonly message: string };

export const DiffQuery = Schema.Struct({
  generation: Schema.Int,
  call: Schema.Int,
});
export type DiffQuery = typeof DiffQuery["Type"];
const JudgeRecord = Schema.Struct({
  model: Schema.String,
  ms: Schema.Finite,
  confidence: Schema.optionalKey(Schema.Finite),
  failure: Schema.optionalKey(Schema.String),
});
type JudgeRecord = typeof JudgeRecord["Type"];
export type DiffResult = Omit<DiffOutput, "ops"> & { readonly ops: Op[]; readonly usage?: DiffUsage; readonly judge?: JudgeRecord; readonly query?: DiffQuery; readonly supplement?: SupplementAsk };
export type DiffUpdateFailure = DiffUpdateError & { readonly judge?: JudgeRecord };

// 既存の呼び出し側が配列として扱える形のまま、usage を返せる経路では添えられるようにする。
export type KatakanaAnswers = ReadonlyArray<KatakanaAnswer> & { readonly usage?: DiffUsage };
export type KatakanaAsk = (words: ReadonlyArray<string>) => Effect.Effect<KatakanaAnswers, DiffUpdateError>;

export type CorrectionReplacement = Replacement & { readonly source?: "user" | "screen" | "carried" };
export type CorrectionJudgment = { readonly keep: boolean; readonly confidence?: number };
export type CorrectionJudgeResult =
  | { readonly ok: true; readonly judgments: readonly CorrectionJudgment[]; readonly model?: string; readonly usage?: DiffUsage }
  | { readonly ok: false; readonly reason: string; readonly model?: string };
export type CorrectionJudgeAsk = (input: {
  readonly text: string;
  readonly replacements: readonly CorrectionReplacement[];
}) => Effect.Effect<CorrectionJudgeResult>;

export class DiffUpdater extends Context.Service<DiffUpdater, {
  readonly update: (input: DiffInput) => Effect.Effect<DiffResult, DiffUpdateFailure>;
  readonly freshLimit?: number | ((criteria: readonly string[] | undefined) => number | undefined);
  readonly katakana?: KatakanaAsk;
  readonly judgeCorrection?: CorrectionJudgeAsk;
  readonly supplement?: SupplementAsk;
  readonly reframe?: ReframeAsk;
  readonly summarize?: MeetingSummaryAsk;
  readonly summarizeVisual?: MeetingSummaryVisualAsk;
  readonly summaryVisualImages?: boolean;
  readonly lifecycle?: Stream.Stream<DiffUpdateLifecycle>;
}>()("live-mindmap/core/DiffUpdater") {}

export const StartEvent = Schema.Struct({
  type: Schema.Literal("start"), title: Schema.String,
  usage: Schema.optionalKey(SessionUsage),
  criteria: Schema.optionalKey(Schema.Array(Schema.String)),
  agenda: Schema.optionalKey(Agenda),
  carryover: Schema.optionalKey(Carryover),
  model: Schema.optionalKey(Schema.Struct({ name: Schema.String, route: Schema.String, local: Schema.Boolean, model: Schema.optionalKey(Schema.String) })),
});
export const TitleEvent = Schema.Struct({ type: Schema.Literal("title"), title: Schema.String });
export const RemarkEvent = Schema.Struct({ type: Schema.Literal("remark"), remark: Remark, noContent: Schema.optionalKey(Schema.Literal(true)), noopFiltered: Schema.optionalKey(Schema.Literal(true)),
  raw: Schema.optionalKey(Schema.String), words: Schema.optionalKey(Schema.Array(Word)),
  wordTimes: Schema.optionalKey(Schema.Array(WordTime)) });
const ScreenRef = Schema.Struct({ start: Schema.Finite, image: Schema.NullOr(Schema.String) });
export const ScreenEvent = Schema.Struct({ type: Schema.Literal("screen"), start: Schema.Finite, image: Schema.NullOr(Schema.String), lines: Schema.optionalKey(Schema.Array(Schema.String)), ocrFailed: Schema.optionalKey(Schema.Literal(true)) });
export const ScreenOffEvent = Schema.Struct({ type: Schema.Literal("screen-off"), start: Schema.Finite, reason: Schema.Literals(["指定", "許可なし"]) });
export const ScreenInputSkippedEvent = Schema.Struct({
  type: Schema.Literal("screen-input-skipped"),
  reason: Schema.Literal("差分更新には渡さない（モデルが画像を読まない）"),
});
export const DiffEvent = Schema.Struct({
  type: Schema.Literal("diff"),
  input: Schema.Struct({
    recent: Schema.mutable(Schema.Array(Schema.String)),
    fresh: Schema.mutable(Schema.Array(Schema.String)),
    nodeCount: Schema.Finite,
    screens: Schema.optionalKey(Schema.mutable(Schema.Array(ScreenRef))),
    screenCount: Schema.optionalKey(Schema.Finite),
  }),
  ops: Schema.mutable(Schema.Array(Op)),
  dropped: Schema.mutable(Schema.Array(Dropped)),
  error: Schema.optionalKey(Schema.String),
  processedRemarks: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThan(0))),
  usage: Schema.optionalKey(DiffUsage),
  judge: Schema.optionalKey(JudgeRecord),
  query: Schema.optionalKey(DiffQuery),
  call: Schema.optionalKey(Schema.Struct({ startedAt: Schema.String, endedAt: Schema.String })),
});

export const SupplementEvent = Schema.Struct({
  type: Schema.Literal("supplement"),
  op: Schema.NullOr(SupplementOperation),
  category: Schema.NullOr(SupplementCategory),
  term: Schema.optionalKey(Schema.String),
  usage: Schema.optionalKey(DiffUsage),
  ms: Schema.Finite,
  reflectedAt: Schema.Finite,
  error: Schema.optionalKey(Schema.String),
});

// ログの時刻は保存済み session を壁時計で並べる公開形式なので、Effect の Clock に寄せず実時刻を使う。
export const logTimestamp = (shiftMs = 0): string => DateTime.formatIso(DateTime.addDuration(DateTime.nowUnsafe(), shiftMs));
export const VocabEvent = Schema.Struct({
  type: Schema.Literal("vocab"),
  words: Schema.Array(Schema.Struct({ surface: Schema.String, romaji: Schema.NullOr(Schema.String), source: Schema.Literals(["user", "screen", "carried"]), autoRead: Schema.optionalKey(Schema.Boolean) })),
});
export const VocabPoolEvent = Schema.Struct({ type: Schema.Literal("vocab-pool"), session: Schema.Int });
export const ModelCallEvent = Schema.Struct({
  type: Schema.Literal("model-call"),
  call: Schema.Literals(["katakana", "vocabulary-judge", "summary", "summary-visual"]),
  usage: Schema.optionalKey(DiffUsage),
  model: Schema.optionalKey(Schema.String),
  error: Schema.optionalKey(Schema.Literal(true)),
});
export const LogEvent = Schema.Union([DiscussionNoticeEvent, AgendaNoticeEvent, BlindspotProposalsEvent, BlindspotRejectedEvent, BlindspotPromotedEvent, StartEvent, TitleEvent, RemarkEvent, VocabEvent, VocabPoolEvent, ModelCallEvent, ScreenEvent, ScreenOffEvent, ScreenInputSkippedEvent, DiffEvent, SupplementEvent, DiffUpdatePausedEvent, DiffUpdateRetryEvent, DiffUpdateResumedEvent, DiffUpdateStateEvent, SpeakerNameLogEvent]);
export type LogEvent = typeof LogEvent["Type"];

export class SessionLog extends Context.Service<SessionLog, {
  readonly write: (event: LogEvent) => Effect.Effect<void, SessionWriteFailed>;
  readonly reflected?: (success: boolean) => Effect.Effect<void>;
  readonly writeScreen: (file: string, bytes: Uint8Array) => Effect.Effect<void>;
  readonly readScreen: (file: string) => Effect.Effect<Uint8Array>;
}>()("live-mindmap/core/SessionLog") {}

export class InvalidLogEvent extends Schema.TaggedError<InvalidLogEvent>()("InvalidLogEvent", {
  index: Schema.Finite,
  reason: Schema.String,
}) {
  override get message(): string {
    return `出来事 ${this.index + 1} 件目を読めません: ${this.reason}`;
  }
}

export class EmptyTitle extends Schema.TaggedError<EmptyTitle>()("EmptyTitle", {}) {
  override get message(): string {
    return "題名が空です";
  }
}

const RECENT = 3;

export { hasContent } from "./remark.ts";

export type SessionState = {
  readonly explainedTerms: ReflectionState["explainedTerms"];
  readonly discussion: DiscussionNoticeState;
  readonly agendaNotice: AgendaNoticeState;
  readonly blindspots: BlindspotState;
  readonly criteria?: readonly string[];
  readonly usage: SessionUsage;
  readonly speakerNames: SpeakerNameTable;
  readonly map: MeetingMap;
  readonly pending: readonly Remark[];
  readonly processed: readonly Remark[];
  readonly remarks: readonly Remark[];
  readonly known: ReadonlySet<string>;
  readonly round: number;
  readonly changes: readonly ChangeEntry[];
  readonly currentTopic: string | undefined;
  readonly lastChanged: string | undefined;
  readonly diffUpdate: DiffUpdateState;
  readonly lastDiffFailure?: string | undefined;
};

export type RestoredScreens = {
  readonly queue: ScreenQueue.ScreenQueue;
  readonly files: ReadonlySet<string>;
};

const previousResponseOf = (applied: { refs: Record<string, string>; dropped: Dropped[] }): PreviousResponse | undefined =>
  Object.keys(applied.refs).length || applied.dropped.length ? { refs: applied.refs, dropped: applied.dropped } : undefined;

const typeOf = (event: unknown): unknown => (Predicate.isObject(event) && "type" in event ? event.type : undefined);

const lastFailureField = (error: string | undefined): { readonly lastDiffFailure?: string } =>
  error === undefined ? {} : { lastDiffFailure: diffFailureMessage(error) };

const decodeStart = Schema.decodeUnknownEffect(StartEvent);
const decodeTitle = Schema.decodeUnknownEffect(TitleEvent);
const decodeRemark = Schema.decodeUnknownEffect(RemarkEvent);
const decodeDiff = Schema.decodeUnknownEffect(DiffEvent);
const decodeSpeakerName = Schema.decodeUnknownEffect(SpeakerNameLogEvent);
const decodePaused = Schema.decodeUnknownEffect(DiffUpdatePausedEvent);
const decodeScreen = Schema.decodeUnknownEffect(ScreenEvent);

type Ledger = {
  readonly remarks: Remark[];
  readonly byId: Map<string, Remark>;
  processed: readonly Remark[];
  known: ReadonlySet<string>;
  readonly files: Set<string>;
  readonly noopFiltered: Set<string>;
};
type Replay = {
  readonly explainedTerms: ReflectionState["explainedTerms"];
  readonly criteria?: readonly string[] | undefined;
  readonly usage: SessionUsage;
  readonly map: MeetingMap | undefined;
  readonly history: ReflectionState["history"];
  readonly queue: ScreenQueue.ScreenQueue;
  readonly diffUpdate: DiffUpdateState;
  readonly lastDiffFailure?: string | undefined;
};

const restoreSupplement = Effect.fnUntraced(function* (replay: Replay, ledger: Ledger, event: unknown, index: number) {
  const invalid = (reason: string) => new InvalidLogEvent({ index, reason });
  const row = yield* Schema.decodeUnknownEffect(SupplementEvent)(event).pipe(Effect.mapError((error) => invalid(error.message)));
  const map = yield* Effect.fromNullishOr(replay.map).pipe(Effect.mapError(() => invalid("ログの supplement より前に start がありません")));
  const { state } = yield* Effect.try({
    try: () => reflectSupplement({ map, explainedTerms: replay.explainedTerms, criteria: replay.criteria, history: replay.history, ledger }, row),
    catch: (error) => invalid(error instanceof Error ? error.message : String(error)),
  });
  return { ...replay, map: state.map, explainedTerms: state.explainedTerms };
});

function restoreScreen(replay: Replay, ledger: Ledger, event: typeof ScreenEvent.Type): Replay {
  if (event.image !== null) ledger.files.add(event.image);
  return { ...replay, queue: ScreenQueue.receive(replay.queue, event, replay.diffUpdate.status === "paused") };
}

type ChangeObserver = (change: ChangeEntry, map: MeetingMap) => void;

function observeNewChanges(observer: ChangeObserver | undefined, previousCount: number, state: ReflectionState): void {
  if (!observer) return;
  for (const change of state.history.changes.slice(previousCount)) observer(change, state.map);
}

const restoreBlindspots = Effect.fnUntraced(function* (events: readonly unknown[]): Effect.fn.Return<BlindspotState, InvalidLogEvent> {
  let state = createBlindspotState();
  let index = -1;
  for (const event of events) {
    index++;
    if (!isBlindspotEvent(event)) continue;
    const invalid = (error: { readonly message: string }) => new InvalidLogEvent({ index, reason: error.message });
    switch (event.type) {
      case BlindspotProposalsEvent.fields.type.literal:
        state = recordBlindspotProposals(state, yield* Schema.decodeUnknownEffect(BlindspotProposalsEvent)(event).pipe(Effect.mapError(invalid)));
        break;
      case BlindspotRejectedEvent.fields.type.literal:
        state = recordBlindspotRejected(state, yield* Schema.decodeUnknownEffect(BlindspotRejectedEvent)(event).pipe(Effect.mapError(invalid)));
        break;
      case BlindspotPromotedEvent.fields.type.literal:
        state = recordBlindspotPromoted(state, yield* Schema.decodeUnknownEffect(BlindspotPromotedEvent)(event).pipe(Effect.mapError(invalid)));
        break;
    }
  }
  return state;
});

export const restoreState = Effect.fnUntraced(function* (
  events: Iterable<unknown>,
  onChange?: ChangeObserver,
): Effect.fn.Return<SessionState & { readonly screens: RestoredScreens }, InvalidLogEvent> {
  const rows = [...events];
  let discussion = createDiscussionNoticeState();
  let agendaNotice = createAgendaNoticeState();
  const ledger: Ledger = { remarks: [], byId: new Map(), processed: [], known: new Set(), files: new Set(), noopFiltered: new Set() };
  let speakerNames: SpeakerNameTable = new Map();
  let replay: Replay = {
    explainedTerms: new Map(),
    usage: "meeting",
    map: undefined, history: { round: 0, changes: [], currentTopic: undefined, lastChanged: undefined },
    queue: ScreenQueue.make(), diffUpdate: { status: "running" },
  };
  let end = 0;
  let observed: { readonly map: MeetingMap; readonly remarks: number; readonly at: number } | undefined;
  const observeIfInputsMoved = (map: MeetingMap | undefined, at: number) => {
    if (map === undefined || (observed?.map === map && observed.remarks === ledger.remarks.length && observed.at === at)) return;
    discussion = observeDiscussion(discussion, map, ledger.byId, at);
    agendaNotice = observeAgendaNotice(agendaNotice, map, at);
    observed = { map, remarks: ledger.remarks.length, at };
  };
  let index = -1;
  for (const event of rows) {
    index++;
    const invalid = (reason: string) => new InvalidLogEvent({ index, reason });
    const failed = Effect.mapError((error: { readonly message: string }) => invalid(error.message));
    const type = typeOf(event);
    switch (type) {
      case StartEvent.fields.type.literal: {
        const e = yield* decodeStart(event).pipe(failed);
        replay = { ...replay, explainedTerms: new Map(), criteria: e.criteria, usage: e.usage ?? "meeting", map: mapWithAgendaAndCarryover(e.title, e.agenda, e.carryover) };
        agendaNotice = createAgendaNoticeState(e.agenda);
        break;
      }
      case TitleEvent.fields.type.literal: {
        const e = yield* decodeTitle(event).pipe(failed);
        const map = yield* Effect.fromNullishOr(replay.map).pipe(Effect.mapError(() => invalid("ログの title より前に start がありません")));
        replay = { ...replay, map: withTitle(map, e.title) };
        break;
      }
      case RemarkEvent.fields.type.literal: {
        const e = yield* decodeRemark(event).pipe(failed);
        ledger.remarks.push(e.remark);
        ledger.byId.set(e.remark.id, e.remark);
        if (e.noopFiltered === true) ledger.noopFiltered.add(e.remark.id);
        end = Math.max(end, e.remark.end);
        break;
      }
      case ScreenEvent.fields.type.literal: {
        const e = yield* decodeScreen(event).pipe(failed);
        replay = restoreScreen(replay, ledger, e);
        break;
      }
      case DiffEvent.fields.type.literal: {
        const e = yield* decodeDiff(event).pipe(failed);
        const map = yield* Effect.fromNullishOr(replay.map).pipe(Effect.mapError(() => invalid("ログの diff より前に start がありません")));
        const { state, reflectedAt } = yield* Effect.try({
          try: () => reflectDiff({ map, explainedTerms: replay.explainedTerms, criteria: replay.criteria, history: replay.history, ledger }, e),
          catch: (error) => invalid(error instanceof Error ? error.message : String(error)),
        });
        const cutoff = Math.max(...e.input.fresh.map((id) => ledger.byId.get(id)!.end));
        const queue = yield* Effect.try({
          try: () => ScreenQueue.consume(replay.queue, e, cutoff),
          catch: (error) => invalid(error instanceof Error ? error.message : String(error)),
        });
        observeNewChanges(onChange, replay.history.changes.length, state);
        ledger.known = state.ledger.known;
        ledger.processed = state.ledger.processed;
        replay = { ...replay, explainedTerms: state.explainedTerms, queue, map: state.map, history: state.history, diffUpdate: { status: "running" }, ...lastFailureField(e.error) };
        observeIfInputsMoved(state.map, reflectedAt);
        break;
      }
      case "supplement": {
        replay = yield* restoreSupplement(replay, ledger, event, index);
        break;
      }
      case DiscussionNoticeEvent.fields.type.literal: {
        discussion = yield* restoreDiscussionNotice(discussion, event, index);
        break;
      }
      case AgendaNoticeEvent.fields.type.literal: {
        agendaNotice = yield* restoreAgendaNotice(agendaNotice, event, index);
        break;
      }
      case SpeakerNameLogEvent.fields.type.literal: {
        const e = yield* decodeSpeakerName(event).pipe(failed);
        speakerNames = restoreSpeakerName(speakerNames, e);
        break;
      }
      case ScreenInputSkippedEvent.fields.type.literal: {
        replay = { ...replay, queue: ScreenQueue.skipImages(replay.queue) };
        break;
      }
      case DiffUpdatePausedEvent.fields.type.literal: {
        const e = yield* decodePaused(event).pipe(failed);
        replay = { ...replay, queue: ScreenQueue.markPaused(replay.queue), diffUpdate: { status: "paused", reason: e.reason }, ...lastFailureField(e.error ?? `DiffUpdatePaused: ${e.reason}`) };
        break;
      }
      case DiffUpdateResumedEvent.fields.type.literal: {
        replay = { ...replay, diffUpdate: { status: "running" } };
        break;
      }
    }
    observeIfInputsMoved(replay.map, end);
  }
  const blindspots = yield* restoreBlindspots(rows);
  const { remarks, processed, known, files } = ledger;
  const { map, history, queue, diffUpdate } = replay;
  const restoredMap = yield* Effect.fromNullishOr(map).pipe(Effect.mapError(() => new InvalidLogEvent({ index: 0, reason: "ログに start がありません" })));
  const pending = remarks.filter((r) => !r.duplicate && !known.has(r.id) && !ledger.noopFiltered.has(r.id) && hasContent(r.text));
  return { discussion, agendaNotice, blindspots, explainedTerms: replay.explainedTerms, ...(replay.criteria?.length ? { criteria: replay.criteria } : {}), usage: replay.usage, map: restoredMap, speakerNames, pending, processed, remarks, known, ...history, diffUpdate, ...lastFailureField(replay.lastDiffFailure), screens: { queue, files } };
});

const restoreDiscussionNotice = Effect.fnUntraced(function* (state: DiscussionNoticeState, event: unknown, index: number) {
  const decoded = yield* Schema.decodeUnknownEffect(DiscussionNoticeEvent)(event).pipe(Effect.mapError((error) => new InvalidLogEvent({ index, reason: error.message })));
  if (state.points.get(decoded.pointId)?.status !== "active") return yield* new InvalidLogEvent({ index, reason: "通知の対象期間がありません" });
  return recordDiscussionNotice(state, decoded);
});

const restoreAgendaNotice = Effect.fnUntraced(function* (state: AgendaNoticeState, event: unknown, index: number) {
  const decoded = yield* Schema.decodeUnknownEffect(AgendaNoticeEvent)(event).pipe(Effect.mapError((error) => new InvalidLogEvent({ index, reason: error.message })));
  if (state.active?.id !== decoded.agendaId) return yield* new InvalidLogEvent({ index, reason: "議題の通知の対象がありません" });
  return recordAgendaNotice(state, decoded);
});

const latestEnd = (remarks: readonly Remark[]) => remarks.reduce((at, r) => Math.max(at, r.end), 0);

export function snapshotOf(state: SessionState, options: { readonly includeBlindspots?: boolean } = {}): Snapshot {
  const { map } = state;
  const nodes = map.order.map((id): SnapshotNode => {
    const n = cloneNode(map.nodes[id]!);
    return n.kind === "論点" ? { ...n, pointStatus: pointStatus(map, id) } : n;
  });
  if (options.includeBlindspots === true) {
    const proposals = [...state.blindspots.active.values()].sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id));
    for (const proposal of proposals) {
      if (map.nodes[proposal.parent] === undefined) continue;
      nodes.push({
        id: proposal.id,
        parent: proposal.parent,
        kind: "論点",
        text: proposal.text,
        evidence: [],
        aiProposal: true,
      });
    }
  }
  const cited = new Set(nodes.flatMap((n) => n.evidence));
  const last = state.remarks.at(-1);
  return {
    ...(state.criteria?.length ? { criteria: [...state.criteria] } : {}),
    nodes,
    round: state.round,
    changes: state.changes.map((c) => ({ ...c })),
    remarks: state.remarks.filter((r) => cited.has(r.id)).map((r) => ({ ...r })),
    ...(state.currentTopic !== undefined ? { currentTopic: state.currentTopic } : {}),
    ...(state.lastChanged !== undefined ? { lastChanged: state.lastChanged } : {}),
    ...(last ? { now: last.end } : {}),
  };
}

export type SessionPushInput = {
  readonly remark: Remark;
  readonly original?: { readonly raw: string; readonly words: readonly Word[] };
  readonly wordTimes?: readonly WordTime[];
};

export type Session = {
  readonly nameSpeaker: (change: SpeakerNameChange) => Effect.Effect<void, SessionWriteFailed>;
  readonly retitle: (title: string) => Effect.Effect<void, EmptyTitle | SessionWriteFailed>;
  readonly rejectBlindspot: (id: string) => Effect.Effect<void, BlindspotProposalMissing | SessionWriteFailed>;
  readonly push: (remark: Remark, original?: { readonly raw: string; readonly words: readonly Word[] }, wordTimes?: readonly WordTime[]) => Effect.Effect<void, SessionWriteFailed>;
  readonly pushMany: (remarks: ReadonlyArray<SessionPushInput>) => Effect.Effect<void, SessionWriteFailed>;
  readonly replayBatch?: {
    readonly prepare: (input: SessionPushInput) => Effect.Effect<SessionPushInput, SessionWriteFailed>;
    readonly push: Session["pushMany"];
  };
  readonly wouldSkipDiff: (remark: Remark, preceding: readonly SessionPushInput[]) => Effect.Effect<boolean>;
  readonly idle: Effect.Effect<void, SessionWriteFailed>;
  readonly pushScreen: (change: ScreenChange & Pick<typeof ScreenEvent.Type, "ocrFailed">, lines?: ReadonlyArray<string>) => Effect.Effect<void, SessionWriteFailed>;
  readonly pushScreenOff: (off: Pick<typeof ScreenOffEvent["Type"], "start" | "reason">) => Effect.Effect<void, SessionWriteFailed>;
  readonly flush: Effect.Effect<void, SessionWriteFailed>;
  readonly snapshot: Effect.Effect<Snapshot>;
  readonly displaySnapshot: Effect.Effect<Snapshot>;
  readonly diffUpdate: Effect.Effect<DiffUpdateState>;
  readonly nextRetryAt: Effect.Effect<number | undefined>;
  readonly diffUpdateStatus: Effect.Effect<DiffUpdateStatusReport>;
  readonly unreflectedRemarks: Effect.Effect<Remark[]>;
  readonly captionRemarks: Effect.Effect<Remark[]>;
  readonly exportJson: Effect.Effect<JsonExport>;
};

type Reservation = { readonly kind: "reserved"; readonly call: number };
type InFlight = Reservation | { readonly kind: "running"; readonly call: number; readonly fiber: Fiber.Fiber<void, SessionWriteFailed> };

type Runtime = {
  readonly lastDiffFailure: string | undefined;
  readonly previousResponse: PreviousResponse | undefined;
  readonly retryEnabled: boolean;
  readonly nextRetryAt: number | undefined;
  readonly inFlight: InFlight | undefined;
  readonly nextCall: number;
  readonly reflecting: readonly Remark[];
  readonly catchUpUntil: string | undefined;
  readonly captionNoops: readonly Remark[];
  readonly screenQueue: ScreenQueue.ScreenQueue;
  readonly screenFiles: ReadonlySet<string>;
};

type StartVerdict = "callInFlight" | "nothingToStart";

export const PACED_CALL_REMARKS = 2;

function screenFileName(start: number, used: ReadonlySet<string>): string {
  const base = start.toFixed(1).padStart(6, "0");
  let name = `${base}.jpg`;
  for (let n = 2; used.has(name); n++) name = `${base}-${n}.jpg`;
  return name;
}

function presentFields<T extends object, K extends keyof T>(source: T, keys: readonly K[]): { [P in K]?: Exclude<T[P], undefined> } {
  return Object.fromEntries(keys.filter((k) => source[k] !== undefined).map((k) => [k, source[k]])) as { [P in K]?: Exclude<T[P], undefined> };
}

const classifyFailure = (cause: Cause.Cause<DiffUpdateFailure>) => {
  const failure = Cause.findError(cause);
  const judge = Result.isSuccess(failure) ? failure.success.judge : undefined;
  return {
    judge,
    ok: false as const,
    error: Result.isSuccess(failure) ? `${failure.success._tag}: ${failure.success.message}` : `defect: ${String(Cause.squash(cause))}`,
    pause: Result.isSuccess(failure) && Schema.is(DiffUpdatePaused)(failure.success) ? failure.success : undefined,
    stopped: Result.isSuccess(failure) && failure.success._tag === "DiffUpdateStopped",
  };
};

function takeFresh(pending: readonly Remark[], catchUpUntil: string | undefined, freshLimit: number | undefined): { readonly fresh: readonly Remark[]; readonly rest: readonly Remark[]; readonly catchUpUntil: string | undefined } {
  const catchingUp = catchUpUntil !== undefined && pending.some((r) => r.id === catchUpUntil);
  // 空の入力では pending が減らず、同じ差分更新を繰り返してしまう
  const requested = freshLimit ?? pending.length;
  const size = Number.isInteger(requested) && requested > 0 ? requested : 1;
  const limit = catchingUp ? Math.min(PACED_CALL_REMARKS, size) : size;
  return { fresh: pending.slice(0, limit), rest: pending.slice(limit), catchUpUntil: catchingUp ? catchUpUntil : undefined };
}

const skipDiff = (r: Remark, remarks: readonly Remark[], preceding: readonly SessionPushInput[] = []): boolean => {
  if (r.duplicate || !hasContent(r.text)) return true;
  const previous: string[] = [];
  const collect = (item: Remark) => {
    if (!item.duplicate && hasContent(item.text)) previous.push(item.text);
  };
  for (let i = preceding.length - 1; i >= 0 && previous.length < 3; i--) collect(preceding[i]!.remark);
  for (let i = remarks.length - 1; i >= 0 && previous.length < 3; i--) collect(remarks[i]!);
  return isConservativeNoop(r.text, previous);
};

const openSession = Effect.fnUntraced(function* (initial: SessionState, screens: RestoredScreens, logShiftMs: number, carriedTerms: readonly string[], updater?: DiffUpdater["Service"]): Effect.fn.Return<Session, SessionWriteFailed, Scope.Scope | SessionLog> {
  const scope = yield* Effect.scope;
  const targetLog = yield* SessionLog;
  const ref = yield* Ref.make<SessionState & Runtime>({ ...initial, lastDiffFailure: initial.lastDiffFailure, previousResponse: undefined, retryEnabled: true, nextRetryAt: undefined, inFlight: undefined, nextCall: 0, reflecting: [], catchUpUntil: undefined, captionNoops: [], screenQueue: screens.queue, screenFiles: screens.files });
  const log: SessionLog["Service"] = {
    ...targetLog,
    write: (event) => targetLog.write(event).pipe(Effect.tapError(() =>
      Ref.update(ref, (state) => ({ ...state, retryEnabled: false, nextRetryAt: undefined, diffUpdate: { status: "stopped" as const } })),
    )),
  };
  const notifyDiscussion = Effect.gen(function* () {
    const events = yield* Ref.modify(ref, (s) => {
      const at = latestEnd(s.remarks);
      const byId = new Map(s.remarks.map((r) => [r.id, r]));
      const discussion = observeDiscussion(s.discussion, s.map, byId, at);
      const agendaNotice = observeAgendaNotice(s.agendaNotice, s.map, at);
      const lastAt = Math.max(discussion.lastAt ?? -Infinity, agendaNotice.lastAt ?? -Infinity);
      const spacing = lastAt === -Infinity || at - lastAt >= DISCUSSION_NOTICE_INTERVAL;
      const discussionEvent = spacing ? nextDiscussionNotice(discussion, s.map, at, s.criteria ?? []) : undefined;
      const agendaEvent = spacing && discussionEvent === undefined ? nextAgendaNotice(agendaNotice, s.map, at) : undefined;
      return [
        [discussionEvent, agendaEvent].filter((event) => event !== undefined),
        {
          ...s,
          discussion: discussionEvent === undefined ? discussion : recordDiscussionNotice(discussion, discussionEvent),
          agendaNotice: agendaEvent === undefined ? agendaNotice : recordAgendaNotice(agendaNotice, agendaEvent),
        },
      ] as const;
    });
    for (const event of events) yield* log.write(event);
  });
  const { transition, notifyDiscussionIfIdle, readExclusive } = yield* makeScreenTransitions(notifyDiscussion);
  const supplements = yield* forkSupplementWorker(Ref.get(ref), carriedTerms, readExclusive);
  const reflectPending = Effect.fnUntraced(function* (reflection: { readonly kind: "diff"; readonly reflectedAt: number } | { readonly kind: "stop" }) {
    const pending = yield* supplements.take(reflection.kind === "stop");
    if (pending === undefined) return false;
    const result = yield* Ref.modify(ref, (s): readonly [{ readonly error: string } | { readonly event: typeof SupplementEvent.Type }, SessionState & Runtime] => {
      const invalid = validateSupplement(pending, s);
      if (invalid !== undefined) return [{ error: invalid } as const, s] as const;
      const reflectedAt = reflection.kind === "diff" ? reflection.reflectedAt : s.remarks.reduce((at, r) => Math.max(at, r.end), 0);
      const event = { ...pending.row, reflectedAt };
      const applied = reflectSupplement({ map: s.map, explainedTerms: s.explainedTerms, criteria: s.criteria, history: s,
        ledger: { byId: new Map(s.remarks.map((r) => [r.id, r])), known: s.known, processed: s.processed } }, event);
      if (applied.dropped.length > 0) return [{ error: applied.dropped.map((d) => d.reason).join(" / ") } as const, s] as const;
      return [{ event } as const, { ...s, map: applied.state.map, explainedTerms: applied.state.explainedTerms }] as const;
    });
    if ("error" in result) {
      yield* Effect.fail(new SupplementInvalid({ message: result.error })).pipe(Effect.ignore({ log: "Warn", message: "この回の補足の反映を諦めます" }));
      return false;
    }
    if (result.event.op !== null && result.event.op.op !== "delete") yield* supplements.added;
    yield* log.write(result.event);
    return result.event.op !== null;
  });

  const nameSpeaker = (change: SpeakerNameChange): Effect.Effect<void, SessionWriteFailed> =>
    Effect.uninterruptible(transition(Effect.gen(function* () {
      const next = yield* Ref.modify(ref, (s): [SpeakerNameTable | undefined, SessionState & Runtime] => {
        const next = updateSpeakerName(s.speakerNames, change);
        return [next, next === undefined ? s : { ...s, speakerNames: next }];
      });
      if (next === undefined) return;
      yield* log.write({ type: "speaker-name", label: change.label, name: next.get(change.label)!.name, source: change.source });
    })));

  const retitle = Effect.fnUntraced(function* (title: string) {
    const trimmed = title.trim();
    if (trimmed === "") return yield* new EmptyTitle();
    yield* Effect.uninterruptible(transition(Effect.gen(function* () {
      const changed = yield* Ref.modify(ref, (s): [boolean, SessionState & Runtime] =>
        s.map.nodes[ROOT_ID]!.text === trimmed ? [false, s] : [true, { ...s, map: withTitle(s.map, trimmed) }]);
      if (changed) yield* log.write({ type: "title", title: trimmed });
    })));
  });

  const rejectBlindspot = Effect.fnUntraced(function* (id: string) {
    yield* Effect.uninterruptible(transition(Effect.gen(function* () {
      const rejected = yield* Ref.modify(ref, (s): [ReturnType<typeof rejectBlindspotState>, SessionState & Runtime] => {
        const next = rejectBlindspotState(s.blindspots, id, latestEnd(s.remarks));
        return [next, next === undefined ? s : { ...s, blindspots: next.state }];
      });
      if (rejected === undefined) return yield* new BlindspotProposalMissing({ id });
      yield* log.write(rejected.event);
    })));
  });

  const setLifecycleState = Effect.fnUntraced(function* (state: DiffUpdateState) {
    const changed = yield* Ref.modify(ref, (s): [boolean, SessionState & Runtime] =>
      s.diffUpdate.status === "stopped" || s.diffUpdate.status === state.status
        ? [false, s] : [true, { ...s, diffUpdate: state, nextRetryAt: undefined }]);
    if (changed) yield* log.write({ type: "diff-update-state", state });
  });
  if (updater?.lifecycle) yield* Effect.forkIn(Stream.runForEach(updater.lifecycle, (notification) =>
    Effect.gen(function* () {
      if (!("status" in notification)) yield* Ref.update(ref, (s) => ({ ...s, lastDiffFailure: diffFailureMessage(notification.message) }));
      yield* setLifecycleState("status" in notification ? notification : { status: "stopped" });
    }).pipe(Effect.uninterruptible),
  ), scope, { startImmediately: true });

  type Taken = { readonly fresh: readonly Remark[]; readonly call: number };
  function takeStep(s: SessionState & Runtime): [Taken, SessionState & Runtime] {
    const declared = updater?.freshLimit;
    const limit = typeof declared === "function" ? declared(s.criteria) : declared;
    const taken = takeFresh(s.pending, s.catchUpUntil, limit);
    return [{ fresh: taken.fresh, call: s.nextCall }, { ...s, pending: taken.rest, catchUpUntil: taken.catchUpUntil, inFlight: { kind: "reserved", call: s.nextCall }, nextCall: s.nextCall + 1 }];
  }

  function startDiffIfReady(retry = false): Effect.Effect<StartVerdict> {
    if (updater === undefined) return Effect.succeed("nothingToStart");
    return Effect.uninterruptible(
      Effect.gen(function* () {
        const taken = yield* Ref.modify(ref, (s): [StartVerdict | Taken, SessionState & Runtime] =>
          s.inFlight ? ["callInFlight", s]
            : s.pending.length === 0 || (retry ? !s.retryEnabled || s.diffUpdate.status !== "paused" : s.diffUpdate.status === "paused" || s.diffUpdate.status === "stopped") ? ["nothingToStart", s]
              : takeStep(s),
        );
        if (typeof taken === "string") return taken;
        const { fresh, call } = taken;
        const fiber = yield* Effect.forkIn(Effect.interruptible(runCall(updater, fresh)), scope, { startImmediately: true });
        yield* Ref.update(ref, (s) => (s.inFlight?.kind === "reserved" && s.inFlight.call === call ? { ...s, inFlight: { kind: "running" as const, call, fiber } } : s));
        return "callInFlight";
      }),
    );
  }

  const scheduleRetry: Effect.Effect<void> = Effect.gen(function* () {
    const now = yield* Clock.currentTimeMillis;
    const { retryEnabled, nextRetryAt } = yield* Ref.modify(ref, (s) => {
      const next = s.nextRetryAt ?? now + DIFF_UPDATE_RETRY_MS;
      return [{ retryEnabled: s.retryEnabled, nextRetryAt: next }, s.nextRetryAt === undefined ? { ...s, nextRetryAt: next } : s] as const;
    });
    const wait = Math.max(0, nextRetryAt - now);
    if (retryEnabled) yield* Effect.forkIn(Effect.sleep(wait).pipe(Effect.andThen(startDiffIfReady(true))), scope);
  });
  if (initial.diffUpdate.status === "paused") yield* scheduleRetry;

  function runCall(updater: DiffUpdater["Service"], fresh: readonly Remark[]): Effect.Effect<void, SessionWriteFailed> {
    return callUpdater(updater, fresh).pipe(
      Effect.onExit((exit) =>
        Effect.gen(function* () {
          yield* Ref.update(ref, (s) => ({ ...s, inFlight: undefined }));
          if (Exit.isFailure(exit) && (Cause.hasInterruptsOnly(exit.cause) || Result.isSuccess(Cause.findError(exit.cause)))) return;
          const state = yield* Ref.get(ref);
          if (state.diffUpdate.status === "paused") {
            yield* scheduleRetry;
            return;
          }
          yield* startDiffIfReady();
        }),
      ),
      Effect.asVoid,
    );
  }

  function callUpdater(updater: DiffUpdater["Service"], fresh: readonly Remark[]): Effect.Effect<void, SessionWriteFailed> {
    return Effect.uninterruptibleMask((restore) =>
      Effect.gen(function* () {
        const state = (yield* Ref.get(ref)).diffUpdate;
        if (state.status === "paused") yield* log.write({ type: "diff-update-retry", reason: state.reason });
        const cutoff = Math.max(...fresh.map((u) => u.end));
        const { map, recent, input, previousResponse } = yield* Ref.modify(ref, (s) => {
          const recent = s.processed.slice(-RECENT);
          const input = {
            recent: recent.map((u) => u.id),
            fresh: fresh.map((u) => u.id),
            nodeCount: s.map.order.length - 1,
            ...ScreenQueue.select(s.screenQueue, cutoff),
          };
          return [
            { map: s.map, recent, input, previousResponse: s.previousResponse },
            { ...s, reflecting: fresh },
          ];
        });
        const readBack = (screen: NonNullable<typeof input.screens>[number]): Effect.Effect<ScreenChange> => {
          const file = screen.image;
          return file === null ? Effect.succeed({ start: screen.start, image: null }) : Effect.map(log.readScreen(file), (bytes) => ({ start: screen.start, image: { id: file, bytes } }));
        };
        type CallTimes = { startedAt: string; endedAt: string };
        const classifyUnlessInterrupt = (cause: Cause.Cause<DiffUpdateFailure>) => (Cause.hasInterruptsOnly(cause) ? Effect.interrupt : Effect.succeed(classifyFailure(cause)));
        const outcome = yield* Effect.forEach(input.screens ?? [], readBack).pipe(
          Effect.flatMap((screens) =>
            Effect.gen(function* () {
              const current = yield* Ref.get(ref);
              const speakerNames = speakerNameMap(current.speakerNames);
              const startedAt = logTimestamp(logShiftMs);
              return yield* Effect.exit(restore(updater.update({ ...(current.criteria?.length ? { criteria: current.criteria } : {}), usage: current.usage, map, recent: [...recent], fresh: [...fresh], ...(screens.length ? { screens } : {}), ...(previousResponse ? { previousResponse } : {}), ...(speakerNames.size ? { speakerNames } : {}) }))).pipe(
                Effect.map((exit) => ({ exit, call: { startedAt, endedAt: logTimestamp(logShiftMs) } as CallTimes })),
              );
            }),
          ),
          Effect.flatMap(({ exit, call }) =>
            exit.pipe(
              Effect.flatMap(({ ops, usage, judge, query, processedRemarks, names, supplement }) => {
                const count = processedRemarks ?? fresh.length;
                return !Number.isInteger(count) || count <= 0 || count > fresh.length
                  ? Effect.fail({ _tag: "InvalidProcessedRemarks", message: "反映数が入力の発言数に対して不正です", ...(judge === undefined ? {} : { judge }) })
                  : Effect.succeed({ ok: true as const, ops, names, usage, judge, query, processedRemarks, supplement, count, call: call as CallTimes | undefined });
              }),
              Effect.catchCause((cause) => Effect.map(classifyUnlessInterrupt(cause), (failure) => ({ ...failure, call: call as CallTimes | undefined }))),
            ),
          ),
          Effect.catchCause((cause) => Effect.map(classifyUnlessInterrupt(cause), (failure) => ({ ...failure, call: undefined as CallTimes | undefined }))),
        );
        if (!outcome.ok) {
          yield* Ref.update(ref, (s) => ({ ...s, lastDiffFailure: diffFailureMessage(outcome.error) }));
          if (outcome.stopped) {
            yield* Ref.update(ref, (s) => ({ ...s, reflecting: [], pending: [...fresh, ...s.pending], previousResponse: undefined }));
            yield* setLifecycleState({ status: "stopped" });
            return;
          }
          if (outcome.pause) {
            const pause = outcome.pause;
            const { reason } = pause;
            const requestedAt = state.status === "paused" ? undefined : pause.retryAt;
            const now = yield* Clock.currentTimeMillis;
            const nextRetryAt = requestedAt !== undefined && requestedAt > now ? requestedAt : now + DIFF_UPDATE_RETRY_MS;
            yield* transition(Effect.gen(function* () {
              yield* Ref.update(ref, (s) => ({ ...s, screenQueue: ScreenQueue.markPaused(s.screenQueue), reflecting: [], pending: [...fresh, ...s.pending], catchUpUntil: [...fresh, ...s.pending].at(-1)?.id, diffUpdate: { status: "paused" as const, reason }, nextRetryAt, previousResponse: undefined }));
              const error = pause.message === reason ? undefined : outcome.error;
              yield* log.write({ type: "diff-update-paused", reason, ...(error === undefined ? {} : { error }) });
            }));
            return;
          }
          const event: typeof DiffEvent.Type = { type: "diff", input, ops: [], dropped: [], error: outcome.error, ...presentFields(outcome, ["judge", "call"]) };
          yield* transition(Effect.gen(function* () {
            let dropped: Dropped[] = [];
            yield* Ref.update(ref, (s) => {
              const byId = new Map(s.remarks.map((r) => [r.id, r]));
              const applied = reflectDiff({ map: s.map, explainedTerms: s.explainedTerms, criteria: s.criteria, history: s, ledger: { byId, known: s.known, processed: s.processed } }, event);
              const screenQueue = ScreenQueue.consume(s.screenQueue, event, cutoff);
              dropped = applied.dropped;
              return { ...s, ...applied.state.history, screenQueue, map: applied.state.map, discussion: observeDiscussion(s.discussion, applied.state.map, byId, applied.reflectedAt), agendaNotice: observeAgendaNotice(s.agendaNotice, applied.state.map, applied.reflectedAt), known: applied.state.ledger.known, processed: applied.state.ledger.processed,
                diffUpdate: s.diffUpdate.status === "paused" ? { status: "running" as const } : s.diffUpdate, nextRetryAt: undefined, reflecting: [], previousResponse: undefined };
            });
            yield* log.write({ ...event, dropped });
            if (log.reflected) yield* log.reflected(false);
          }));
          return;
        }
        const { accepted, before } = yield* transition(Effect.gen(function* () {
          const { event, dropped, accepted, before, reflectedAt, blindspotEvents } = yield* Ref.modify(ref, (s) => {
            const byId = new Map(s.remarks.map((r) => [r.id, r]));
            const ops = attributePeople(outcome.ops, byId);
            const event: typeof DiffEvent.Type = { type: "diff", input, ops, dropped: [], ...presentFields(outcome, ["processedRemarks", "usage", "judge", "query", "call"]) };
            const applied = reflectDiff({ map: s.map, explainedTerms: s.explainedTerms, criteria: s.criteria, history: s, ledger: { byId, known: s.known, processed: s.processed } }, event);
            const screenQueue = ScreenQueue.consume(s.screenQueue, event, cutoff);
            const accepted = acceptInferredNames(outcome.names, applied.state.ledger.known, byId);
            const observed = observeBlindspots(s.blindspots, applied.state.map, applied.state.history.round, applied.reflectedAt, s.criteria ?? []);
            return [{ event, dropped: applied.dropped, accepted, before: s.map, reflectedAt: applied.reflectedAt, blindspotEvents: observed.events }, {
              ...s, ...applied.state.history, screenQueue, diffUpdate: s.diffUpdate.status === "paused" ? { status: "running" as const } : s.diffUpdate, nextRetryAt: undefined, map: applied.state.map, reflecting: [], previousResponse: previousResponseOf(applied), blindspots: observed.state,
              discussion: observeDiscussion(s.discussion, applied.state.map, byId, applied.reflectedAt),
              agendaNotice: observeAgendaNotice(s.agendaNotice, applied.state.map, applied.reflectedAt),
              known: applied.state.ledger.known, processed: applied.state.ledger.processed, pending: [...fresh.slice(outcome.count), ...s.pending],
            }];
          });
          yield* log.write({ ...event, dropped });
          for (const blindspotEvent of blindspotEvents) yield* log.write(blindspotEvent);
          yield* reflectPending({ kind: "diff", reflectedAt });
          if (log.reflected) yield* log.reflected(true);
          return { accepted, before };
        }));
        if (state.status === "paused") yield* log.write({ type: "diff-update-resumed" });
        yield* Effect.forEach(accepted, ({ label, name, basis }) => nameSpeaker({ label, name, source: "推定", basis }), { discard: true });
        yield* transition(Effect.flatMap(Ref.get(ref), (current) => supplements.enqueue(before, current, outcome.supplement ?? updater.supplement)));
      }),
    );
  }

  const idle: Effect.Effect<void, SessionWriteFailed> = Effect.gen(function* () {
    for (;;) {
      const { inFlight } = yield* Ref.get(ref);
      if (!inFlight) return;
      if (inFlight.kind === "reserved") yield* Effect.yieldNow;
      else yield* Fiber.join(inFlight.fiber);
    }
  });

  const flushDiff = Effect.gen(function* () {
    yield* Ref.update(ref, (s) => ({ ...s, retryEnabled: false }));
    for (;;) {
      yield* idle;
      if ((yield* startDiffIfReady()) === "nothingToStart") return;
    }
  });

  const writeRemark = Effect.fnUntraced(function* (r: Remark, original?: { readonly raw: string; readonly words: readonly Word[] }, wordTimes?: readonly WordTime[]) {
    const eligible = !r.duplicate && hasContent(r.text);
    const noopFiltered = yield* Ref.modify(ref, (s): [boolean, SessionState & Runtime] => {
      const filtered = eligible && skipDiff(r, s.remarks);
      const captionNoops = filtered ? [...s.captionNoops, r] : eligible ? [] : s.captionNoops;
      return [filtered, { ...s, remarks: [...s.remarks, r], captionNoops }];
    });
    const extra = { ...(original === undefined ? {} : { raw: original.raw, words: original.words }), ...(wordTimes === undefined ? {} : { wordTimes }) };
    const noContent = !r.duplicate && !eligible;
    yield* log.write({ type: "remark", remark: r, ...(noContent ? { noContent: true } : {}), ...(noopFiltered ? { noopFiltered: true } : {}), ...extra });
    yield* notifyDiscussionIfIdle;
    if (r.duplicate || noContent || noopFiltered) return;
    yield* Ref.update(ref, (s) => ({ ...s, pending: [...s.pending, r], catchUpUntil: s.diffUpdate.status === "paused" ? r.id : s.catchUpUntil }));
  });

  return {
    push: (r, original, wordTimes) => Effect.andThen(writeRemark(r, original, wordTimes), startDiffIfReady()),
    pushMany: Effect.fnUntraced(function* (remarks) {
      for (const { remark, original, wordTimes } of remarks) yield* writeRemark(remark, original, wordTimes);
      if (remarks.length > 0) yield* startDiffIfReady();
    }),
    idle,
    pushScreen: Effect.fnUntraced(function* (change, lines) {
      const file = yield* Ref.modify(ref, (s): [string | null, SessionState & Runtime] => {
        const file = change.image ? screenFileName(change.start, s.screenFiles) : null;
        return [file, { ...s, screenFiles: file ? new Set([...s.screenFiles, file]) : s.screenFiles }];
      });
      if (change.image && file) yield* log.writeScreen(file, change.image.bytes);
      yield* transition(Effect.uninterruptible(Effect.gen(function* () {
        yield* log.write({ type: "screen", start: change.start, image: file, ...(change.ocrFailed === true ? { ocrFailed: true } : lines === undefined ? {} : { lines }) });
        yield* Ref.update(ref, (s) => ({ ...s, screenQueue: ScreenQueue.receive(s.screenQueue, { start: change.start, image: file }, s.diffUpdate.status === "paused") }));
      })));
    }),
    pushScreenOff: ({ start, reason }) => log.write({ type: "screen-off", start, reason }),
    flush: Effect.gen(function* () {
      yield* flushDiff;
      yield* supplements.drained;
      yield* transition(Effect.gen(function* () {
        if ((yield* reflectPending({ kind: "stop" })) && log.reflected) yield* log.reflected(true);
      }));
    }),
    snapshot: Effect.map(Ref.get(ref), snapshotOf),
    displaySnapshot: Effect.map(Ref.get(ref), (state) => snapshotOf(state, { includeBlindspots: true })),
    diffUpdate: Effect.map(Ref.get(ref), (s) => s.diffUpdate),
    nextRetryAt: Effect.map(Ref.get(ref), (s) => s.nextRetryAt),
    diffUpdateStatus: Effect.map(Ref.get(ref), (s): DiffUpdateStatusReport => {
      const failure = s.lastDiffFailure === undefined ? {} : { lastFailure: s.lastDiffFailure };
      return s.diffUpdate.status === "paused"
        ? { ...s.diffUpdate, nextRetryAt: s.nextRetryAt!, ...failure }
        : { status: s.diffUpdate.status === "stopped" ? "stopped" : "running", ...failure };
    }),
    wouldSkipDiff: (remark, preceding) => Effect.map(Ref.get(ref), (s) => skipDiff(remark, s.remarks, preceding)),
    unreflectedRemarks: Effect.map(Ref.get(ref), (s) => [...s.reflecting, ...s.pending].map((r) => ({ ...r }))),
    captionRemarks: Effect.map(Ref.get(ref), (s) =>
      [...s.captionNoops, ...s.reflecting, ...s.pending]
        .sort((a, b) => a.start - b.start || a.end - b.end || a.id.localeCompare(b.id))
        .map((r) => ({ ...r })),
    ),
    nameSpeaker,
    retitle,
    rejectBlindspot,
    exportJson: Effect.map(Ref.get(ref), (s) => toJsonExport(snapshotOf(s), [...s.remarks], speakerNameMap(s.speakerNames))),
  } satisfies Session;
});

type NewSessionOptions = { readonly title: string; readonly usage?: SessionUsage; readonly criteria?: readonly string[]; readonly agenda?: Agenda; readonly carryover?: Carryover; readonly images?: boolean; readonly logShiftMs?: number; readonly carriedTerms?: readonly string[] };

const createSession = Effect.fnUntraced(function* ({ title, usage = "meeting", criteria, agenda, carryover, images = true, logShiftMs = 0, carriedTerms = [] }: NewSessionOptions, updater: DiffUpdater["Service"] | undefined): Effect.fn.Return<Session, SessionWriteFailed, Scope.Scope | SessionLog> {
  const log = yield* SessionLog;
  yield* log.write({ type: "start", title, usage, ...(criteria?.length ? { criteria: [...criteria] } : {}), ...(agenda === undefined ? {} : { agenda }), ...(carryover === undefined ? {} : { carryover }) });
  if (!images) yield* log.write({
    type: ScreenInputSkippedEvent.fields.type.literal,
    reason: ScreenInputSkippedEvent.fields.reason.literal,
  });
  const queue = ScreenQueue.make();
  return yield* openSession({
    ...(criteria?.length ? { criteria: [...criteria] } : {}),
    usage,
    discussion: createDiscussionNoticeState(),
    agendaNotice: createAgendaNoticeState(agenda),
    blindspots: createBlindspotState(),
    map: mapWithAgendaAndCarryover(title, agenda, carryover),
    speakerNames: new Map(),
    pending: [],
    processed: [],
    remarks: [],
    known: new Set(),
    explainedTerms: new Map(),
    round: 0,
    changes: [],
    currentTopic: undefined,
    lastChanged: undefined,
    diffUpdate: { status: "running" },
  }, { queue: images ? queue : ScreenQueue.skipImages(queue), files: new Set() }, logShiftMs, carriedTerms, updater);
});

export const makeSession = Effect.fnUntraced(function* (options: NewSessionOptions) {
  return yield* createSession(options, yield* DiffUpdater);
});

export const makeTranscriptSession = (options: NewSessionOptions) => createSession(options, undefined);

export const restoreSession = Effect.fnUntraced(function* (events: Iterable<unknown>): Effect.fn.Return<Session, InvalidLogEvent | SessionWriteFailed, Scope.Scope | DiffUpdater | SessionLog> {
  const rows = [...events];
  const { screens, ...state } = yield* restoreState(rows);
  const carriedTerms = rows.flatMap((event) => {
    const decoded = Schema.decodeUnknownResult(VocabEvent)(event);
    return Result.isSuccess(decoded) ? decoded.success.words.filter((w) => w.source === "carried").map((w) => w.surface) : [];
  });
  return yield* openSession(state, screens, 0, carriedTerms, yield* DiffUpdater);
});
