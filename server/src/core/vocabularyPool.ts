import { Effect, Predicate, Schema, Stream } from "effect";
import { bestPhoneticScore, correctRemark, inspectVocabularyMatches, matchKey, normalizeSurface, type VocabularyWord } from "./correction.ts";
import { escapeCell } from "./markdownTable.ts";
import { InvalidLogEvent, RemarkEvent, VocabEvent, VocabPoolEvent } from "./session.ts";
import type { Word } from "./words.ts";

export const POOL_DROP_AFTER_SESSIONS = 20;
export const VOCABULARY_READING_UPDATE_SESSIONS = 2;
const READING_HISTORY_LIMIT = 5;
const SPEECH_READING_SUPPORT_MIN_SCORE = 0.7;
const SPEECH_READING_SUPPORT_MIN_MARGIN = 0.2;

export const ReadingEvidence = Schema.Struct({
  romaji: Schema.String,
  sessions: Schema.Int,
  lastSession: Schema.Int,
});
export type ReadingEvidence = typeof ReadingEvidence["Type"];

export const CandidateReadingEvidence = Schema.Struct({
  romaji: Schema.String,
  modelSessions: Schema.optionalKey(Schema.Int),
  lastModelSession: Schema.optionalKey(Schema.Int),
  speechSessions: Schema.optionalKey(Schema.Int),
  lastSpeechSession: Schema.optionalKey(Schema.Int),
});
export type CandidateReadingEvidence = typeof CandidateReadingEvidence["Type"];

export const PoolWordEvidence = Schema.Struct({
  exactReadings: Schema.optionalKey(Schema.Array(ReadingEvidence)),
  readingCandidates: Schema.optionalKey(Schema.Array(CandidateReadingEvidence)),
  readingModelCheckedSession: Schema.optionalKey(Schema.Int),
  screenSessions: Schema.optionalKey(Schema.Int),
  lastScreenSession: Schema.optionalKey(Schema.Int),
  missedReadingSessions: Schema.optionalKey(Schema.Int),
  missedMatchingSessions: Schema.optionalKey(Schema.Int),
  missedCommonSessions: Schema.optionalKey(Schema.Int),
  lastMissedSession: Schema.optionalKey(Schema.Int),
  replacementSessions: Schema.optionalKey(Schema.Int),
  replacementTotal: Schema.optionalKey(Schema.Int),
  commonReplacementSessions: Schema.optionalKey(Schema.Int),
  commonReplacementTotal: Schema.optionalKey(Schema.Int),
  lastReplacementSession: Schema.optionalKey(Schema.Int),
});
export type PoolWordEvidence = typeof PoolWordEvidence["Type"];

export const ReadingHistoryEntry = Schema.Struct({
  romaji: Schema.NullOr(Schema.String),
  untilSession: Schema.Int,
  reason: Schema.Literal("auto-reading"),
});

export const PoolWord = Schema.Struct({
  surface: Schema.String,
  romaji: Schema.NullOr(Schema.String),
  source: Schema.Literals(["spoken", "user", "screen"]),
  lastSpoken: Schema.Int,
  evidence: Schema.optionalKey(PoolWordEvidence),
  autoRead: Schema.optionalKey(Schema.Boolean),
  readingHistory: Schema.optionalKey(Schema.Array(ReadingHistoryEntry)),
});
export type PoolWord = typeof PoolWord["Type"];

export const VocabularyPool = Schema.Struct({
  sessions: Schema.Int,
  words: Schema.Array(PoolWord),
});
export type VocabularyPool = typeof VocabularyPool["Type"];

export const emptyPool: VocabularyPool = { sessions: 0, words: [] };

export function beginPoolSession(pool: VocabularyPool): { pool: VocabularyPool; session: number; words: ReadonlyArray<PoolWord> } {
  const session = pool.sessions + 1;
  return { pool: { sessions: session, words: pool.words }, session, words: pool.words.filter((word) => word.source !== "screen") };
}

export type SessionWordEvidence = {
  readonly exactReadings?: ReadonlyArray<string>;
  readonly speechReadings?: ReadonlyArray<string>;
  readonly screen?: boolean;
  readonly missed?: {
    readonly reading?: boolean;
    readonly matching?: boolean;
    readonly common?: boolean;
  };
  readonly replacements?: {
    readonly total: number;
    readonly common: number;
  };
};

export type WordUsage = {
  readonly surface: string;
  readonly romaji: string | null;
  readonly spoken: boolean;
  readonly user: boolean;
  readonly evidence?: SessionWordEvidence;
};
export type PoolSessionUsage = { readonly session: number; readonly words: ReadonlyArray<WordUsage> };

const resolvePoolRomaji = (before: PoolWord | undefined, now: WordUsage | undefined): string | null =>
  now?.user === true && now.romaji !== null ? now.romaji : (before?.romaji ?? now?.romaji ?? null);

const incrementSessionCount = (count: number | undefined, lastSession: number | undefined, session: number): readonly [number, number] =>
  lastSession !== undefined && lastSession >= session ? [count ?? 0, lastSession] : [(count ?? 0) + 1, session];

const mergeExactReadings = (
  before: ReadonlyArray<ReadingEvidence> | undefined,
  observed: ReadonlyArray<string> | undefined,
  session: number,
  ignoreThroughSession: number | undefined,
): ReadingEvidence[] | undefined => {
  if (observed === undefined || observed.length === 0 || (ignoreThroughSession !== undefined && session <= ignoreThroughSession)) return before === undefined ? undefined : [...before];
  const merged = new Map((before ?? []).map((entry) => [entry.romaji, entry] as const));
  for (const romaji of observed) {
    const current = merged.get(romaji);
    if ((current?.lastSession ?? -1) >= session) continue;
    merged.set(romaji, {
      romaji,
      sessions: (current?.sessions ?? 0) + 1,
      lastSession: session,
    });
  }
  return [...merged.values()];
};

const mergeReadingCandidates = (
  before: ReadonlyArray<CandidateReadingEvidence> | undefined,
  observed: ReadonlyArray<string> | undefined,
  session: number,
  ignoreThroughSession: number | undefined,
): CandidateReadingEvidence[] | undefined => {
  if (observed === undefined || observed.length === 0 || (ignoreThroughSession !== undefined && session <= ignoreThroughSession)) return before === undefined ? undefined : before.map((entry) => ({ ...entry }));
  const merged = new Map((before ?? []).map((entry) => [entry.romaji, { ...entry }] as const));
  for (const romaji of observed) {
    const current = merged.get(romaji) ?? { romaji };
    if ((current.lastSpeechSession ?? -1) < session) {
      merged.set(romaji, {
        ...current,
        speechSessions: (current.speechSessions ?? 0) + 1,
        lastSpeechSession: session,
      });
    }
  }
  return [...merged.values()];
};

type MutablePoolWordEvidence = { -readonly [K in keyof PoolWordEvidence]?: PoolWordEvidence[K] };

const mergeMissedEvidence = (merged: MutablePoolWordEvidence, missed: NonNullable<SessionWordEvidence["missed"]>, session: number): void => {
  if ((merged.lastMissedSession ?? -1) >= session) return;
  if (missed.reading === true) merged.missedReadingSessions = (merged.missedReadingSessions ?? 0) + 1;
  if (missed.matching === true) merged.missedMatchingSessions = (merged.missedMatchingSessions ?? 0) + 1;
  if (missed.common === true) merged.missedCommonSessions = (merged.missedCommonSessions ?? 0) + 1;
  merged.lastMissedSession = session;
};

const mergeReplacementEvidence = (merged: MutablePoolWordEvidence, replacements: NonNullable<SessionWordEvidence["replacements"]>, session: number): void => {
  if ((merged.lastReplacementSession ?? -1) >= session) return;
  merged.replacementSessions = (merged.replacementSessions ?? 0) + 1;
  merged.replacementTotal = (merged.replacementTotal ?? 0) + replacements.total;
  if (replacements.common > 0) {
    merged.commonReplacementSessions = (merged.commonReplacementSessions ?? 0) + 1;
    merged.commonReplacementTotal = (merged.commonReplacementTotal ?? 0) + replacements.common;
  }
  merged.lastReplacementSession = session;
};

const mergeReadingEvidence = (merged: MutablePoolWordEvidence, before: PoolWordEvidence | undefined, now: SessionWordEvidence, session: number, ignoreThroughSession: number | undefined): void => {
  const exactReadings = mergeExactReadings(before?.exactReadings, now.exactReadings, session, ignoreThroughSession);
  if (exactReadings !== undefined && exactReadings.length > 0) merged.exactReadings = exactReadings;
  else delete merged.exactReadings;
  const readingCandidates = mergeReadingCandidates(before?.readingCandidates, now.speechReadings, session, ignoreThroughSession);
  if (readingCandidates !== undefined && readingCandidates.length > 0) merged.readingCandidates = readingCandidates;
  else delete merged.readingCandidates;
};

const mergeEvidence = (before: PoolWordEvidence | undefined, now: SessionWordEvidence | undefined, session: number, ignoreReadingsThroughSession?: number): PoolWordEvidence | undefined => {
  if (now === undefined) return before;
  const merged: MutablePoolWordEvidence = { ...before };
  if (now.screen === true) {
    const [count, last] = incrementSessionCount(merged.screenSessions, merged.lastScreenSession, session);
    merged.screenSessions = count;
    merged.lastScreenSession = last;
  }
  if (now.missed !== undefined) mergeMissedEvidence(merged, now.missed, session);
  if (now.replacements !== undefined) mergeReplacementEvidence(merged, now.replacements, session);
  mergeReadingEvidence(merged, before, now, session, ignoreReadingsThroughSession);
  return Object.keys(merged).length === 0 ? undefined : merged;
};

const chooseReadingUpdate = (evidence: PoolWordEvidence | undefined, current: string | null): string | undefined => {
  const key = current === null ? undefined : matchKey(current);
  const differs = (romaji: string) => matchKey(romaji) !== key;
  const exactEntries = (evidence?.exactReadings ?? [])
    .filter((entry) => entry.sessions >= VOCABULARY_READING_UPDATE_SESSIONS && differs(entry.romaji));
  const exact = new Set(exactEntries.map((entry) => entry.romaji));
  const candidates = (evidence?.readingCandidates ?? [])
    .filter((entry) => (entry.modelSessions ?? 0) >= 1 && ((entry.speechSessions ?? 0) >= VOCABULARY_READING_UPDATE_SESSIONS || exact.has(entry.romaji)) && differs(entry.romaji))
    .sort((a, b) => (a.speechSessions ?? 0) !== (b.speechSessions ?? 0) ? (b.speechSessions ?? 0) - (a.speechSessions ?? 0) : (b.lastSpeechSession ?? 0) - (a.lastSpeechSession ?? 0));
  const best = candidates[0];
  if (best === undefined) return undefined;
  if (exactEntries.some((entry) => entry.romaji !== best.romaji)) return undefined;
  return candidates.length > 1 && (candidates[1]!.speechSessions ?? 0) === (best.speechSessions ?? 0) ? undefined : best.romaji;
};

const withoutReadingEvidence = (evidence: PoolWordEvidence | undefined): PoolWordEvidence | undefined => {
  if (evidence === undefined) return undefined;
  const { exactReadings: _exactReadings, readingCandidates: _readingCandidates, ...rest } = evidence;
  return Object.keys(rest).length === 0 ? undefined : rest;
};

const present = <T extends object>(value: T | undefined): { readonly evidence?: T } => value === undefined ? {} : { evidence: value };

const lastEvidenceSession = (evidence: PoolWordEvidence | undefined): number => Math.max(
  evidence?.lastScreenSession ?? 0,
  evidence?.lastMissedSession ?? 0,
  evidence?.lastReplacementSession ?? 0,
  ...(evidence?.exactReadings ?? []).map((entry) => entry.lastSession),
  ...(evidence?.readingCandidates ?? []).flatMap((entry) => [entry.lastModelSession ?? 0, entry.lastSpeechSession ?? 0]),
  0,
);

type ReadingUpdate = {
  readonly romaji: string | null;
  readonly evidence: PoolWordEvidence | undefined;
  readonly autoRead: boolean | undefined;
  readonly readingHistory: ReadonlyArray<typeof ReadingHistoryEntry.Type> | undefined;
  readonly confirmed: boolean;
};

const applyReadingUpdate = (
  romaji: string | null,
  evidence: PoolWordEvidence | undefined,
  autoRead: boolean | undefined,
  readingHistory: ReadonlyArray<typeof ReadingHistoryEntry.Type> | undefined,
  session: number,
): ReadingUpdate => {
  const updated = chooseReadingUpdate(evidence, romaji);
  if (updated === undefined) return { romaji, evidence, autoRead, readingHistory, confirmed: false };
  return {
    romaji: updated,
    evidence: withoutReadingEvidence(evidence),
    autoRead: true,
    readingHistory: [
      ...(readingHistory ?? []),
      { romaji, untilSession: session, reason: "auto-reading" as const },
    ].slice(-READING_HISTORY_LIMIT),
    confirmed: true,
  };
};

const finishLastSpoken = (before: PoolWord | undefined, now: WordUsage | undefined, session: number): number => {
  if (now?.spoken !== true) return before?.lastSpoken ?? 0;
  return Math.max(before?.lastSpoken ?? 0, session);
};

const finishReadingState = (
  user: boolean,
  before: PoolWord | undefined,
  now: WordUsage | undefined,
  merged: PoolWordEvidence | undefined,
  session: number,
): ReadingUpdate => {
  const romaji = resolvePoolRomaji(before, now);
  if (user) return { romaji, evidence: merged, autoRead: undefined, readingHistory: before?.readingHistory, confirmed: false };
  return applyReadingUpdate(romaji, merged, before?.autoRead, before?.readingHistory, session);
};

const poolSourceOf = (user: boolean, provisional: boolean, now: WordUsage | undefined, confirmed: boolean): PoolWord["source"] => {
  if (user) return "user";
  return provisional && now?.spoken !== true && !confirmed ? "screen" : "spoken";
};

const finishedWordOf = (surface: string, user: boolean, source: PoolWord["source"], lastSpoken: number, updated: ReadingUpdate): PoolWord => ({
  surface,
  romaji: updated.romaji,
  source,
  lastSpoken,
  ...present(updated.evidence),
  ...(updated.autoRead === undefined ? {} : { autoRead: updated.autoRead }),
  ...(updated.readingHistory === undefined || updated.readingHistory.length === 0 ? {} : { readingHistory: updated.readingHistory }),
});

const finishPoolWord = (
  surface: string,
  before: PoolWord | undefined,
  now: WordUsage | undefined,
  usage: PoolSessionUsage,
  sessions: number,
): PoolWord[] => {
  const user = before?.source === "user" || now?.user === true;
  const provisional = before?.source === "screen";
  const lastSpoken = finishLastSpoken(before, now, usage.session);
  const ignoreThrough = before?.readingHistory?.at(-1)?.untilSession;
  const merged = mergeEvidence(before?.evidence, now?.evidence, usage.session, ignoreThrough);
  const updated = finishReadingState(user, before, now, merged, usage.session);
  if (updated.romaji === null && !user && lastSpoken === 0 && !provisional) return [];
  const lastActive = Math.max(lastSpoken, lastEvidenceSession(updated.evidence));
  if (!user && sessions - lastActive >= POOL_DROP_AFTER_SESSIONS) return [];
  const source = poolSourceOf(user, provisional, now, updated.confirmed);
  return [finishedWordOf(surface, user, source, lastSpoken, updated)];
};

export function finishPoolSession(pool: VocabularyPool, usage: PoolSessionUsage): VocabularyPool {
  const sessions = Math.max(pool.sessions, usage.session);
  const prior = new Map(pool.words.map((w) => [w.surface, w] as const));
  const used = new Map(usage.words.map((w) => [w.surface, w] as const));
  const surfaces = [...new Set([...prior.keys(), ...usage.words.filter((w) => w.spoken || w.user).map((w) => w.surface)])];
  const words = surfaces.flatMap((surface) => finishPoolWord(surface, prior.get(surface), used.get(surface), usage, sessions));
  return { sessions, words };
}

export function readingCandidatesOf(pool: VocabularyPool): ReadonlyMap<string, ReadonlyArray<string>> {
  return new Map(pool.words.flatMap((word) => {
    const readings = (word.evidence?.readingCandidates ?? []).filter((entry) => (entry.modelSessions ?? 0) > 0).map((entry) => entry.romaji);
    return readings.length === 0 ? [] : [[word.surface, readings] as const];
  }));
}

export function noteModelReadings(pool: VocabularyPool, session: number, checkedSurfaces: ReadonlyArray<string>, readings: ReadonlyMap<string, string>): VocabularyPool {
  const checked = new Set(checkedSurfaces);
  return {
    sessions: pool.sessions,
    words: pool.words.map((word) => {
      if (!checked.has(word.surface) || word.source === "user") return word;
      const evidence: { -readonly [K in keyof PoolWordEvidence]?: PoolWordEvidence[K] } = { ...word.evidence, readingModelCheckedSession: session };
      const romaji = readings.get(word.surface);
      if (romaji !== undefined && (word.romaji === null || matchKey(romaji) !== matchKey(word.romaji))) {
        const candidates = new Map((evidence.readingCandidates ?? []).map((entry) => [entry.romaji, { ...entry }] as const));
        const current = candidates.get(romaji) ?? { romaji };
        if ((current.lastModelSession ?? -1) < session) {
          candidates.set(romaji, {
            ...current,
            modelSessions: (current.modelSessions ?? 0) + 1,
            lastModelSession: session,
          });
        }
        evidence.readingCandidates = [...candidates.values()];
      }
      return { ...word, evidence };
    }),
  };
}

export function provisionalScreenPoolWords(usage: PoolSessionUsage, session: number, readings: ReadonlyMap<string, string>): PoolWord[] {
  return usage.words.flatMap((word) => {
    if (word.user || word.evidence?.screen !== true) return [];
    const candidate = readings.get(word.surface);
    if (candidate === undefined || (word.romaji !== null && matchKey(candidate) === matchKey(word.romaji))) return [];
    const base = mergeEvidence(undefined, word.evidence, session) ?? {};
    const candidates = new Map((base.readingCandidates ?? []).map((entry) => [entry.romaji, { ...entry }] as const));
    const current = candidates.get(candidate) ?? { romaji: candidate };
    candidates.set(candidate, { ...current, modelSessions: (current.modelSessions ?? 0) + 1, lastModelSession: session });
    return [{
      surface: word.surface,
      romaji: word.romaji,
      source: "screen" as const,
      lastSpoken: 0,
      evidence: {
        ...base,
        readingModelCheckedSession: session,
        readingCandidates: [...candidates.values()],
      },
    }];
  });
}

export function forgetPoolWord(pool: VocabularyPool, surface: string): VocabularyPool | undefined {
  if (!pool.words.some((w) => w.surface === surface)) return undefined;
  return { sessions: pool.sessions, words: pool.words.filter((w) => w.surface !== surface) };
}

const POOL_SOURCE_LABELS = { spoken: "話された語", user: "足した語", screen: "画面の語" } as const;
const NEVER_SPOKEN = "未";

const evidenceSummary = (word: PoolWord): string => {
  const evidence = word.evidence;
  const parts: string[] = [];
  if (word.autoRead === true) parts.push("読みを自動修正");
  if (evidence !== undefined) {
    const missed = [
      evidence.missedReadingSessions === undefined ? undefined : `読み違い ${evidence.missedReadingSessions}`,
      evidence.missedMatchingSessions === undefined ? undefined : `突合不足 ${evidence.missedMatchingSessions}`,
      evidence.missedCommonSessions === undefined ? undefined : `共通語 ${evidence.missedCommonSessions}`,
    ].filter((part) => part !== undefined);
    if (missed.length > 0) parts.push(`効かない: ${missed.join("・")}`);
    if ((evidence.commonReplacementTotal ?? 0) > 0) parts.push(`共通語の置換 ${evidence.commonReplacementTotal}`);
  }
  return parts.length === 0 ? "-" : parts.join(" / ");
};

export function formatPoolTable(pool: VocabularyPool): string {
  if (pool.words.length === 0) return "溜まりに語がありません\n";
  const line = (cells: string[]) => `| ${cells.map(escapeCell).join(" | ")} |`;
  const header = ["表記", "読み", "出どころ", "最後に話されてからのセッション数", "自動改善"];
  const rows = pool.words.map((w) => [
    w.surface,
    w.romaji ?? "不明",
    POOL_SOURCE_LABELS[w.source],
    w.lastSpoken === 0 ? NEVER_SPOKEN : String(pool.sessions - w.lastSpoken),
    evidenceSummary(w),
  ]);
  return [line(header), line(header.map(() => "---")), ...rows.map(line)].join("\n") + "\n";
}

const typeOf = (event: unknown): unknown => (Predicate.isObject(event) && "type" in event ? event.type : undefined);
const decodeRemark = Schema.decodeUnknownEffect(RemarkEvent);
const decodeVocab = Schema.decodeUnknownEffect(VocabEvent);
const decodePoolSession = Schema.decodeUnknownEffect(VocabPoolEvent);

type VocabState = {
  readonly surface: string;
  readonly romaji: string | null;
  readonly user: boolean;
  readonly screen: boolean;
  readonly firstIndex: number;
  readonly autoRead: boolean | undefined;
};

type RemarkState = {
  readonly index: number;
  readonly event: typeof RemarkEvent.Type;
};

const contiguousRomaji = (words: readonly Word[], start: number, end: number): string | undefined => {
  const covering = words
    .filter((word) => word.location >= start && word.location + word.length <= end)
    .sort((a, b) => a.location - b.location);
  if (covering.length === 0 || covering[0]!.location !== start) return undefined;
  let at = start;
  for (const word of covering) {
    if (word.location !== at) return undefined;
    at += word.length;
  }
  if (at !== end) return undefined;
  const romaji = covering.map((word) => word.romaji).join("");
  return romaji === "" ? undefined : romaji;
};

const exactSurfaceReading = (text: string, words: readonly Word[], surface: string): string | undefined => {
  const readings = new Set<string>();
  let from = 0;
  for (;;) {
    const start = text.indexOf(surface, from);
    if (start < 0) break;
    from = start + surface.length;
    const romaji = contiguousRomaji(words, start, start + surface.length);
    if (romaji !== undefined) readings.add(romaji);
  }
  return readings.size === 1 ? [...readings][0] : undefined;
};

const addEvidence = (evidence: SessionWordEvidence, patch: SessionWordEvidence): SessionWordEvidence => {
  const missed = patch.missed === undefined ? evidence.missed : { ...evidence.missed, ...patch.missed };
  const replacements = patch.replacements === undefined ? evidence.replacements : patch.replacements;
  return {
    ...evidence,
    ...patch,
    ...(missed === undefined ? {} : { missed }),
    ...(replacements === undefined ? {} : { replacements }),
  };
};

const supportedReadingsIn = (
  candidates: ReadonlyArray<string>,
  supported: ReadonlySet<string>,
  currentScore: number,
  raw: string,
  words: readonly Word[],
): ReadonlyArray<string> =>
  candidates.filter((candidate) => {
    if (supported.has(candidate)) return false;
    const score = bestPhoneticScore(candidate, raw, words);
    return score >= SPEECH_READING_SUPPORT_MIN_SCORE && score - currentScore >= SPEECH_READING_SUPPORT_MIN_MARGIN;
  });

const speechReadingsOf = (
  surface: string,
  vocab: VocabState,
  remarks: ReadonlyArray<RemarkState>,
  candidateReadings: ReadonlyMap<string, ReadonlyArray<string>>,
): ReadonlyArray<string> => {
  const candidates = candidateReadings.get(surface) ?? [];
  if (candidates.length === 0 || vocab.romaji === null) return [];
  const normalizedSurface = normalizeSurface(surface);
  const supported = new Set<string>();
  for (const { index, event } of remarks) {
    if (index < vocab.firstIndex || event.words === undefined) continue;
    const raw = event.raw ?? event.remark.text;
    // 正しい表記に付く romaji は tokenizer の読みで、発音の裏付けにならない。
    if (normalizeSurface(raw).includes(normalizedSurface)) continue;
    const currentScore = bestPhoneticScore(vocab.romaji, raw, event.words);
    for (const candidate of supportedReadingsIn(candidates, supported, currentScore, raw, event.words)) supported.add(candidate);
  }
  return [...supported];
};

const readingEvidenceOf = (
  surface: string,
  vocab: VocabState,
  remarks: ReadonlyArray<RemarkState>,
  candidateReadings: ReadonlyMap<string, ReadonlyArray<string>>,
): SessionWordEvidence => {
  const exactReadings = new Set<string>();
  for (const { event } of remarks) {
    if (event.words === undefined) continue;
    const exactReading = exactSurfaceReading(event.raw ?? event.remark.text, event.words, surface);
    if (exactReading !== undefined && (vocab.romaji === null || matchKey(exactReading) !== matchKey(vocab.romaji))) exactReadings.add(exactReading);
  }
  const speechReadings = speechReadingsOf(surface, vocab, remarks, candidateReadings);
  return {
    ...(exactReadings.size === 0 ? {} : { exactReadings: [...exactReadings] }),
    ...(speechReadings.length === 0 ? {} : { speechReadings }),
  };
};

type ReplacementCounts = Map<string, { total: number; common: number }>;
type MissedReasons = Map<string, { reading?: boolean; matching?: boolean; common?: boolean }>;

const correctedEntriesOf = (eligible: ReadonlyArray<VocabState>, normalizedRaw: string, normalizedText: string): VocabState[] =>
  eligible.filter((entry) => !normalizedRaw.includes(normalizeSurface(entry.surface)) && normalizedText.includes(normalizeSurface(entry.surface)));

const countReplacementEvidence = (
  eligible: ReadonlyArray<VocabState>,
  correctedEntries: ReadonlyArray<VocabState>,
  raw: string,
  remarkWords: readonly Word[],
  commonWords: ReadonlySet<string>,
  replacementCounts: ReplacementCounts,
): void => {
  if (correctedEntries.length === 0) return;
  const words = eligible.map((entry): VocabularyWord => ({ surface: entry.surface, romaji: entry.romaji!, source: entry.user ? "user" : "screen" }));
  const probe = correctRemark(words, raw, remarkWords, commonWords);
  const replacementsBySurface = new Map<string, typeof probe.replacements>();
  for (const replacement of probe.replacements) {
    replacementsBySurface.set(replacement.surface, [...replacementsBySurface.get(replacement.surface) ?? [], replacement]);
  }
  for (const entry of correctedEntries) {
    const probes = replacementsBySurface.get(entry.surface) ?? [];
    const count = replacementCounts.get(entry.surface) ?? { total: 0, common: 0 };
    count.total += Math.max(1, probes.length);
    count.common += probes.filter((replacement) => commonWords.has(replacement.span)).length;
    replacementCounts.set(entry.surface, count);
  }
};

const missedReasonOf = (inspection: ReturnType<typeof inspectVocabularyMatches> extends ReadonlyMap<string, infer T> ? T : never): "reading" | "matching" | "common" | undefined => {
  if (inspection.kind === "reading-mismatch") return "reading";
  if (inspection.kind === "common-words") return "common";
  if (inspection.kind === "matching") return "matching";
  return undefined;
};

const countMissedEvidence = (
  eligible: ReadonlyArray<VocabState>,
  correctedEntries: ReadonlyArray<VocabState>,
  normalizedRaw: string,
  raw: string,
  remarkWords: readonly Word[],
  commonWords: ReadonlySet<string>,
  missed: MissedReasons,
): void => {
  const missedEntries = eligible.filter((entry) => !correctedEntries.includes(entry) && !normalizedRaw.includes(normalizeSurface(entry.surface)));
  if (missedEntries.length === 0) return;
  const words = missedEntries.map((entry): VocabularyWord => ({ surface: entry.surface, romaji: entry.romaji!, source: entry.user ? "user" : "screen" }));
  const inspections = inspectVocabularyMatches(words, raw, remarkWords, commonWords);
  for (const entry of missedEntries) {
    const inspection = inspections.get(entry.surface);
    if (inspection === undefined) continue;
    const reason = missedReasonOf(inspection);
    if (reason === undefined) continue;
    missed.set(entry.surface, { ...missed.get(entry.surface), [reason]: true });
  }
};

const scanRemarkEvidence = (
  entries: ReadonlyArray<VocabState>,
  index: number,
  event: typeof RemarkEvent.Type,
  commonWords: ReadonlySet<string>,
  replacementCounts: ReplacementCounts,
  missed: MissedReasons,
): void => {
  if (event.words === undefined) return;
  const eligible = entries.filter((entry) => entry.firstIndex <= index);
  if (eligible.length === 0) return;
  const raw = event.raw ?? event.remark.text;
  const normalizedRaw = normalizeSurface(raw);
  const correctedEntries = correctedEntriesOf(eligible, normalizedRaw, normalizeSurface(event.remark.text));
  countReplacementEvidence(eligible, correctedEntries, raw, event.words, commonWords, replacementCounts);
  countMissedEvidence(eligible, correctedEntries, normalizedRaw, raw, event.words, commonWords, missed);
};

const analyzeVocabularyEvidence = (
  vocabulary: ReadonlyMap<string, VocabState>,
  remarks: ReadonlyArray<RemarkState>,
  commonWords: ReadonlySet<string>,
  candidateReadings: ReadonlyMap<string, ReadonlyArray<string>>,
): Map<string, SessionWordEvidence> => {
  const result = new Map<string, SessionWordEvidence>();
  for (const [surface, vocab] of vocabulary) {
    const evidence: SessionWordEvidence = {
      ...(vocab.screen ? { screen: true as const } : {}),
      ...readingEvidenceOf(surface, vocab, remarks, candidateReadings),
    };
    if (Object.keys(evidence).length > 0) result.set(surface, evidence);
  }

  const entries = [...vocabulary.values()].filter((v) => v.romaji !== null);
  const replacementCounts: ReplacementCounts = new Map();
  const missed: MissedReasons = new Map();
  for (const { index, event } of remarks) {
    scanRemarkEvidence(entries, index, event, commonWords, replacementCounts, missed);
  }

  for (const [surface, count] of replacementCounts) {
    result.set(surface, addEvidence(result.get(surface) ?? {}, { replacements: count }));
  }
  for (const [surface, reasons] of missed) {
    result.set(surface, addEvidence(result.get(surface) ?? {}, { missed: reasons }));
  }
  return result;
};

const autoReadAfter = (known: VocabState | undefined, word: typeof VocabEvent.Type.words[number]): boolean =>
  word.source !== "user" && ((known?.autoRead ?? false) || word.autoRead === true);

const rememberVocabWords = (vocab: Map<string, VocabState>, words: ReadonlyArray<typeof VocabEvent.Type.words[number]>, index: number): void => {
  for (const w of words) {
    if (w.surface === "") continue;
    const known = vocab.get(w.surface);
    if (w.source === "user" && known !== undefined) vocab.delete(w.surface);
    const romaji = w.source === "user" && w.romaji !== null ? w.romaji : (known?.romaji ?? w.romaji);
    vocab.set(w.surface, {
      surface: w.surface,
      romaji,
      user: (known?.user ?? false) || w.source === "user",
      screen: (known?.screen ?? false) || w.source === "screen",
      firstIndex: known?.firstIndex ?? index,
      autoRead: autoReadAfter(known, w),
    });
  }
};

const collectVocabularyEvents = Effect.fnUntraced(function* <E>(events: Stream.Stream<unknown, E>) {
  let session: number | undefined;
  const vocab = new Map<string, VocabState>();
  const remarks: RemarkState[] = [];
  const list = [...(yield* Stream.runCollect(events))];
  for (const [index, event] of list.entries()) {
    const invalid = (error: { message: string }) => new InvalidLogEvent({ index, reason: error.message });
    const type = typeOf(event);
    if (type === VocabPoolEvent.fields.type.literal) {
      const e = yield* decodePoolSession(event).pipe(Effect.mapError(invalid));
      session ??= e.session;
    } else if (type === VocabEvent.fields.type.literal) {
      const e = yield* decodeVocab(event).pipe(Effect.mapError(invalid));
      rememberVocabWords(vocab, e.words, index);
    } else if (type === RemarkEvent.fields.type.literal) {
      const e = yield* decodeRemark(event).pipe(Effect.mapError(invalid));
      remarks.push({ index, event: e });
    }
  }
  return { session, vocab, remarks };
});

const asciiWordSurface = (normalized: string): boolean => /^[a-z0-9]+$/.test(normalized);

const containsSpokenSurface = (text: string, normalizedSurface: string): boolean => {
  const normalizedText = normalizeSurface(text);
  if (!asciiWordSurface(normalizedSurface)) return normalizedText.includes(normalizedSurface);
  let from = 0;
  for (;;) {
    const index = normalizedText.indexOf(normalizedSurface, from);
    if (index < 0) return false;
    const before = index === 0 ? undefined : normalizedText[index - 1]!;
    const after = normalizedText[index + normalizedSurface.length];
    if ((before === undefined || !/[a-z0-9]/.test(before)) && (after === undefined || !/[a-z0-9]/.test(after))) return true;
    from = index + normalizedSurface.length;
  }
};

type AlignmentPair = { readonly raw: number; readonly final: number };
type CorrectionProbe = {
  readonly replacements: ReturnType<typeof correctRemark>["replacements"];
  readonly reproduced: boolean;
  readonly alignment: readonly AlignmentPair[] | undefined;
  readonly asciiSurfaces: ReadonlySet<string>;
  readonly normalizedFinal: string;
  readonly rawOffsets: readonly number[];
};
type CorrectionProbes = Map<object, CorrectionProbe>;

type NormalizedText = {
  readonly text: string;
  readonly offsets: readonly number[];
};

const normalizeWithOffsets = (text: string): NormalizedText => {
  const offsets = new Array<number>(text.length + 1);
  let normalized = "";
  let index = 0;
  while (index < text.length) {
    offsets[index] = normalized.length;
    const char = String.fromCodePoint(text.codePointAt(index)!);
    if (char.length === 2) offsets[index + 1] = normalized.length;
    normalized += normalizeSurface(char);
    index += char.length;
  }
  offsets[text.length] = normalized.length;
  return { text: normalized, offsets };
};

const ALIGNMENT_CELL_LIMIT = 1_000_000;

const alignmentCostsOf = (raw: string, final: string, width: number): Uint32Array => {
  const costs = new Uint32Array((raw.length + 1) * width);
  for (let r = 1; r <= raw.length; r++) costs[r * width] = r;
  for (let f = 1; f <= final.length; f++) costs[f] = f;
  for (let r = 1; r <= raw.length; r++) {
    for (let f = 1; f <= final.length; f++) {
      const substitution = costs[(r - 1) * width + f - 1]! + (raw[r - 1] === final[f - 1] ? 0 : 1);
      costs[r * width + f] = Math.min(substitution, costs[(r - 1) * width + f]! + 1, costs[r * width + f - 1]! + 1);
    }
  }
  return costs;
};

const traceAlignment = (raw: string, final: string, width: number, costs: Uint32Array): AlignmentPair[] => {
  const pairs: AlignmentPair[] = [];
  let r = raw.length;
  let f = final.length;
  while (r > 0 || f > 0) {
    const current = costs[r * width + f]!;
    const substitution = r > 0 && f > 0 && current === costs[(r - 1) * width + f - 1]! + (raw[r - 1] === final[f - 1] ? 0 : 1);
    if (substitution) {
      if (raw[r - 1] === final[f - 1]) pairs.push({ raw: r - 1, final: f - 1 });
      r--;
      f--;
    } else if (r > 0 && current === costs[(r - 1) * width + f]! + 1) {
      r--;
    } else {
      f--;
    }
  }
  return pairs.reverse();
};

const alignmentOf = (raw: string, final: string): AlignmentPair[] | undefined => {
  if (raw.length * final.length > ALIGNMENT_CELL_LIMIT) return undefined;
  const width = final.length + 1;
  return traceAlignment(raw, final, width, alignmentCostsOf(raw, final, width));
};

const correctionProbeOf = (
  index: number,
  event: typeof RemarkEvent.Type,
  entries: ReadonlyArray<VocabState>,
  commonWords: ReadonlySet<string>,
  probes: CorrectionProbes,
): CorrectionProbe | undefined => {
  if (event.raw === undefined || event.words === undefined) return undefined;
  const cached = probes.get(event);
  if (cached !== undefined) return cached;
  const vocabulary = entries.flatMap((entry) => entry.firstIndex > index || entry.romaji === null
    ? []
    : [{ surface: entry.surface, romaji: entry.romaji, source: entry.user ? "user" as const : "screen" as const, ...(entry.autoRead ? { autoRead: true } : {}) }]);
  const correction = correctRemark(vocabulary, event.raw, event.words, commonWords);
  const reproduced = correction.text === event.remark.text;
  const normalizedRaw = normalizeWithOffsets(event.raw);
  const normalizedFinal = normalizeWithOffsets(event.remark.text);
  const probe = {
    replacements: correction.replacements,
    reproduced,
    alignment: reproduced ? undefined : alignmentOf(normalizedRaw.text, normalizedFinal.text),
    asciiSurfaces: new Set(vocabulary.flatMap((word) => {
      const surface = normalizeSurface(word.surface);
      return printableAsciiSurface(surface) ? [surface] : [];
    })),
    normalizedFinal: normalizedFinal.text,
    rawOffsets: normalizedRaw.offsets,
  };
  probes.set(event, probe);
  return probe;
};

const insideFinalSpan = (pair: AlignmentPair, start: number, end: number): boolean => pair.final >= start && pair.final < end;

const runHasAnchor = (
  alignment: readonly AlignmentPair[],
  run: readonly number[],
  rawStart: number,
  rawEnd: number,
  candidateStart: number,
  candidateEnd: number,
): boolean => run.some((index) => {
  const pair = alignment[index]!;
  return !insideFinalSpan(pair, candidateStart, candidateEnd) && (pair.raw < rawStart || pair.raw >= rawEnd);
});

const anchoredInsideCandidate = (
  alignment: readonly AlignmentPair[],
  rawStart: number,
  rawEnd: number,
  candidateStart: number,
  candidateEnd: number,
): ReadonlySet<number> => {
  const anchored = new Set<number>();
  let run: number[] = [];
  const flush = () => {
    if (runHasAnchor(alignment, run, rawStart, rawEnd, candidateStart, candidateEnd)) {
      for (const index of run) if (insideFinalSpan(alignment[index]!, candidateStart, candidateEnd)) anchored.add(index);
    }
    run = [];
  };
  for (let index = 0; index < alignment.length; index++) {
    const previous = alignment[index - 1];
    const pair = alignment[index]!;
    if (previous !== undefined && (pair.raw !== previous.raw + 1 || pair.final !== previous.final + 1)) flush();
    run.push(index);
  }
  flush();
  return anchored;
};

const finalIntervalOf = (
  alignment: readonly AlignmentPair[],
  rawStart: number,
  rawEnd: number,
  finalLength: number,
  ignoredFinalStart: number,
  ignoredFinalEnd: number,
): readonly [number, number] => {
  const anchored = anchoredInsideCandidate(alignment, rawStart, rawEnd, ignoredFinalStart, ignoredFinalEnd);
  let start = 0;
  let end = finalLength;
  for (const [index, pair] of alignment.entries()) {
    if (insideFinalSpan(pair, ignoredFinalStart, ignoredFinalEnd) && !anchored.has(index)) continue;
    if (pair.raw < rawStart) start = pair.final + 1;
    if (pair.raw >= rawEnd) {
      end = pair.final;
      break;
    }
  }
  return [start, end];
};

const printableAscii = (char: string): boolean => /[!-~]/.test(char);
const printableAsciiSurface = (normalized: string): boolean => /^[!-~]+$/.test(normalized);

const explainableAsciiRun = (run: string, asciiSurfaces: ReadonlySet<string>): boolean => {
  if (run === "") return true;
  const reachable = new Array<boolean>(run.length + 1).fill(false);
  reachable[0] = true;
  for (let i = 0; i < run.length; i++) {
    if (!reachable[i]) continue;
    if (!/[a-z0-9]/.test(run[i]!)) reachable[i + 1] = true;
    for (const surface of asciiSurfaces) {
      if (run.startsWith(surface, i)) reachable[i + surface.length] = true;
    }
  }
  return reachable[run.length]!;
};

const alignedIntervalOf = (
  alignment: readonly AlignmentPair[],
  rawStart: number,
  rawEnd: number,
  finalLength: number,
  occurrenceStart: number,
  occurrenceEnd: number,
): readonly [number, number] | undefined => {
  const interval = finalIntervalOf(alignment, rawStart, rawEnd, finalLength, occurrenceStart, occurrenceEnd);
  return occurrenceStart >= interval[0] && occurrenceEnd <= interval[1] ? interval : undefined;
};

const asciiNeighborsExplainable = (
  normalizedFinal: string,
  interval: readonly [number, number],
  occurrenceStart: number,
  occurrenceEnd: number,
  asciiSurfaces: ReadonlySet<string>,
): boolean => {
  let beforeStart = occurrenceStart;
  while (beforeStart > interval[0] && printableAscii(normalizedFinal[beforeStart - 1]!)) beforeStart--;
  let afterEnd = occurrenceEnd;
  while (afterEnd < interval[1] && printableAscii(normalizedFinal[afterEnd]!)) afterEnd++;
  const before = normalizedFinal.slice(beforeStart, occurrenceStart);
  const after = normalizedFinal.slice(occurrenceEnd, afterEnd);
  return explainableAsciiRun(before, asciiSurfaces) && explainableAsciiRun(after, asciiSurfaces);
};

const alignedOccurrence = (
  normalizedFinal: string,
  normalizedSurface: string,
  asciiSurfaces: ReadonlySet<string>,
  alignment: readonly AlignmentPair[],
  rawStart: number,
  rawEnd: number,
): boolean => {
  const ascii = asciiWordSurface(normalizedSurface);
  let from = 0;
  for (;;) {
    const index = normalizedFinal.indexOf(normalizedSurface, from);
    if (index < 0) return false;
    const occurrenceEnd = index + normalizedSurface.length;
    const interval = alignedIntervalOf(alignment, rawStart, rawEnd, normalizedFinal.length, index, occurrenceEnd);
    if (interval !== undefined && (!ascii || asciiNeighborsExplainable(normalizedFinal, interval, index, occurrenceEnd, asciiSurfaces))) return true;
    from = index + 1;
  }
};

const correctionProduced = (
  surface: string,
  index: number,
  event: typeof RemarkEvent.Type,
  entries: ReadonlyArray<VocabState>,
  commonWords: ReadonlySet<string>,
  probes: CorrectionProbes,
): boolean => {
  const probe = correctionProbeOf(index, event, entries, commonWords, probes);
  if (probe === undefined) return false;
  const normalized = normalizeSurface(surface);
  return probe.replacements.some((replacement) => {
    if (normalizeSurface(replacement.surface) !== normalized) return false;
    if (probe.reproduced) return true;
    if (probe.alignment === undefined) return false;
    const rawStart = probe.rawOffsets[replacement.location]!;
    const rawEnd = probe.rawOffsets[replacement.location + replacement.length]!;
    return alignedOccurrence(probe.normalizedFinal, normalized, probe.asciiSurfaces, probe.alignment, rawStart, rawEnd);
  });
};

const spokenInRemark = (
  surface: string,
  normalizedSurface: string,
  index: number,
  event: typeof RemarkEvent.Type,
  entries: ReadonlyArray<VocabState>,
  commonWords: ReadonlySet<string>,
  probes: CorrectionProbes,
): boolean => {
  if (!normalizeSurface(event.remark.text).includes(normalizedSurface)) return false;
  if (event.raw === undefined) return containsSpokenSurface(event.remark.text, normalizedSurface);
  return correctionProduced(surface, index, event, entries, commonWords, probes)
    || (containsSpokenSurface(event.remark.text, normalizedSurface) && containsSpokenSurface(event.raw, normalizedSurface));
};

const spokenSurfaces = (vocab: ReadonlyMap<string, VocabState>, remarks: ReadonlyArray<RemarkState>, commonWords: ReadonlySet<string>): ReadonlySet<string> => {
  const entries = [...vocab.values()];
  const pending = new Map([...vocab.keys()].map((surface) => [surface, normalizeSurface(surface)] as const));
  const probes: CorrectionProbes = new Map();
  const spoken = new Set<string>();
  for (const { index, event } of remarks) {
    if (pending.size === 0) break;
    for (const [surface, normalized] of pending) {
      if (!spokenInRemark(surface, normalized, index, event, entries, commonWords, probes)) continue;
      spoken.add(surface);
      pending.delete(surface);
    }
  }
  return spoken;
};

export const sessionVocabularyUsage = Effect.fnUntraced(function* <E>(events: Stream.Stream<unknown, E>, commonWords: ReadonlySet<string> = new Set(), candidateReadings: ReadonlyMap<string, ReadonlyArray<string>> = new Map()): Effect.fn.Return<PoolSessionUsage | undefined, InvalidLogEvent | E> {
  const { session, vocab, remarks } = yield* collectVocabularyEvents(events);
  if (session === undefined) return undefined;
  const spoken = spokenSurfaces(vocab, remarks, commonWords);
  const evidence = analyzeVocabularyEvidence(vocab, remarks, commonWords, candidateReadings);
  const words = [...vocab.values()].map((w) => ({
    surface: w.surface,
    romaji: w.romaji,
    spoken: spoken.has(w.surface),
    user: w.user,
    ...(evidence.has(w.surface) ? { evidence: evidence.get(w.surface)! } : {}),
  }));
  return { session, words };
});
