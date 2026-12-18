import type { MeetingSummary, MeetingSummaryItem } from "./core/index.ts";
import { sanitizeSummarySvg } from "./summarySvgSanitize.ts";
import { decodeXmlEntities } from "./xmlEntities.ts";

const itemsOf = (summary: MeetingSummary): readonly MeetingSummaryItem[] =>
  summary.topics.flatMap((topic) => [...topic.decisions, ...topic.todos, ...topic.unresolved, ...topic.issues, ...topic.notes]);

const textLines = (svg: string): readonly string[] =>
  decodeXmlEntities(svg.replace(/<\/(?:text|tspan)>/g, "\n").replace(/<[^>]+>/g, " "))
    .replace(/((?:担当|期限)\s*[:：])\s*\n\s*/g, "$1 ")
    .split("\n")
    .map((line) => line.replaceAll(/[^\S\n]+/g, " ").trim())
    .filter((line) => line !== "");

const textOf = (svg: string): string => textLines(svg).join(" ");

const valuesFor = (summary: MeetingSummary, key: "assignee" | "due"): ReadonlySet<string> =>
  new Set(itemsOf(summary).flatMap((item) => item[key] === null ? [] : [item[key]]));

const labeledValue = (rest: string): string =>
  (/^([\s\S]*?)(?:\s+[/|](?=\s)|\s*[。，、]|\s+(?=(?:担当|期限)\s*[:：])|$)/.exec(rest)?.[1] ?? "").trim();

const mismatchesInLine = (line: string, label: "担当" | "期限", valid: ReadonlySet<string>): readonly string[] => {
  const found = new Set<string>();
  const marker = new RegExp(`${label}\\s*[:：]\\s*`, "g");
  for (const match of line.matchAll(marker)) {
    const value = labeledValue(line.slice(match.index! + match[0].length));
    if (value !== "" && !valid.has(value)) found.add(value);
  }
  return [...found];
};

const mismatches = (lines: readonly string[], label: "担当" | "期限", valid: ReadonlySet<string>): readonly string[] =>
  [...new Set(lines.flatMap((line) => mismatchesInLine(line, label, valid)))];

export const clockStrings = (text: string): readonly string[] =>
  [...text.matchAll(/\b\d{1,3}:\d{2}\b/g)].map((match) => match[0]!);

export const summarySvgFactProblems = (svg: string, summary: MeetingSummary, allowedClocks: ReadonlySet<string> = new Set()): readonly string[] => {
  const text = textOf(svg);
  const lines = textLines(svg);
  const assignees = mismatches(lines, "担当", valuesFor(summary, "assignee"));
  const dues = mismatches(lines, "期限", valuesFor(summary, "due"));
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
  const hasText = [...svg.matchAll(/<text\b[^>]*>([\s\S]*?)<\/text>/g)]
    .some((match) => match[1]!.replace(/<[^>]+>/g, "").trim() !== "");
  if (!hasText) return { problems: ["要約の本文を text 要素に書いてください"] };
  const problems = summarySvgFactProblems(svg, summary, allowedClocks);
  return problems.length === 0 ? { svg } : { problems };
};
