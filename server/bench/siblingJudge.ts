import { NodeRuntime } from "@effect/platform-node";
import { Effect, Option } from "effect";
import { Argument, Command, Flag } from "effect/cli";
import { exitNaturally } from "../src/exitNaturally.ts";
import { type Judge } from "./claudeJudge.ts";
import { BenchJudgeFailed, selectBenchJudge } from "./devinJudge.ts";
import { benchProgram } from "./entry.ts";
import { judgeBackendFlag, judgeModelFlag, resolveJudgeModel } from "./judgeFlags.ts";
import { judgeSessions } from "./judgeSessions.ts";
import { formatRow, HEADER, judgeSiblings } from "./siblingJudgement.ts";

const OUTPUT = "siblingJudge.json";

const run = Effect.fnUntraced(function* <E extends { readonly message: string }, R>(
  paths: ReadonlyArray<string>,
  parent: Option.Option<string>,
  judge: Judge<E, R>,
) {
  yield* judgeSessions(paths, {
    header: HEADER,
    output: OUTPUT,
    judge: (events) => judgeSiblings(events, judge, { parent: Option.getOrUndefined(parent) }),
    row: formatRow,
  });
});

export function createSiblingJudgeCommand<E extends { readonly message: string } = BenchJudgeFailed>(judge?: Judge<E, never>) {
  return Command.make("siblingJudge", {
    paths: Argument.String("session").pipe(
      Argument.withDescription("セッションのフォルダ（log.jsonl があるフォルダ。合成会議・実会議の再生のどちらも可）"),
      Argument.atLeast(1),
    ),
    parent: Flag.String("parent").pipe(
      Flag.withDescription("直下の子を（5 未満でも）別に判定する親のノード id。ルートは指定できない"),
      Flag.optional,
    ),
    judgeBackend: judgeBackendFlag,
    judgeModel: judgeModelFlag,
  }, Effect.fn("siblingJudge")(function* ({ paths, parent, judgeBackend, judgeModel: modelFlag }) {
    const judgeModel = yield* resolveJudgeModel(judgeBackend, modelFlag);
    const selected = yield* selectBenchJudge(judge, judgeBackend, judgeModel);
    return yield* run(paths, parent, selected);
  })).pipe(Command.withDescription("最終マップの兄弟の意味を判定し、本文を残さず件数と「別でない」の割合を出す。最大のまとまりが 40 を超える回は合否も出す"));
}

if (import.meta.main) {
  benchProgram(createSiblingJudgeCommand()).pipe(
    NodeRuntime.runMain({ disableErrorReporting: true, teardown: exitNaturally }),
  );
}
