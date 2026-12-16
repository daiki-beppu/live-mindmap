import { Effect, Schema } from "effect";
import { MeetingSummary, speakerOf, type MeetingSummaryInput } from "./core/index.ts";
import { mapPromptTreeLines } from "./mapPrompt.ts";
import { withoutNumericBounds } from "./promptSchema.ts";
import { fmtTime } from "./remarkLine.ts";

export const SUMMARY_JSON_SCHEMA = Schema.toJsonSchemaDocument(MeetingSummary, { onExcessProperty: "error" }).schema;

type AppleConverted = { readonly schema: unknown; readonly nullable: boolean };
const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const nullBranch = (value: unknown): boolean => isRecord(value) && value.type === "null";

const convertAppleChildren = (nodes: readonly unknown[]) => nodes.map((child) => appleNullableSchema(child).schema);

const appleAnyOfSchema = (node: Record<string, unknown>): AppleConverted | undefined => {
  if (!Array.isArray(node.anyOf)) return undefined;
  const nonNull = node.anyOf.filter((branch) => !nullBranch(branch));
  if (nonNull.length !== node.anyOf.length && nonNull.length === 1) {
    return { schema: appleNullableSchema(nonNull[0]).schema, nullable: true };
  }
  return { schema: { ...node, anyOf: convertAppleChildren(node.anyOf) }, nullable: false };
};

const appleObjectSchema = (node: Record<string, unknown>): AppleConverted | undefined => {
  if (node.type !== "object" || !isRecord(node.properties)) return undefined;
  const properties: Record<string, unknown> = {};
  const nullableKeys = new Set<string>();
  for (const [key, child] of Object.entries(node.properties)) {
    const converted = appleNullableSchema(child);
    properties[key] = converted.schema;
    if (converted.nullable) nullableKeys.add(key);
  }
  const required = Array.isArray(node.required) ? node.required.filter((key) => typeof key === "string" && !nullableKeys.has(key)) : node.required;
  return { schema: { ...node, properties, required }, nullable: false };
};

// Apple Intelligence の GenerationSchema は null 型を持てない。nullable な必須プロパティは省略可にし、受け取った JSON へ null を戻す。
const appleNullableSchema = (node: unknown): AppleConverted => {
  if (Array.isArray(node)) return { schema: convertAppleChildren(node), nullable: false };
  if (!isRecord(node)) return { schema: node, nullable: false };
  const anyOf = appleAnyOfSchema(node);
  if (anyOf !== undefined) return anyOf;
  const object = appleObjectSchema(node);
  if (object !== undefined) return object;
  if (node.type === "array" && node.items !== undefined) return { schema: { ...node, items: appleNullableSchema(node.items).schema }, nullable: false };
  return { schema: node, nullable: false };
};

// Apple Intelligence の GenerationSchema は数値の上下限を持てない。wire schema だけ外し、受け取った値は MeetingSummary で検証する。
export const SUMMARY_APPLE_JSON_SCHEMA = appleNullableSchema(withoutNumericBounds(SUMMARY_JSON_SCHEMA)).schema as object;

const fillNull = (object: Record<string, unknown>, keys: readonly string[]) => {
  for (const key of keys) if (object[key] === undefined) object[key] = null;
};
const nullableItemKeys = ["detail", "at", "assignee", "due"] as const;
const summaryItemKeys = ["decisions", "todos", "unresolved", "issues", "notes"] as const;

const normalizeSummaryItems = (items: unknown) => {
  if (!Array.isArray(items)) return;
  for (const item of items) if (isRecord(item)) fillNull(item, nullableItemKeys);
};

const normalizeSummaryTopic = (topic: unknown) => {
  if (!isRecord(topic)) return;
  for (const key of summaryItemKeys) normalizeSummaryItems(topic[key]);
};

export const normalizeMeetingSummaryOutput = (value: unknown): unknown => {
  if (!isRecord(value)) return value;
  fillNull(value, ["headline", "omitted"]);
  if (Array.isArray(value.topics)) for (const topic of value.topics) normalizeSummaryTopic(topic);
  return value;
};

export const decodeMeetingSummary = (value: unknown) =>
  Schema.decodeUnknownEffect(MeetingSummary, { onExcessProperty: "error" })(normalizeMeetingSummaryOutput(value));

export const decodeMeetingSummaryJson = (text: string) =>
  Schema.decodeEffect(Schema.fromJsonString(Schema.Unknown))(text).pipe(Effect.flatMap(decodeMeetingSummary));

export const SUMMARY_SYSTEM = `あなたは会議のマインドマップと根拠の発言から、Slack に流す 1 枚の要約図に載せる項目を選ぶ係です。
事実関係を新しく作らず、会議に出ていない人が理由と次の動きを追える分量にしてください。

# 出力の決まり
- 入力に無い事実・意見・理由を足さない。マップの本文を主な材料にし、担当や背景は根拠の発言で確かめる。
- topics は議題ごとに分ける。同じ議題の下にある決定・TODO・未決の論点・課題を、その議題の配列に入れる。議題に分けられない大事なものだけ、近い議題か最後の議題に入れる。
- 脱線した議題は digression を true にし、本文は短くまとめる。重要でない脱線は topics に入れず、omitted で触れる。
- decisions には決定そのものを text、背景・理由・進め方を detail に書く。detail が不要なら null にする。
- todos にはやることを text、担当を assignee、期限を due に書く。担当はノードの文面に出た名前ではなく、根拠の発言で引き受けた人・頼まれた人から決める。分からないときは null にする。
- unresolved には未決の論点、issues には課題・懸念・詰まっていること、notes には決定の背景になった議論や共有された進捗を書く。
- at には最も根拠になる発言の開始時刻（秒）を書く。根拠が薄いときは null にする。
- 各項目の text は 90 字以内、detail は 260 字以内。重複を避け、同じ内容を複数の欄に入れない。
- headline は会議全体の方針か結論を 1 文で書く。なければ null。
- 省略した大事でない話題があるときは、omitted に件数か内容を短く書く。なければ null。
- JSON の各配列は、該当が無いとき空配列にする。`;

const styleInstruction = (style: MeetingSummaryInput["style"]): string => {
  switch (style) {
    case "brief":
      return [
        "# 分量（brief）",
        "- 重要な議題は 5 件まで。decisions・todos・unresolved・issues の合計は 18 件まで。notes は原則空にする。",
        "- 決まったこと、やること、気がかりを優先し、背景は 1 行だけに絞る。",
      ].join("\n");
    case "alerts":
      return [
        "# 分量（alerts）",
        "- issues・unresolved・todos を最優先で拾う。decisions は後続の行動に必要なものに絞る。",
        "- 重要な議題は 6 件まで。notes は原則空にし、警戒すべき背景だけ detail に入れる。",
      ].join("\n");
    case "detail":
      return [
        "# 分量（detail）",
        "- 重要な議題は 8 件まで。decisions には背景を添え、notes に進捗や議論の流れも残す。",
        "- 1 枚に収めるため、細かい雑談や効果の小さい要点は省く。省略したものは omitted に書く。",
      ].join("\n");
  }
};

const speakerName = (speaker: string, names: ReadonlyMap<string, string> | undefined) => names?.get(speaker) ?? speaker;

export const summaryPrompt = ({ style, note, snapshot, speakerNames }: MeetingSummaryInput): string => {
  const evidenceIds = new Set(snapshot.nodes.flatMap((node) => node.evidence));
  const evidence = snapshot.remarks.filter((remark) => evidenceIds.has(remark.id));
  return [
    styleInstruction(style),
    "",
    ...(note !== undefined && note.trim() !== "" ? ["# 利用者の注文", note.trim().slice(0, 500), ""] : []),
    ...(snapshot.criteria?.length ? ["# 会議の判断軸", ...snapshot.criteria.map((name) => `- ${name}`), ""] : []),
    "# 現在のマップ",
    ...mapPromptTreeLines(snapshot.nodes),
    ...(evidence.length === 0 ? [] : [
      "",
      "# マップに引用されている発言",
      ...evidence.map((remark) => `- ${remark.id} [${fmtTime(remark.start)}] ${speakerName(speakerOf(remark), speakerNames)}: ${remark.text}`),
    ]),
  ].join("\n");
};
