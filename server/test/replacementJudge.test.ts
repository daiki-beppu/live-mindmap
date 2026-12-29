import { describe, expect, it } from "@effect/vitest";
import { Effect } from "effect";
import type { CorrectionJudgeAsk, CorrectionReplacement } from "../src/core/index.ts";
import { correctionJudgeQuestions, correctionJudgeState, CORRECTION_NO_CONFIDENCE, systemOneCorrectionJudge } from "../src/replacementJudge.ts";
import type { JudgeAnswer, JudgeAsk, JudgeOutcome } from "../src/systemOne.ts";
import { judgeVocabularyCorrectionCases, vocabularyCorrectionCases } from "../bench/vocabCorrectionJudge.ts";

const replacement = (overrides: Partial<CorrectionReplacement> = {}): CorrectionReplacement => ({
  location: 3,
  length: 3,
  span: "じゃん",
  surface: "JAN",
  score: 1,
  source: "screen",
  ...overrides,
});

const answer = (yes: number): JudgeAnswer => ({
  distribution: { yes, no: 1 - yes },
  chosen: yes >= 0.5 ? "yes" : "no",
  confidence: Math.max(yes, 1 - yes),
});

const fakeAsk = (probabilities: readonly number[] | "failure") => {
  const calls: { state: string; questions: Readonly<Record<string, unknown>> }[] = [];
  const ask: JudgeAsk = (state, questions) => Effect.sync(() => {
    calls.push({ state, questions });
    if (probabilities === "failure") return { ok: false as const, reason: "時間切れ" };
    const answers = Object.fromEntries(Object.keys(questions).map((name, index) => [name, answer(probabilities[index] ?? 1)]));
    return { ok: true as const, answers } satisfies JudgeOutcome;
  });
  return { ask, calls };
};

describe("systemOneCorrectionJudge", () => {
  it.effect("候補がなければ判定を呼ばず空の結果を返す", () => Effect.gen(function* () {
    const fake = fakeAsk([]);
    const result = yield* systemOneCorrectionJudge(fake.ask)({ text: "発言", replacements: [] });
    expect(result).toEqual({ ok: true, judgments: [] });
    expect(fake.calls).toEqual([]);
  }));

  it.effect("発言は state に入れ、候補ごとの位置・表層・語彙・出どころを 1 回の質問束にする", () => Effect.gen(function* () {
    const fake = fakeAsk([1, 1]);
    const first = replacement();
    const second = replacement({ location: 10, length: 3, span: "ノーション", surface: "Notion", source: "user" });
    const result = yield* systemOneCorrectionJudge(fake.ask)({ text: "だったじゃん。ノーションで管理", replacements: [first, second] });
    expect(result).toEqual({ ok: true, model: "judge", judgments: [{ keep: true, confidence: 1 }, { keep: true, confidence: 1 }] });
    expect(fake.calls).toHaveLength(1);
    expect(fake.calls[0]!.state).toBe(correctionJudgeState("だったじゃん。ノーションで管理"));
    expect(Object.keys(fake.calls[0]!.questions)).toEqual(["replacement-0", "replacement-1"]);
    expect(correctionJudgeQuestions([first, second])).toEqual(fake.calls[0]!.questions);
    expect(JSON.stringify(fake.calls[0]!.questions)).toContain("「じゃん」");
    expect(JSON.stringify(fake.calls[0]!.questions)).toContain("「JAN」");
    expect(JSON.stringify(fake.calls[0]!.questions)).toContain("共有画面から抽出した語彙");
    expect(JSON.stringify(fake.calls[0]!.questions)).toContain("利用者が登録した語彙");
  }));

  it.effect.each([
    { name: "yes なら残す", yes: 0.9, keep: true },
    { name: `no でも確からしさが ${CORRECTION_NO_CONFIDENCE} 未満なら残す`, yes: 0.3, keep: true },
    { name: `no の確からしさが ${CORRECTION_NO_CONFIDENCE} なら外す`, yes: 0.2, keep: false },
    { name: "確信した no なら外す", yes: 0.05, keep: false },
  ])("$name", ({ yes, keep }) => Effect.gen(function* () {
    const fake = fakeAsk([yes]);
    const result = yield* systemOneCorrectionJudge(fake.ask)({ text: "だったじゃん", replacements: [replacement()] });
    expect(result).toEqual({ ok: true, model: "judge", judgments: [{ keep, confidence: Math.max(yes, 1 - yes) }] });
  }));

  it.effect("判定モデル名と読めた token usage を結果に載せる", () => Effect.gen(function* () {
    const ask: JudgeAsk = () => Effect.succeed({
      ok: true,
      answers: { "replacement-0": answer(0.9) },
      usage: { input_tokens: 10.9, cached_tokens: 3.8, output_tokens: 2.2 },
    });
    const result = yield* systemOneCorrectionJudge(ask, "jev")({ text: "だったじゃん", replacements: [replacement()] });
    expect(result).toEqual({
      ok: true,
      model: "jev",
      usage: { input: 10, cacheWrite: 0, cacheRead: 3, output: 2, model: "jev" },
      judgments: [{ keep: true, confidence: 0.9 }],
    });
  }));

  it.effect("判定できなければ失敗の理由を返す", () => Effect.gen(function* () {
    const result = yield* systemOneCorrectionJudge(fakeAsk("failure").ask)({ text: "だったじゃん", replacements: [replacement()] });
    expect(result).toEqual({ ok: false, reason: "時間切れ", model: "judge" });
  }));
});


describe("vocabCorrectionJudge bench", () => {
  it.effect("じゃん→JAN の再現で、誤変換だけ外し正しい変換を残せるかを before/after で出す", () => Effect.gen(function* () {
    const judgeCorrection: CorrectionJudgeAsk = (input) => Effect.sync(() => ({
      ok: true,
      judgments: input.replacements.map((replacement) => ({
        keep: !(replacement.span === "じゃん" && input.text.endsWith("じゃん")),
        confidence: 0.95,
      })),
    }));
    expect(yield* judgeVocabularyCorrectionCases(vocabularyCorrectionCases, judgeCorrection)).toEqual([
      { name: "語尾の「じゃん」は JAN にしない", before: 1, after: 0, expectedAfter: 0, matched: true },
      { name: "JAN コードの「じゃん」は JAN にする", before: 1, after: 1, expectedAfter: 1, matched: true },
    ]);
  }));
});
