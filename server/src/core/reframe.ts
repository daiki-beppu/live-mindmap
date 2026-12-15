import { Schema } from "effect";
import type { Effect } from "effect";
import type { Snapshot } from "./snapshot.ts";

export const ReframeLine = Schema.Struct({
  indent: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0), Schema.isLessThanOrEqualTo(3)),
  text: Schema.NonEmptyString.check(Schema.isMaxLength(40)),
});
export type ReframeLine = typeof ReframeLine.Type;

export const ReframeResult = Schema.Struct({
  title: Schema.NonEmptyString.check(Schema.isMaxLength(30)),
  lines: Schema.Array(ReframeLine).check(Schema.isMinLength(3), Schema.isMaxLength(20)),
});
export type ReframeResult = typeof ReframeResult.Type;

export type ReframeInput = {
  readonly instruction: string;
  readonly snapshot: Snapshot;
};

export type ReframeError = { readonly _tag: string; readonly message: string };
export type ReframeAsk = (input: ReframeInput) => Effect.Effect<ReframeResult, ReframeError>;
