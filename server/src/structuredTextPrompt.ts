import type { DiffInput, MeetingMap, MeetingSummaryInput, MeetingSummaryVisualInput, ReframeInput } from "./core/index.ts";
import { buildPrompt, CRITERIA_OUTPUT_SCHEMA, diffSystemFor, OUTPUT_SCHEMA } from "./claudePrompt.ts";
import { REFRAME_JSON_SCHEMA, REFRAME_SYSTEM, reframePrompt } from "./reframePrompt.ts";
import { SUMMARY_JSON_SCHEMA, SUMMARY_SYSTEM, summaryPrompt } from "./summaryPrompt.ts";
import { SUMMARY_VISUAL_JSON_SCHEMA, SUMMARY_VISUAL_SYSTEM, summaryVisualPrompt } from "./summaryVisualPrompt.ts";
import { KATAKANA_JSON_SCHEMA, KATAKANA_SYSTEM, katakanaPrompt } from "./katakanaPrompt.ts";

export const extractJsonText = (raw: string): string => {
  const trimmed = raw.trim();
  const fenced = /^```(?:json)?\s*\r?\n([\s\S]*?)\r?\n?```$/i.exec(trimmed);
  return fenced?.[1]?.trim() ?? trimmed;
};

export const jsonRules = (schema: Record<string, unknown>): string => [
  "# 実行ルールと出力形式",
  "- ツールは一切使わないでください。ファイルやコマンドには触れず、与えられたテキストだけから応答してください。",
  "- 応答は下の JSON Schema に完全に一致する有効な JSON オブジェクト 1 つだけを返してください。前置き・説明・マークダウンのコードブロックは付けないでください。",
  "```json",
  JSON.stringify(schema),
  "```",
].join("\n");

export const buildDiffTurnPrompt = (input: DiffInput, previous: MeetingMap | undefined): string => {
  if (previous === undefined) {
    const schema = input.criteria?.length ? CRITERIA_OUTPUT_SCHEMA : OUTPUT_SCHEMA;
    return [diffSystemFor("stateful", input.usage ?? "meeting"), jsonRules(schema), buildPrompt(input, undefined)].join("\n\n");
  }
  return [
    buildPrompt(input, previous),
    "ツールは使わず、前の指示の JSON Schema に従う有効な JSON オブジェクト 1 つだけを返してください。",
  ].join("\n\n");
};

export const buildKatakanaTurnPrompt = (words: ReadonlyArray<string>): string =>
  [KATAKANA_SYSTEM, jsonRules(KATAKANA_JSON_SCHEMA), katakanaPrompt(words)].join("\n\n");

export const buildReframeTurnPrompt = (input: ReframeInput): string =>
  [REFRAME_SYSTEM, jsonRules(REFRAME_JSON_SCHEMA), reframePrompt(input)].join("\n\n");

export const buildSummaryTurnPrompt = (input: MeetingSummaryInput): string =>
  [SUMMARY_SYSTEM, jsonRules(SUMMARY_JSON_SCHEMA), summaryPrompt(input)].join("\n\n");

export const buildSummaryVisualTurnPrompt = (input: MeetingSummaryVisualInput): string =>
  [SUMMARY_VISUAL_SYSTEM, jsonRules(SUMMARY_VISUAL_JSON_SCHEMA), summaryVisualPrompt(input)].join("\n\n");
