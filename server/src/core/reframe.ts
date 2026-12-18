import { Schema, SchemaGetter } from "effect";
import type { Effect } from "effect";
import type { Snapshot } from "./snapshot.ts";

const WireReframeLine = Schema.Struct({
  indent: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0), Schema.isLessThanOrEqualTo(3)),
  text: Schema.NonEmptyString.check(Schema.isMaxLength(40)),
  proposer: Schema.optionalKey(Schema.NullOr(Schema.String)),
  assignee: Schema.optionalKey(Schema.NullOr(Schema.String)),
  assigneeSpeaker: Schema.optionalKey(Schema.NullOr(Schema.String)),
  due: Schema.optionalKey(Schema.NullOr(Schema.String)),
});

const DomainReframeLine = Schema.Struct({
  indent: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0), Schema.isLessThanOrEqualTo(3)),
  text: Schema.NonEmptyString.check(Schema.isMaxLength(40)),
  proposer: Schema.optionalKey(Schema.String),
  assignee: Schema.optionalKey(Schema.String),
  assigneeSpeaker: Schema.optionalKey(Schema.String),
  due: Schema.optionalKey(Schema.String),
});

const present = (value: string | null | undefined): value is string => value !== null && value !== undefined && value !== "";

const withoutEmpty = (line: typeof WireReframeLine["Type"]): typeof DomainReframeLine["Type"] => {
  const { proposer, assignee, assigneeSpeaker, due, ...rest } = line;
  return {
    ...rest,
    ...(present(proposer) ? { proposer } : {}),
    ...(present(assignee) ? { assignee } : {}),
    ...(present(assigneeSpeaker) ? { assigneeSpeaker } : {}),
    ...(present(due) ? { due } : {}),
  };
};

const toWire = (line: typeof DomainReframeLine["Type"]): typeof WireReframeLine["Type"] => ({
  ...line,
  ...(line.proposer === undefined ? {} : { proposer: line.proposer }),
  ...(line.assignee === undefined ? {} : { assignee: line.assignee }),
  ...(line.assigneeSpeaker === undefined ? {} : { assigneeSpeaker: line.assigneeSpeaker }),
  ...(line.due === undefined ? {} : { due: line.due }),
});

// strict json_schema では人の欄を空文字必須にする。decode では省略・空文字・null のどれも内部の「無し」に戻す。
export const ReframeLine = WireReframeLine.pipe(Schema.decodeTo(DomainReframeLine, {
  decode: SchemaGetter.transform(withoutEmpty),
  encode: SchemaGetter.transform(toWire),
}));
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
