import { Effect } from "effect";
import type { CorrectionJudgeAsk, SessionWriteFailed, LogEvent, Session, SessionPushInput } from "./core/index.ts";
import { makeSessionVocabulary, type ReadingSource } from "./sessionVocabulary.ts";

type VocabLine = Extract<LogEvent, { type: "vocab" }>;

export const logReadings = (vocab: ReadonlyArray<VocabLine>): ReadingSource => {
  const readingOf = new Map<string, string>();
  for (const line of vocab) {
    for (const word of line.words) {
      if (word.romaji !== null && (word.source === "user" || !readingOf.has(word.surface))) readingOf.set(word.surface, word.romaji);
    }
  }
  return (surfaces) => Effect.sync(() => new Map(surfaces.flatMap((surface) => {
    const romaji = readingOf.get(surface);
    return romaji === undefined ? [] : [[surface, romaji] as const];
  })));
};

export const withReplayCorrection = Effect.fnUntraced(function* (
  session: Session,
  options: {
    readonly vocab: ReadonlyArray<VocabLine>;
    readonly commonWords: ReadonlySet<string>;
    readonly appendLog: (event: LogEvent) => Effect.Effect<void, SessionWriteFailed>;
    readonly judgeCorrection?: CorrectionJudgeAsk;
  },
) {
  const { vocab, commonWords, appendLog } = options;
  const read = logReadings(vocab);
  const words = vocab.flatMap((line) => line.words);
  const carriedSurfaces = [...new Set(words.filter((word) => word.source === "carried").map((word) => word.surface))];
  const carriedReadings = yield* read(carriedSurfaces);
  const vocabulary = yield* makeSessionVocabulary({
    read, commonWords, log: appendLog, logUsage: appendLog,
    ...(options.judgeCorrection === undefined ? {} : { judgeCorrection: options.judgeCorrection }),
    carried: carriedSurfaces.map((surface) => ({ surface, romaji: carriedReadings.get(surface) ?? null })),
  });
  const userAdded = yield* vocabulary.addUser(words.filter((word) => word.source === "user").map((word) => word.surface));
  yield* vocabulary.settled;
  yield* userAdded;

  const correctPush = Effect.fnUntraced(function* (input: SessionPushInput) {
    if (input.original === undefined) return input;
    const { rest } = yield* vocabulary.correct({ ...input.remark, text: input.original.raw, words: input.original.words });
    return { ...input, remark: { ...input.remark, text: rest.text } };
  });

  return {
    ...session,
    replayBatch: { prepare: correctPush, push: session.pushMany },
    push: Effect.fnUntraced(function* (remark, original, wordTimes?) {
      const corrected = yield* correctPush({ remark, ...(original === undefined ? {} : { original }), ...(wordTimes === undefined ? {} : { wordTimes }) });
      yield* session.push(corrected.remark, corrected.original, corrected.wordTimes);
    }),
    pushMany: Effect.fnUntraced(function* (remarks) {
      yield* session.pushMany(yield* Effect.forEach(remarks, correctPush));
    }),
    pushScreen: Effect.fnUntraced(function* (change, lines) {
      yield* session.pushScreen(change, lines);
      const screenAdded = yield* vocabulary.addScreen(lines);
      yield* vocabulary.settled;
      yield* screenAdded;
    }),
  } satisfies Session;
});

