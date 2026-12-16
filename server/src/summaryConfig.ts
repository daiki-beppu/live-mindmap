import { Predicate, Schema } from "effect";
import { SUMMARY_STYLE_VALUES, type SummaryStyleValue } from "./core/summary.ts";

export const SummaryConfig = Schema.Struct({
  style: Schema.optionalKey(Schema.Literals(SUMMARY_STYLE_VALUES)),
  note: Schema.optionalKey(Schema.NonEmptyString.check(Schema.isMaxLength(500))),
});

export type SummaryDefaults = {
  readonly style: SummaryStyleValue;
  readonly note?: string;
};

export const summaryDefaultsFrom = (config: unknown): SummaryDefaults => {
  if (!Predicate.isObject(config) || !Predicate.isObject(config.summary)) return { style: "detail" };
  const summary = config.summary;
  const style = typeof summary.style === "string" && (SUMMARY_STYLE_VALUES as readonly string[]).includes(summary.style)
    ? summary.style as SummaryStyleValue
    : "detail";
  return {
    style,
    ...(typeof summary.note === "string" && summary.note.trim() !== "" ? { note: summary.note.slice(0, 500) } : {}),
  };
};

export const sparseSummaryConfig = (summary: SummaryDefaults): Record<string, unknown> => ({
  ...(summary.style === "detail" ? {} : { style: summary.style }),
  ...(summary.note === undefined ? {} : { note: summary.note }),
});

export type SummaryPatch = {
  readonly style?: SummaryStyleValue;
  readonly note?: string;
};

export const mergeSummaryPatch = (current: SummaryDefaults, patch: SummaryPatch): SummaryDefaults => {
  const note = patch.note === undefined ? current.note : patch.note.trim() === "" ? undefined : patch.note.slice(0, 500);
  return {
    style: patch.style ?? current.style,
    ...(note === undefined ? {} : { note }),
  };
};
