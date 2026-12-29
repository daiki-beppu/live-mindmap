import { Effect } from "effect";
import type { Correction, CorrectionJudgeAsk, CorrectionJudgeResult, CorrectionReplacement, DiffUsage, Replacement } from "./core/index.ts";
import type { JudgeAsk, JudgeQuestion } from "./systemOne.ts";

export const CORRECTION_NO_CONFIDENCE = 0.8;

const sourceLabel = (source: CorrectionReplacement["source"]): string => {
  switch (source) {
    case "user": return "利用者が登録した語彙";
    case "screen": return "共有画面から抽出した語彙";
    case "carried": return "過去のセッションから引き継いだ語彙";
    case undefined: return "出どころの分からない語彙";
  }
};

const questionFor = (replacement: CorrectionReplacement): JudgeQuestion => ({
  type: "noul",
  instructions: [
    `発言で、先頭から数えて ${replacement.location + 1} 文字目で始まる ${replacement.length} 文字の「${replacement.span}」を語彙の「${replacement.surface}」に置き換えるべきか。`,
    `語彙の出どころは${sourceLabel(replacement.source)}。`,
    "文脈の中でその語彙の固有名詞・製品名・登録語を指しているなら yes、口語の語尾・一般の語・別の意味なら no。",
  ].join(""),
});

export const correctionJudgeState = (text: string): string => `# 発言\n${text}`;

export const correctionJudgeQuestions = (replacements: readonly CorrectionReplacement[]): Readonly<Record<string, JudgeQuestion>> =>
  Object.fromEntries(replacements.map((replacement, index) => [`replacement-${index}`, questionFor(replacement)]));

export const applyReplacements = (text: string, replacements: readonly Replacement[]): string => {
  let corrected = text;
  for (const replacement of [...replacements].reverse()) {
    corrected = corrected.slice(0, replacement.location) + replacement.surface + corrected.slice(replacement.location + replacement.length);
  }
  return corrected;
};

export const applyCorrectionJudgment = (text: string, correction: Correction, judgment: CorrectionJudgeResult): Correction => {
  if (!judgment.ok) return correction;
  const replacements = correction.replacements.filter((_, index) => judgment.judgments[index]?.keep !== false);
  return replacements.length === correction.replacements.length
    ? correction
    : { text: applyReplacements(text, replacements), replacements };
};

const tokenUsage = (usage: Readonly<Record<string, number>> | undefined, model: string): DiffUsage | undefined => {
  if (usage === undefined) return undefined;
  const input = usage.input_tokens ?? usage.prompt_tokens ?? usage.input;
  const output = usage.output_tokens ?? usage.completion_tokens ?? usage.output;
  if (typeof input !== "number" || typeof output !== "number") return undefined;
  return {
    input: Math.max(0, Math.trunc(input)),
    cacheWrite: Math.max(0, Math.trunc(usage.cache_creation_input_tokens ?? 0)),
    cacheRead: Math.max(0, Math.trunc(usage.cache_read_input_tokens ?? usage.cached_tokens ?? 0)),
    output: Math.max(0, Math.trunc(output)),
    model,
  };
};


export const systemOneCorrectionJudge = (ask: JudgeAsk, model = "judge"): CorrectionJudgeAsk =>
  (input) => Effect.gen(function* () {
    if (input.replacements.length === 0) return { ok: true as const, judgments: [] };
    const questions = correctionJudgeQuestions(input.replacements);
    const outcome = yield* ask(correctionJudgeState(input.text), questions);
    if (!outcome.ok) return { ok: false as const, reason: outcome.reason, model };
    const usage = tokenUsage(outcome.usage, model);
    return {
      ok: true as const,
      model,
      ...(usage === undefined ? {} : { usage }),
      judgments: input.replacements.map((_, index) => {
        const answer = outcome.answers[`replacement-${index}`]!;
        return {
          keep: answer.chosen !== "no" || answer.confidence < CORRECTION_NO_CONFIDENCE,
          confidence: answer.confidence,
        };
      }),
    };
  });
