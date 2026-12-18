import type { MeetingSummary, MeetingSummaryItem } from "./core/index.ts";
import { sanitizeSummarySvg } from "./summarySvgSanitize.ts";
import { decodeXmlEntities } from "./xmlEntities.ts";

const itemsOf = (summary: MeetingSummary): readonly MeetingSummaryItem[] =>
  summary.topics.flatMap((topic) => [...topic.decisions, ...topic.todos, ...topic.unresolved, ...topic.issues, ...topic.notes]);

const textOf = (svg: string): string => decodeXmlEntities(svg.replace(/<[^>]+>/g, " ").replaceAll(/\s+/g, " "));

const valuesFor = (summary: MeetingSummary, key: "assignee" | "due"): ReadonlySet<string> =>
  new Set(itemsOf(summary).flatMap((item) => item[key] === null ? [] : [item[key]]));

const valueEnd = (text: string, index: number): boolean => index >= text.length || /[\s。，、（）()|\/]/.test(text[index]!);

const mismatches = (text: string, label: "担当" | "期限", valid: ReadonlySet<string>): readonly string[] => {
  const found = new Set<string>();
  const marker = new RegExp(`${label}\\s*[:：]\\s*`, "g");
  for (const match of text.matchAll(marker)) {
    const start = match.index! + match[0].length;
    const rest = text.slice(start);
    const exact = [...valid].find((value) => rest.startsWith(value) && valueEnd(text, start + value.length));
    if (exact !== undefined) continue;
    const value = /^[^\s。，、（）()|\/]+/.exec(rest)?.[0];
    if (value !== undefined && value !== "") found.add(value);
  }
  return [...found];
};

export const clockStrings = (text: string): readonly string[] =>
  [...text.matchAll(/\b\d{1,3}:\d{2}\b/g)].map((match) => match[0]!);

export const summarySvgFactProblems = (svg: string, summary: MeetingSummary, allowedClocks: ReadonlySet<string> = new Set()): readonly string[] => {
  const text = textOf(svg);
  const assignees = mismatches(text, "担当", valuesFor(summary, "assignee"));
  const dues = mismatches(text, "期限", valuesFor(summary, "due"));
  const clocks = clockStrings(text).filter((clock) => !allowedClocks.has(clock));
  return [
    ...assignees.map((value) => `担当「${value}」は facts にありません`),
    ...dues.map((value) => `期限「${value}」は facts にありません`),
    ...[...new Set(clocks)].map((value) => `時刻「${value}」は facts にありません`),
  ];
};

export const inspectSummarySvg = (raw: string, summary: MeetingSummary, allowedClocks?: ReadonlySet<string>): { readonly svg: string } | { readonly problems: readonly string[] } => {
  const svg = sanitizeSummarySvg(raw);
  if (svg === undefined) {
    return { problems: ["SVG が安全条件または XML 構文を満たしません。script・外部読み込み・許可外の要素を除き、XML として成立させてください"] };
  }
  const problems = summarySvgFactProblems(svg, summary, allowedClocks);
  return problems.length === 0 ? { svg } : { problems };
};
