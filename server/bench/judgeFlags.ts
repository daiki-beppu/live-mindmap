import { Effect, Option } from "effect";
import { Flag } from "effect/cli";

export const judgeBackendFlag = Flag.Literals("judge", ["claude", "devin"]).pipe(
  Flag.withDefault("claude"),
  Flag.withDescription("意味判定に使う実行経路（既定 claude。devin は Devin CLI の ACP を使う）"),
);

export const judgeModelFlag = Flag.String("judge-model").pipe(
  Flag.withDescription("--judge devin 専用のモデル（family slug・alias・partial name。既定 swe）"),
  Flag.optional,
);

export function resolveJudgeModel(backend: "claude" | "devin", model: Option.Option<string>) {
  if (backend !== "devin" && Option.isSome(model)) {
    return Effect.fail(new Error("--judge-model を指定するときは --judge devin が必要です"));
  }
  return Effect.succeed(Option.getOrElse(model, () => "swe"));
}
