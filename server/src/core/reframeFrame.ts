import { Schema } from "effect";
import { ReframeResult } from "./reframe.ts";

export const ReframeFrame = Schema.Union([
  Schema.Struct({ type: Schema.Literal("reframe"), status: Schema.Literal("none") }),
  Schema.Struct({ type: Schema.Literal("reframe"), status: Schema.Literal("running"), instruction: Schema.String }),
  Schema.Struct({ type: Schema.Literal("reframe"), status: Schema.Literal("done"), instruction: Schema.String, result: ReframeResult }),
  Schema.Struct({ type: Schema.Literal("reframe"), status: Schema.Literal("failed"), instruction: Schema.String, error: Schema.String }),
]);
export type ReframeFrame = typeof ReframeFrame["Type"];
