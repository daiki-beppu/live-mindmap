import { Predicate, Schema } from "effect";
import { SUMMARY_STYLE_VALUES, type SummaryStyleValue } from "./core/summary.ts";

const summaryDirection = Schema.NonEmptyString.check(Schema.isMaxLength(500));
const summaryCriteria = Schema.Array(Schema.NonEmptyString.check(Schema.isMaxLength(180))).check(Schema.isMaxLength(12));

export const SummaryConfig = Schema.Struct({
  style: Schema.optionalKey(Schema.Literals(SUMMARY_STYLE_VALUES)),
  note: Schema.optionalKey(Schema.NonEmptyString.check(Schema.isMaxLength(500))),
  direction: Schema.optionalKey(summaryDirection),
  criteria: Schema.optionalKey(summaryCriteria),
});

export type SummaryDefaults = {
  readonly style: SummaryStyleValue;
  readonly note?: string;
  readonly direction?: string;
  readonly criteria?: readonly string[];
};

export const summaryDefaultsFrom = (config: unknown): SummaryDefaults => {
  if (!Predicate.isObject(config) || !Predicate.isObject(config.summary)) return { style: "detail" };
  const summary = config.summary;
  const style = typeof summary.style === "string" && (SUMMARY_STYLE_VALUES as readonly string[]).includes(summary.style)
    ? summary.style as SummaryStyleValue
    : "detail";
  const criteria = Array.isArray(summary.criteria)
    ? summary.criteria.filter((item): item is string => typeof item === "string" && item.trim() !== "").map((item) => item.slice(0, 180)).slice(0, 12)
    : [];
  return {
    style,
    ...(typeof summary.note === "string" && summary.note.trim() !== "" ? { note: summary.note.slice(0, 500) } : {}),
    ...(typeof summary.direction === "string" && summary.direction.trim() !== "" ? { direction: summary.direction.slice(0, 500) } : {}),
    ...(criteria.length > 0 ? { criteria } : {}),
  };
};

export const sparseSummaryConfig = (summary: SummaryDefaults): Record<string, unknown> => ({
  ...(summary.style === "detail" ? {} : { style: summary.style }),
  ...(summary.note === undefined ? {} : { note: summary.note }),
  ...(summary.direction === undefined ? {} : { direction: summary.direction }),
  ...(summary.criteria === undefined || summary.criteria.length === 0 ? {} : { criteria: [...summary.criteria] }),
});

export type SummaryPatch = {
  readonly style?: SummaryStyleValue;
  readonly note?: string;
  readonly direction?: string;
  readonly criteria?: readonly string[];
};

export const mergeSummaryPatch = (current: SummaryDefaults, patch: SummaryPatch): SummaryDefaults => {
  const note = patch.note === undefined ? current.note : patch.note.trim() === "" ? undefined : patch.note.slice(0, 500);
  const direction = patch.direction === undefined ? current.direction : patch.direction.trim() === "" ? undefined : patch.direction.slice(0, 500);
  const criteria = patch.criteria === undefined
    ? current.criteria
    : patch.criteria.map((item) => item.trim().slice(0, 180)).filter((item) => item !== "").slice(0, 12);
  return {
    style: patch.style ?? current.style,
    ...(note === undefined ? {} : { note }),
    ...(direction === undefined ? {} : { direction }),
    ...(criteria === undefined || criteria.length === 0 ? {} : { criteria }),
  };
};
