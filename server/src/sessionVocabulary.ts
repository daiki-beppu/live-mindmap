import { Context, Effect, Fiber, FiberSet, Ref, type Scope } from "effect";
import {
  correctRemark, katakanaTable, parseVocabEntry, requestScreenWords, wordsForKatakana,
  type SessionWriteFailed, type DiffUpdater, type LogEvent, type PoolWord, type Replacement,
  type ScreenVocabularyState, type SettledRemark, type VocabularyWord, type KatakanaAnswers, type CorrectionJudgeAsk, type CorrectionReplacement,
} from "./core/index.ts";
import { applyCorrectionJudgment } from "./replacementJudge.ts";
import type { Readings } from "./readings.ts";

export type ReadingResult = ReadonlyMap<string, string> & { readonly modelCall?: ModelCallLogLine };
export type ReadingSource = (
  surfaces: ReadonlyArray<string>,
  explicit?: ReadonlyMap<string, string>,
) => Effect.Effect<ReadingResult>;
export type VocabLogLine = Extract<LogEvent, { type: "vocab" }>;
export type ModelCallLogLine = Extract<LogEvent, { type: "model-call" }>;

export type CorrectedRemark = {
  rest: Omit<SettledRemark, "words" | "wordTimes">;
  original: { raw: string; words: NonNullable<SettledRemark["words"]> } | undefined;
  wordTimes: SettledRemark["wordTimes"];
  replacements: readonly Replacement[];
};

export const RemarkCorrection = Context.Reference("live-mindmap/RemarkCorrection", {
  defaultValue: (): typeof correctRemark => correctRemark,
});

export const modelReadings = (katakana: DiffUpdater["Service"]["katakana"], readings: Readings["Service"]): ReadingSource =>
  Effect.fnUntraced(function* (surfaces, explicit) {
    const autoSurfaces = explicit === undefined ? surfaces : surfaces.filter((surface) => !explicit.has(surface));
    const asked = wordsForKatakana(autoSurfaces);
    const askedSet = new Set(asked);
    const called = asked.length > 0 && katakana !== undefined;
    const answered: KatakanaAnswers | undefined = called
      ? yield* katakana(asked).pipe(Effect.catch(() => Effect.succeed(undefined)))
      : undefined;
    const table = katakanaTable(asked, answered ?? []);
    const direct = surfaces.flatMap((surface) => {
      const given = explicit?.get(surface);
      if (given !== undefined) return [given];
      return askedSet.has(surface) ? [] : [surface];
    });
    const toRead = [...new Set([...direct, ...table.values()])];
    const read = toRead.length === 0
      ? []
      : yield* readings.readings(toRead).pipe(Effect.catchTag("ReadingsFailed", () => Effect.succeed([])));
    const romajiOf = new Map(read.map((r) => [r.surface, r.romaji] as const));
    const found = new Map(surfaces.flatMap((surface) => {
      const key = explicit?.get(surface) ?? (askedSet.has(surface) ? table.get(surface) : surface);
      const romaji = key === undefined ? undefined : romajiOf.get(key);
      return romaji ? [[surface, romaji] as const] : [];
    }));
    if (!called) return found;
    const modelCall: ModelCallLogLine = {
      type: "model-call", call: "katakana",
      ...(answered === undefined ? { error: true as const } : {}),
      ...(answered?.usage === undefined ? {} : { usage: answered.usage }),
    };
    return Object.assign(found, { modelCall });
  });

export const readingCandidateSource = (
  katakana: DiffUpdater["Service"]["katakana"] | undefined,
  readings: Readings["Service"],
  logUsage?: (line: ModelCallLogLine) => Effect.Effect<void, SessionWriteFailed>,
) => {
  if (katakana === undefined) return undefined;
  return Effect.fnUntraced(function* (surfaces: ReadonlyArray<string>) {
    if (surfaces.length === 0) return new Map<string, string>();
    const answered = yield* katakana(surfaces).pipe(Effect.catch(() => Effect.succeed(undefined)));
    if (answered === undefined) return undefined;
    if (logUsage !== undefined) {
      yield* logUsage({
        type: "model-call", call: "katakana",
        ...(answered.usage === undefined ? {} : { usage: answered.usage }),
      }).pipe(Effect.ignore({ log: "Debug", message: "語彙の読み候補を作ったモデル呼び出しの使用量を記録できない" }));
    }
    const table = katakanaTable(surfaces, answered);
    const katakanaReadings = [...new Set(table.values())];
    const read = katakanaReadings.length === 0
      ? []
      : yield* readings.readings(katakanaReadings).pipe(Effect.catchTag("ReadingsFailed", () => Effect.succeed([])));
    const romajiOf = new Map(read.map((r) => [r.surface, r.romaji] as const));
    return new Map(surfaces.flatMap((surface) => {
      const key = table.get(surface);
      const romaji = key === undefined ? undefined : romajiOf.get(key);
      return romaji === undefined ? [] : [[surface, romaji] as const];
    }));
  });
}

export type SessionVocabulary = {
  correct: (settled: SettledRemark) => Effect.Effect<CorrectedRemark>;
  // 外側で追加を開始し、内側で完了を待つ。ライブ中は処理を進め、再生時は補正前に追加を待つため。
  addUser: (words: ReadonlyArray<string>) => Effect.Effect<Effect.Effect<void, SessionWriteFailed>>;
  addScreen: (lines: ReadonlyArray<string> | undefined, from?: number) => Effect.Effect<Effect.Effect<void, SessionWriteFailed>>;
  settled: Effect.Effect<void>;
};

const correctionCandidates = (
  vocabulary: ReadonlyArray<VocabularyWord & { readonly from?: number }>,
  replacements: readonly Replacement[],
): CorrectionReplacement[] => {
  const sourceRank = { user: 0, screen: 1, carried: 2 } as const;
  const sourceOf = new Map<string, NonNullable<VocabularyWord["source"]>>();
  for (const word of vocabulary) {
    if (word.source === undefined) continue;
    const current = sourceOf.get(word.surface);
    if (current === undefined || sourceRank[word.source] < sourceRank[current]) sourceOf.set(word.surface, word.source);
  }
  return replacements.map((replacement) => ({
    ...replacement,
    ...(sourceOf.get(replacement.surface) === undefined ? {} : { source: sourceOf.get(replacement.surface) }),
  }));
};

export const makeSessionVocabulary = Effect.fnUntraced(function* (options: {
  read: ReadingSource;
  commonWords: ReadonlySet<string>;
  log: (line: VocabLogLine) => Effect.Effect<void, SessionWriteFailed>;
  logUsage?: (line: ModelCallLogLine) => Effect.Effect<void, SessionWriteFailed>;
  judgeCorrection?: CorrectionJudgeAsk;
  carried: ReadonlyArray<Pick<PoolWord, "surface" | "romaji" | "autoRead">>;
  excluded?: (surfaces: ReadonlyArray<string>) => Effect.Effect<void>;
}): Effect.fn.Return<SessionVocabulary, SessionWriteFailed, Scope.Scope> {
  const { read, commonWords, log, carried } = options;
  const vocabulary = yield* Ref.make<ReadonlyArray<VocabularyWord & { readonly from?: number }>>([]);
  const screenState = yield* Ref.make<ScreenVocabularyState>({
    seen: new Map(), requested: new Set(carried.map((w) => w.surface)),
  });
  const adds = yield* FiberSet.make<void, SessionWriteFailed>();
  if (carried.length > 0) {
    yield* Effect.uninterruptible(Effect.gen(function* () {
      yield* log({ type: "vocab", words: carried.map((w) => ({ surface: w.surface, romaji: w.romaji, source: "carried", ...(w.autoRead ? { autoRead: true } : {}) })) });
      yield* Ref.set(vocabulary, carried.flatMap((w) => w.romaji === null ? [] : [{ surface: w.surface, romaji: w.romaji, source: "carried" as const, ...(w.autoRead ? { autoRead: true } : {}) }]));
    }));
  }

  const add = (surfaces: ReadonlyArray<string>, source: "user" | "screen", from?: number, explicit?: ReadonlyMap<string, string>) =>
    Effect.uninterruptible(Effect.gen(function* () {
      const found = yield* Effect.interruptible(read(surfaces, explicit)).pipe(
        Effect.onInterrupt(() => log({ type: "vocab", words: surfaces.map((surface) => ({ surface, romaji: null, source })) })),
      );
      if (found.modelCall !== undefined && options.logUsage !== undefined) {
        yield* options.logUsage(found.modelCall);
      }
      const words = surfaces.map((surface) => ({ surface, romaji: found.get(surface) || null, source }));
      yield* log({ type: "vocab", words });
      const excluded = words.filter((word) => word.romaji === null).map((word) => word.surface);
      if (options.excluded !== undefined && excluded.length > 0) yield* options.excluded(excluded);
      const usable = words.flatMap((w) => w.romaji === null ? [] : [{ surface: w.surface, romaji: w.romaji, source, ...(from === undefined ? {} : { from }) }]);
      const overridden = explicit === undefined ? undefined : new Set(usable.filter((w) => explicit.has(w.surface)).map((w) => w.surface));
      yield* Ref.update(vocabulary, (current) => overridden && overridden.size > 0
        ? [...current.filter((w) => !overridden.has(w.surface)), ...usable]
        : [...current, ...usable]);
    }));

  const correct = Effect.fnUntraced(function* (settled: SettledRemark) {
    const { words, wordTimes, ...rest } = settled;
    if (words === undefined) return { rest, original: undefined, wordTimes, replacements: [] } satisfies CorrectedRemark;
    const effective = (yield* Ref.get(vocabulary)).filter((w) => w.from === undefined || w.from < rest.end);
    const correction = yield* RemarkCorrection;
    const corrected = correction(effective, rest.text, words, commonWords);
    if (corrected.replacements.length === 0 || options.judgeCorrection === undefined) {
      return { rest: { ...rest, text: corrected.text }, original: { raw: rest.text, words }, wordTimes, replacements: corrected.replacements } satisfies CorrectedRemark;
    }

    const candidates = correctionCandidates(effective, corrected.replacements);
    const judgment = yield* options.judgeCorrection({ text: rest.text, replacements: candidates });
    if (options.logUsage !== undefined) {
      yield* options.logUsage({
        type: "model-call", call: "vocabulary-judge",
        ...(judgment.model === undefined ? {} : { model: judgment.model }),
        ...(judgment.ok && judgment.usage !== undefined ? { usage: judgment.usage } : {}),
        ...(judgment.ok ? {} : { error: true as const }),
      }).pipe(Effect.ignore({ log: "Debug", message: "語彙変換の判定のモデル呼び出しを記録できない" }));
    }
    const judged = applyCorrectionJudgment(rest.text, corrected, judgment);
    return { rest: { ...rest, text: judged.text }, original: { raw: rest.text, words }, wordTimes, replacements: judged.replacements } satisfies CorrectedRemark;
  });

  return {
    correct,
    addUser: (words) => Effect.uninterruptible(Effect.gen(function* () {
      const { surfaces, explicit } = yield* Ref.modify(screenState, (state) => {
        const surfaces: string[] = [];
        const seen = new Set<string>();
        const explicit = new Map<string, string>();
        for (const raw of words) {
          const entry = parseVocabEntry(raw);
          if (entry === undefined || seen.has(entry.surface)) continue;
          if (entry.reading === undefined && state.requested.has(entry.surface)) continue;
          seen.add(entry.surface);
          surfaces.push(entry.surface);
          if (entry.reading !== undefined) explicit.set(entry.surface, entry.reading);
        }
        return [{ surfaces, explicit }, { ...state, requested: new Set([...state.requested, ...surfaces]) }] as const;
      });
      if (surfaces.length === 0) return Effect.void;
      return Fiber.join(yield* FiberSet.run(adds, add(surfaces, "user", undefined, explicit.size > 0 ? explicit : undefined), { startImmediately: true }));
    })),
    addScreen: (lines, from) => Effect.uninterruptible(Effect.gen(function* () {
      if (lines === undefined || lines.length === 0) return Effect.void;
      const fresh = yield* Ref.modify(screenState, (state) => requestScreenWords(state, lines));
      if (fresh.length === 0) return Effect.void;
      return Fiber.join(yield* FiberSet.run(adds, add(fresh, "screen", from), { startImmediately: true }));
    })),
    settled: FiberSet.awaitEmpty(adds),
  };
});
