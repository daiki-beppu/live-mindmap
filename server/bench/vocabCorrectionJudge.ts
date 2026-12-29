import { NodeHttpClient, NodeRuntime } from "@effect/platform-node";
import { Effect, Option } from "effect";
import { Command, Flag } from "effect/cli";
import { correctRemark, type CorrectionJudgeAsk, type VocabularyWord } from "../src/core/index.ts";
import { exitNaturally } from "../src/exitNaturally.ts";
import { makeSystemOne } from "../src/systemOne.ts";
import { applyCorrectionJudgment, systemOneCorrectionJudge } from "../src/replacementJudge.ts";
import { benchProgram, MissingCredential, write } from "./entry.ts";
import { utterance, type Utterance } from "./utterance.ts";

export type VocabularyCorrectionCase = {
  readonly name: string;
  readonly vocabulary: readonly VocabularyWord[];
  readonly utterance: Utterance;
  readonly expectedAfter: number;
};

export type VocabularyCorrectionJudgeRow = {
  readonly name: string;
  readonly before: number;
  readonly after: number;
  readonly expectedAfter: number;
  readonly matched: boolean;
  readonly failure?: string;
};

export const vocabularyCorrectionCases: readonly VocabularyCorrectionCase[] = [
  {
    name: "語尾の「じゃん」は JAN にしない",
    vocabulary: [{ surface: "JAN", romaji: "jan", source: "screen" }],
    utterance: utterance(["結果", "kekka"], ["は", "ha"], ["だった", "datta"], ["じゃん", "jan"]),
    expectedAfter: 0,
  },
  {
    name: "JAN コードの「じゃん」は JAN にする",
    vocabulary: [{ surface: "JAN", romaji: "jan", source: "screen" }],
    utterance: utterance(["じゃん", "jan"], ["コード", "koudo"], ["を", "wo"], ["確認", "kakunin"], ["します", "shimasu"]),
    expectedAfter: 1,
  },
];

export const judgeVocabularyCorrectionCases = (
  cases: readonly VocabularyCorrectionCase[],
  judgeCorrection: CorrectionJudgeAsk,
) => Effect.forEach(cases, (item) => Effect.gen(function* () {
  const before = correctRemark(item.vocabulary, item.utterance.text, item.utterance.words, new Set());
  const sourceOf = new Map(item.vocabulary.map((word) => [word.surface, word.source] as const));
  const judgment = yield* judgeCorrection({
    text: item.utterance.text,
    replacements: before.replacements.map((replacement) => ({
      ...replacement,
      ...(sourceOf.get(replacement.surface) === undefined ? {} : { source: sourceOf.get(replacement.surface) }),
    })),
  });
  const after = applyCorrectionJudgment(item.utterance.text, before, judgment);
  return {
    name: item.name,
    before: before.replacements.length,
    after: after.replacements.length,
    expectedAfter: item.expectedAfter,
    matched: after.replacements.length === item.expectedAfter,
    ...(judgment.ok ? {} : { failure: judgment.reason }),
  } satisfies VocabularyCorrectionJudgeRow;
}));

export const command = Command.make("vocabCorrectionJudge", {
  apiKeyEnv: Flag.String("api-key-env").pipe(
    Flag.withDescription("System One API の鍵を読む環境変数"),
    Flag.withDefault("TYPESAFE_AI_API_KEY"),
  ),
  model: Flag.String("model").pipe(Flag.withDescription("System One のモデル名"), Flag.optional),
  url: Flag.String("url").pipe(Flag.withDescription("System One API の宛先"), Flag.optional),
}, Effect.fn("vocabCorrectionJudge")(function* ({ apiKeyEnv, model, url }) {
  const apiKey = process.env[apiKeyEnv];
  if (apiKey === undefined || apiKey.trim() === "") {
    return yield* new MissingCredential({ env: apiKeyEnv, reason: "System One API の鍵をこの環境変数に設定してください" });
  }
  const ask = yield* makeSystemOne({
    name: "jev",
    route: "system-one",
    apiKeyEnv,
    timeoutMs: 1000,
    ...(Option.isSome(model) ? { model: model.value } : {}),
    ...(Option.isSome(url) ? { url: url.value } : {}),
  }, { apiKey });
  const rows = yield* judgeVocabularyCorrectionCases(vocabularyCorrectionCases, systemOneCorrectionJudge(ask));
  yield* write("| 素材 | 置き換え before | 置き換え after | 期待どおり | 判定 |");
  yield* write("| --- | --- | --- | --- | --- |");
  for (const row of rows) {
    yield* write(`| ${row.name} | ${row.before} | ${row.after} | ${row.matched ? "yes" : "no"} | ${row.failure ?? "ok"} |`);
  }
})).pipe(Command.withDescription("語彙変換の文脈判定を、じゃん→JAN の制御素材で before/after 計測する"));

if (import.meta.main) {
  benchProgram(command).pipe(
    Effect.provide(NodeHttpClient.layerUndici),
    NodeRuntime.runMain({ disableErrorReporting: true, teardown: exitNaturally }),
  );
}
