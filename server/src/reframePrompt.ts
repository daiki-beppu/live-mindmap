import { Schema } from "effect";
import { ReframeResult, speakerOf, type ReframeInput } from "./core/index.ts";
import { mapPromptTreeLines } from "./mapPrompt.ts";
import { withoutNumericBounds } from "./promptSchema.ts";

export const REFRAME_JSON_SCHEMA = Schema.toJsonSchemaDocument(ReframeResult, { onExcessProperty: "error" }).schema;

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

export const reframePrompt = ({ instruction, snapshot }: ReframeInput): string => [
  "# 利用者の指示",
  instruction,
  "",
  ...(snapshot.criteria?.length ? ["# 会議の判断軸", ...snapshot.criteria.map((name) => `- ${name}`), ""] : []),
  "# 現在のマップ",
  ...mapPromptTreeLines(snapshot.nodes),
  ...(snapshot.remarks.length === 0 ? [] : [
    "",
    "# マップに引用されている発言",
    ...snapshot.remarks.map((remark) => `- ${remark.id} [${speakerOf(remark)}] ${remark.text}`),
  ]),
].join("\n");
