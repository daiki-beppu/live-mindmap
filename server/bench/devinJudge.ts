import { Effect, type Option, Schema } from "effect";
import type { ChildProcessSpawner } from "effect/process";
import { askDevinOnce, DevinBinary, probeDevinCli } from "../src/devin.ts";
import { claudeJudge, type Judge } from "./claudeJudge.ts";
import { resolveJudgeModel } from "./judgeFlags.ts";

export class BenchJudgeFailed extends Schema.TaggedError<BenchJudgeFailed>()("BenchJudgeFailed", {
  message: Schema.String,
}) {}

const wrap = <E extends { readonly message: string }, R>(judge: Judge<E, R>): Judge<BenchJudgeFailed, R> =>
  (prompt) => judge(prompt).pipe(Effect.mapError((error) => new BenchJudgeFailed({ message: error.message })));

export const makeDevinJudge = Effect.fnUntraced(function* (
  model: string,
): Effect.fn.Return<Judge<BenchJudgeFailed, ChildProcessSpawner.ChildProcessSpawner>, BenchJudgeFailed, ChildProcessSpawner.ChildProcessSpawner> {
  const binary = yield* DevinBinary;
  const probe = yield* probeDevinCli(binary);
  if (!probe.ok) return yield* new BenchJudgeFailed({ message: probe.message });
  const executable = { name: "devin-bench", route: "devin" as const, model, local: false as const };
  return (prompt) => askDevinOnce(executable, prompt, "bench の判定").pipe(
    Effect.mapError((error) => new BenchJudgeFailed({ message: error.message })),
  );
});

export const makeBenchJudge = Effect.fnUntraced(function* (
  kind: "claude" | "devin",
  devinModel: string,
): Effect.fn.Return<Judge<BenchJudgeFailed, ChildProcessSpawner.ChildProcessSpawner>, BenchJudgeFailed, ChildProcessSpawner.ChildProcessSpawner> {
  if (kind === "claude") return wrap(claudeJudge);
  return yield* makeDevinJudge(devinModel);
});

export const selectBenchJudge = Effect.fnUntraced(function* <E extends { readonly message: string }>(
  judge: Judge<E, never> | undefined,
  kind: "claude" | "devin",
  modelFlag: Option.Option<string>,
): Effect.fn.Return<Judge<BenchJudgeFailed, ChildProcessSpawner.ChildProcessSpawner>, BenchJudgeFailed | Error, ChildProcessSpawner.ChildProcessSpawner> {
  const devinModel = yield* resolveJudgeModel(kind, modelFlag);
  if (judge !== undefined) return wrap(judge);
  return yield* makeBenchJudge(kind, devinModel);
});
