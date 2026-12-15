import { Schema } from "effect";
import { childrenByParent, ROOT_ID, ReframeResult, speakerOf, type ReframeInput, type SnapshotNode } from "./core/index.ts";

export const REFRAME_JSON_SCHEMA = Schema.toJsonSchemaDocument(ReframeResult, { onExcessProperty: "error" }).schema;

const withoutNumericBounds = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(withoutNumericBounds);
  if (typeof value !== "object" || value === null) return value;
  return Object.fromEntries(Object.entries(value).flatMap(([key, child]) => key === "minimum" || key === "maximum" ? [] : [[key, withoutNumericBounds(child)]]));
};

// Apple Intelligence の GenerationSchema は数値の上下限を持てない。wire schema だけ外し、受け取った値は ReframeResult で検証する。
export const REFRAME_APPLE_JSON_SCHEMA = withoutNumericBounds(REFRAME_JSON_SCHEMA) as object;

export const REFRAME_SYSTEM = `あなたは会議のマインドマップを、利用者が指定した観点で見直す係です。
元のマップを変更せず、別の見え方として短いアウトラインを作ってください。

# 出力の決まり
- 入力に無い事実・意見・理由を足さない。マップの本文を主な材料にし、分類の根拠が足りないときだけ引用されている発言を参照する。必要ならマップの本文を短く言い直してよいが、新しい内容を作らない。
- マップの行にある「根拠」は発言の id。その発言と行を結び付けてよい。
- 利用者の指示した観点を最上位の分け方にする。例:「派ごとに、利点と欠点を並べて」なら、派を indent 0、利点・欠点や中身をその下に置く。
- title は指示に沿った 30 字以内の見出し。
- lines は 3〜20 行。indent は 0〜3。indent 0 は分類の見出し、1 以降はその中身。
- 1 行は 40 字以内。ノードの種別（議題・論点・案・決定・課題・TODO・要点）を角括弧で先頭に付けてよい。
- 指示に合う材料が少ないときは、分からないことや材料が少ないことを lines に書く。無理に分類しない。`;

const label = (node: SnapshotNode) => {
  const status = node.kind === "論点" && node.pointStatus !== undefined ? `（${node.pointStatus}）` : node.kind === "案" && node.planStatus !== undefined ? `（${node.planStatus}）` : "";
  const details = [
    ...(node.proposer === undefined ? [] : [`出した人: ${node.proposer}`]),
    ...(node.assignee === undefined ? [] : [`担当: ${node.assignee}`]),
    ...(node.assigneeSpeaker === undefined ? [] : [`担当の話者: ${node.assigneeSpeaker}`]),
    ...(node.due === undefined ? [] : [`期限: ${node.due}`]),
    ...(node.criteria?.length ? [`判断軸: ${node.criteria.join("、")}`] : []),
    ...(node.talkStatus === undefined ? [] : [`状態: ${node.talkStatus}`]),
    ...(node.digression === true ? ["脱線: はい"] : []),
    ...(node.kind === "補足" ? [`出どころ: ${node.origin}`] : []),
    ...(node.evidence.length === 0 ? [] : [`根拠: ${node.evidence.join("、")}`]),
  ];
  return `- [${node.kind}${status}] ${node.text}${details.length === 0 ? "" : `（${details.join(" / ")}）`}`;
};

const treeLines = (nodes: readonly SnapshotNode[]): string[] => {
  const kids = childrenByParent(nodes);
  const lines: string[] = [];
  const visit = (node: SnapshotNode, depth: number) => {
    lines.push(`${"  ".repeat(depth)}${label(node)}`);
    for (const child of kids.get(node.id) ?? []) visit(child, depth + 1);
  };
  const root = nodes.find((node) => node.id === ROOT_ID);
  if (root !== undefined) {
    lines.push(`会議: ${root.text}`);
    for (const child of kids.get(ROOT_ID) ?? []) visit(child, 0);
  } else {
    for (const node of nodes) lines.push(label(node));
  }
  return lines;
};

export const reframePrompt = ({ instruction, snapshot }: ReframeInput): string => [
  "# 利用者の指示",
  instruction,
  "",
  ...(snapshot.criteria?.length ? ["# 会議の判断軸", ...snapshot.criteria.map((name) => `- ${name}`), ""] : []),
  "# 現在のマップ",
  ...treeLines(snapshot.nodes),
  ...(snapshot.remarks.length === 0 ? [] : [
    "",
    "# マップに引用されている発言",
    ...snapshot.remarks.map((remark) => `- ${remark.id} [${speakerOf(remark)}] ${remark.text}`),
  ]),
].join("\n");
