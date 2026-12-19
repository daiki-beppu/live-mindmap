import { Console, Effect, FileSystem, Schema, Stream } from "effect";
import { join } from "node:path";
import { beginPoolSession, emptyPool, finishPoolSession, noteModelReadings, provisionalScreenPoolWords, readingCandidatesOf, sessionVocabularyUsage, VocabularyPool, type PoolSessionUsage } from "./core/index.ts";
import { LOG_FILE } from "./sessionFiles.ts";
import { errorMessage } from "./truthFile.ts";

export const POOL_FILE = "vocabulary.json";
export const vocabularyPoolPath = (sessionsDir: string): string => join(sessionsDir, POOL_FILE);

const decodePool = Schema.decodeUnknownEffect(Schema.fromJsonString(VocabularyPool));

export const poolUnavailableMessage = (reason: unknown): string => `語彙の溜まりを使えません（${POOL_FILE}）: ${errorMessage(reason)}`;
const warn = (reason: unknown) => Console.error(poolUnavailableMessage(reason));

export const readPool = Effect.fnUntraced(function* (path: string) {
  const fs = yield* FileSystem.FileSystem;
  if (!(yield* fs.exists(path))) return emptyPool;
  return yield* decodePool(yield* fs.readFileString(path));
});

export const writePool = Effect.fnUntraced(function* (path: string, pool: VocabularyPool) {
  const fs = yield* FileSystem.FileSystem;
  const temporary = `${path}.tmp`;
  yield* fs.writeFileString(temporary, JSON.stringify(pool));
  yield* fs.rename(temporary, path);
});

export const startPoolSession = Effect.fnUntraced(function* (sessionsDir: string) {
  const path = vocabularyPoolPath(sessionsDir);
  const begun = beginPoolSession(yield* readPool(path));
  yield* writePool(path, begun.pool);
  return { session: begun.session, words: begun.words };
}, Effect.catch((error) => Effect.as(warn(error), undefined)));

const uncheckedReadingSurfaces = (usage: PoolSessionUsage, finished: VocabularyPool): ReadonlyArray<string> => {
  const finishedBySurface = new Map(finished.words.map((word) => [word.surface, word] as const));
  return [...new Set(usage.words
    .filter((word) => (word.spoken || word.evidence?.screen === true) && word.user !== true)
    .filter((word) => finishedBySurface.get(word.surface)?.source !== "user")
    .filter((word) => finishedBySurface.get(word.surface)?.evidence?.readingModelCheckedSession === undefined)
    .map((word) => word.surface))];
};

const mergedCandidateReadings = (before: VocabularyPool, readings: ReadonlyMap<string, string>): ReadonlyMap<string, ReadonlyArray<string>> => {
  const candidates = new Map([...readingCandidatesOf(before)].map(([surface, romajis]) => [surface, [...romajis]] as const));
  for (const [surface, romaji] of readings) {
    if (!candidates.get(surface)?.includes(romaji)) candidates.set(surface, [...candidates.get(surface) ?? [], romaji]);
  }
  return candidates;
};

const appendProvisionalScreenWords = (finished: VocabularyPool, usage: PoolSessionUsage, readings: ReadonlyMap<string, string>): VocabularyPool => {
  const existing = new Set(finished.words.map((word) => word.surface));
  const provisional = provisionalScreenPoolWords(usage, usage.session, readings).filter((word) => !existing.has(word.surface));
  return provisional.length === 0 ? finished : { ...finished, words: [...finished.words, ...provisional] };
};

const updatePool = Effect.fnUntraced(function* <E>(sessionsDir: string, events: Stream.Stream<unknown, E>, commonWords: ReadonlySet<string> = new Set(), readingCandidates?: ReadingCandidateSource) {
  const path = vocabularyPoolPath(sessionsDir);
  const before = yield* readPool(path);
  const eventsArray = [...(yield* Stream.runCollect(events))];
  const usageFrom = (candidates: ReadonlyMap<string, ReadonlyArray<string>>) => sessionVocabularyUsage(Stream.fromIterable(eventsArray), commonWords, candidates);
  const firstPass = yield* usageFrom(readingCandidatesOf(before));
  if (firstPass === undefined) return;
  let usage = firstPass;
  let finished = finishPoolSession(before, usage);
  if (readingCandidates !== undefined) {
    const improveReadings = Effect.fnUntraced(function* () {
      const unchecked = uncheckedReadingSurfaces(usage, finished);
      if (unchecked.length === 0) return { usage, finished };
      const readings = yield* readingCandidates(unchecked);
      if (readings === undefined) return { usage, finished };
      const secondPass = yield* usageFrom(mergedCandidateReadings(before, readings));
      const nextUsage = secondPass ?? usage;
      // 既存語は今回の候補も含めて判定し、新規語には登録後に候補を付ける。
      const withCandidates = noteModelReadings(before, nextUsage.session, unchecked, readings);
      const existing = new Set(before.words.map((word) => word.surface));
      const noted = noteModelReadings(finishPoolSession(withCandidates, nextUsage), nextUsage.session, unchecked.filter((surface) => !existing.has(surface)), readings);
      return { usage: nextUsage, finished: appendProvisionalScreenWords(noted, nextUsage, readings) };
    });
    const improved = yield* improveReadings();
    usage = improved.usage;
    finished = improved.finished;
  }
  yield* writePool(path, finished);
}, Effect.catch((error) => warn(error)));

export type ReadingCandidateSource = (surfaces: ReadonlyArray<string>) => Effect.Effect<ReadonlyMap<string, string> | undefined, never, never>;

export const updatePoolFromLog = (sessionsDir: string, events: ReadonlyArray<unknown>, commonWords?: ReadonlySet<string>, readingCandidates?: ReadingCandidateSource): Effect.Effect<void, never, FileSystem.FileSystem> =>
  updatePool(sessionsDir, Stream.fromIterable(events), commonWords, readingCandidates);

const decodeLine = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Unknown));

export const updatePoolFromSession = Effect.fnUntraced(function* (dir: string, sessionsDir: string, commonWords?: ReadonlySet<string>, readingCandidates?: ReadingCandidateSource) {
  const logPath = join(dir, LOG_FILE);
  const fs = yield* FileSystem.FileSystem;
  if (!(yield* fs.exists(logPath))) return;
  const events = fs.stream(logPath).pipe(
    Stream.decodeText,
    Stream.splitLines,
    Stream.filter((line) => line.trim() !== ""),
    Stream.mapEffect((line) => decodeLine(line)),
  );
  yield* updatePool(sessionsDir, events, commonWords, readingCandidates);
}, Effect.catch((error) => warn(error)));
