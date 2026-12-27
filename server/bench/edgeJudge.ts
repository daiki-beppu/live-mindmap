import { NodeRuntime } from "@effect/platform-node";
import { Effect } from "effect";
import { Argument, Command } from "effect/cli";
import { exitNaturally } from "../src/exitNaturally.ts";
import { type Judge } from "./claudeJudge.ts";
import { BenchJudgeFailed, selectBenchJudge } from "./devinJudge.ts";
import { benchProgram } from "./entry.ts";
import { judgeBackendFlag, judgeModelFlag, resolveJudgeModel } from "./judgeFlags.ts";
import { judgeSessions } from "./judgeSessions.ts";
import { formatRow, judgeEdges } from "./edgeJudgement.ts";

const OUTPUT = "edgeJudge.json";

const run = Effect.fnUntraced(function* <E extends { readonly message: string }, R>(
  paths: ReadonlyArray<string>,
  judge: Judge<E, R>,
) {
  yield* judgeSessions(paths, {
    header: "| セッション | 判定した辺 | 具体化 / 答え / 派生 / なし | なし |\n| --- | --- | --- | --- |",
    output: OUTPUT,
    judge: (events) => judgeEdges(events, judge),
    saved: (result) => result.edges,
    row: formatRow,
  });
});

export function createEdgeJudgeCommand<E extends { readonly message: string } = BenchJudgeFailed>(judge?: Judge<E, never>) {
  return Command.make("edgeJudge", {
    paths: Argument.String("session").pipe(
      Argument.withDescription("合成会議のセッションのフォルダ（log.jsonl があるフォルダ）"),
      Argument.atLeast(1),
    ),
    judgeBackend: judgeBackendFlag,
    judgeModel: judgeModelFlag,
  }, Effect.fn("edgeJudge")(function* ({ paths, judgeBackend, judgeModel: modelFlag }) {
    const judgeModel = yield* resolveJudgeModel(judgeBackend, modelFlag);
    const selected = yield* selectBenchJudge(judge, judgeBackend, judgeModel);
    return yield* run(paths, selected);
  })).pipe(Command.withDescription("合成会議の最終マップの辺の意味を判定し、本文を残さず件数と「なし」の割合を出す（実会議には使わない）"));
}

if (import.meta.main) {
  benchProgram(createEdgeJudgeCommand()).pipe(
    NodeRuntime.runMain({ disableErrorReporting: true, teardown: exitNaturally }),
  );
}
