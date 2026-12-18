import { Schema, type Effect } from "effect";
import type { Snapshot } from "./snapshot.ts";
import type { Remark } from "./remark.ts";
import type { DiffUsage } from "./usage.ts";

export const SUMMARY_STYLES = ["brief", "alerts", "detail"] as const;
export const SUMMARY_STYLE_VALUES = [...SUMMARY_STYLES, "off"] as const;
export const SummaryStyle = Schema.Literals(SUMMARY_STYLES);
export type SummaryStyle = typeof SummaryStyle.Type;
export const SummaryStyleValue = Schema.Literals(SUMMARY_STYLE_VALUES);
export type SummaryStyleValue = typeof SummaryStyleValue.Type;

const shortText = Schema.NonEmptyString.check(Schema.isMaxLength(90));
const longText = Schema.NonEmptyString.check(Schema.isMaxLength(260));
const person = Schema.NonEmptyString.check(Schema.isMaxLength(60));
const time = Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0));

export const MeetingSummaryItem = Schema.Struct({
  text: shortText,
  detail: Schema.NullOr(longText),
  at: Schema.NullOr(time),
  assignee: Schema.NullOr(person),
  due: Schema.NullOr(person),
});
export type MeetingSummaryItem = typeof MeetingSummaryItem.Type;

const itemList = Schema.Array(MeetingSummaryItem);

export const MeetingSummaryTopic = Schema.Struct({
  title: Schema.NonEmptyString.check(Schema.isMaxLength(70)),
  digression: Schema.Boolean,
  decisions: itemList,
  todos: itemList,
  unresolved: itemList,
  issues: itemList,
  notes: itemList,
});
export type MeetingSummaryTopic = typeof MeetingSummaryTopic.Type;

export const MeetingSummary = Schema.Struct({
  headline: Schema.NullOr(Schema.NonEmptyString.check(Schema.isMaxLength(140))),
  topics: Schema.Array(MeetingSummaryTopic),
  omitted: Schema.NullOr(Schema.NonEmptyString.check(Schema.isMaxLength(180))),
});
export type MeetingSummary = typeof MeetingSummary.Type;

export type MeetingSummaryInput = {
  readonly style: SummaryStyle;
  readonly note?: string;
  readonly direction?: string;
  readonly criteria?: readonly string[];
  readonly snapshot: Snapshot;
  readonly contextRemarks?: readonly Remark[];
  readonly speakerNames?: ReadonlyMap<string, string>;
};

export const MeetingSummaryVisual = Schema.Struct({
  svg: Schema.NonEmptyString.check(Schema.isMaxLength(100_000)),
});
export type MeetingSummaryVisual = typeof MeetingSummaryVisual.Type;

export type MeetingSummaryVisualInput = {
  readonly summary: MeetingSummary;
  readonly title: string;
  readonly style: SummaryStyle;
  readonly note?: string;
  readonly direction?: string;
  readonly criteria?: readonly string[];
  readonly startedAt?: string;
  readonly duration?: number;
  readonly previousSvg?: string;
  readonly problems?: readonly string[];
  readonly checkImage?: Uint8Array;
};

export type MeetingSummaryError = { readonly _tag: string; readonly message: string };
export type MeetingSummaryResult = MeetingSummary & { readonly usage?: DiffUsage };
export type MeetingSummaryAsk = (input: MeetingSummaryInput) => Effect.Effect<MeetingSummaryResult, MeetingSummaryError>;
export type MeetingSummaryVisualResult = MeetingSummaryVisual & { readonly usage?: DiffUsage };
export type MeetingSummaryVisualAsk = (input: MeetingSummaryVisualInput) => Effect.Effect<MeetingSummaryVisualResult, MeetingSummaryError>;
