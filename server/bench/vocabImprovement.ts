import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NodeRuntime } from "@effect/platform-node";
import { Effect, FileSystem } from "effect";
import { Command } from "effect/cli";
import { beginPoolSession, correctRemark, emptyPool, type VocabularyPool } from "../src/core/index.ts";
import { exitNaturally } from "../src/exitNaturally.ts";
import { updatePoolFromLog, vocabularyPoolPath } from "../src/vocabularyPool.ts";
import { benchProgram, write } from "./entry.ts";
import { score } from "./sttAccuracy.ts";

type Token = readonly [surface: string, romaji: string];
type Utterance = { readonly text: string; readonly words: ReadonlyArray<{ surface: string; romaji: string; location: number; length: number }> };

const utterance = (...tokens: Token[]): Utterance => {
  let location = 0;
  const words = tokens.map(([surface, romaji]) => {
    const word = { surface, romaji, location, length: surface.length };
    location += surface.length;
    return word;
  });
  return { text: tokens.map(([surface]) => surface).join(""), words };
};

const misheardMiwa = utterance(["ミワ", "miwa"], ["さん", "san"]);
const heardSanrin = utterance(["サンリン", "sanrin"], ["さん", "san"]);

// 正解は別の人名。学習には混ぜず、各回の語彙で誤置換だけを測る。
const otherName = utterance(["美和", "miwa"], ["さん", "san"]);
const wrongReplacements = (romaji: string, source: "screen" | "carried", autoRead = false) =>
  correctRemark([{ surface: "三輪", romaji, source, autoRead }], otherName.text, otherName.words, new Set()).replacements.length;

const percent = (result: ReturnType<typeof score>): string => {
  const total = result.terms.reduce((n, term) => n + term.total, 0);
  const correct = result.terms.reduce((n, term) => n + term.correct, 0);
  return `${total === 0 ? "-" : ((correct / total) * 100).toFixed(1)}%（${correct}/${total}）`;
};

const readPoolFile = (path: string): VocabularyPool => JSON.parse(readFileSync(path, "utf8")) as VocabularyPool;

type ScenarioRow = {
  readonly scenario: string;
  readonly before: string;
  readonly after: string;
  readonly wrong: string;
  readonly pool: string;
  readonly auto: number;
  readonly stopped: number;
  readonly overwritten: number;
};

const runScenario = (scenario: string, said: Utterance, expectedReading: string): Effect.Effect<ScenarioRow, never, FileSystem.FileSystem> =>
  Effect.gen(function* () {
    const sessionsDir = mkdtempSync(join(tmpdir(), "vocab-improvement-"));
    const path = vocabularyPoolPath(sessionsDir);
    writeFileSync(path, JSON.stringify(emptyPool));
    const sessions = [1, 2, 3, 4];
    const truth = sessions.map((n) => ({ speaker: "相手", start: (n - 1) * 10, end: (n - 1) * 10 + 1, text: "三輪さん" }));
    const beforeLines: Array<{ start: number; end: number; text: string }> = [];
    const afterLines: Array<{ start: number; end: number; text: string }> = [];
    let wrongBefore = 0;
    let wrongAfter = 0;
    let beforePool = 0;
    for (const n of sessions) {
      const begun = beginPoolSession(readPoolFile(path));
      writeFileSync(path, JSON.stringify(begun.pool));
      const carried = begun.words.find((word) => word.surface === "三輪");
      const romaji = carried?.romaji ?? "sanrin";
      const source = carried === undefined ? "screen" : "carried";
      wrongBefore += wrongReplacements("sanrin", "screen");
      wrongAfter += wrongReplacements(romaji, source, carried?.autoRead);
      const correctedBefore = correctRemark([{ surface: "三輪", romaji: "sanrin", source: "screen" }], said.text, said.words, new Set()).text;
      const correctedAfter = correctRemark([{ surface: "三輪", romaji, source, autoRead: carried?.autoRead === true }], said.text, said.words, new Set()).text;
      // 比較前は証拠を残さず、直った発言に出た語だけを溜める旧来の規則で数える。
      if (correctedBefore.includes("三輪")) beforePool = 1;
      const start = (n - 1) * 10;
      beforeLines.push({ start, end: start + 1, text: correctedBefore });
      afterLines.push({ start, end: start + 1, text: correctedAfter });
      const events = [
        { type: "start", title: "synthetic" },
        { type: "vocab-pool", session: begun.session },
        { type: "vocab", words: [{ surface: "三輪", romaji, source }] },
        { type: "remark", remark: { id: `r${n}`, track: "相手", start, end: start + 1, text: correctedAfter }, raw: said.text, words: said.words },
      ];
      yield* updatePoolFromLog(sessionsDir, events, new Set(), (surfaces) => Effect.succeed(new Map(surfaces.map((surface) => [surface, "miwa"]))));
    }
    const pool = readPoolFile(path);
    const entry = pool.words.find((word) => word.surface === "三輪");
    return {
      scenario,
      before: percent(score(truth, beforeLines, ["三輪"])),
      after: percent(score(truth, afterLines, ["三輪"])),
      wrong: `${wrongBefore}→${wrongAfter}`,
      pool: `${beforePool}→${pool.words.length}`,
      auto: entry?.autoRead === true ? 1 : 0,
      stopped: 0,
      overwritten: entry?.autoRead === true && entry.romaji !== expectedReading ? 1 : 0,
    };
  });

export const command = Command.make("vocabImprovement", {}, Effect.fn("vocabImprovement")(function* () {
  const rows = yield* Effect.all([
    runScenario("三輪: ミワに崩れる再現", misheardMiwa, "miwa"),
    runScenario("三輪: sanrin と読む対照", heardSanrin, "sanrin"),
  ]);
  yield* write("| 素材 | 正解率 before | 正解率 after | 誤った置き換え before→after | pool 語数 before→after | 自動修正 | 停止 | 読みの誤上書き |");
  yield* write("| --- | --- | --- | --- | --- | --- | --- | --- |");
  for (const row of rows) {
    yield* write(`| ${row.scenario} | ${row.before} | ${row.after} | ${row.wrong} | ${row.pool} | ${row.auto} | ${row.stopped} | ${row.overwritten} |`);
  }
})).pipe(Command.withDescription("語彙の自動改善を、発言本文を残さない制御素材で before/after 計測する"));

if (import.meta.main) {
  benchProgram(command).pipe(
    NodeRuntime.runMain({ disableErrorReporting: true, teardown: exitNaturally }),
  );
}
