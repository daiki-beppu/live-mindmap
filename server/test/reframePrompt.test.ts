import { Schema } from "effect";
import { describe, expect, it } from "vitest";
import { REFRAME_APPLE_JSON_SCHEMA, REFRAME_JSON_SCHEMA, REFRAME_SYSTEM, reframePrompt } from "../src/reframePrompt.ts";
import { ReframeResult, type Snapshot } from "../src/core/index.ts";

const node = (id: string, parent: string | null, kind: Exclude<Snapshot["nodes"][number]["kind"], "補足">, text: string): Snapshot["nodes"][number] => ({
  id,
  parent,
  kind,
  text,
  evidence: [],
});

describe("reframePrompt", () => {
  it("利用者の指示と、親子関係を保った現在のマップを並べる", () => {
    const prompt = reframePrompt({
      instruction: "派ごとに、利点と欠点を並べて",
      snapshot: {
        nodes: [
          node("root", null, "会議", "技術選定"),
          { ...node("n1", "root", "議題", "フロントエンドの技術"), talkStatus: "済み" },
          { ...node("n2", "n1", "論点", "どの技術を選ぶか"), pointStatus: "未決" },
          { ...node("n3", "n2", "案", "A を使う"), planStatus: "検討中", proposer: "相手 A" },
          { ...node("n4", "n3", "要点", "移行が早い"), evidence: ["r1"], digression: true },
        ],
        round: 1,
        changes: [],
        remarks: [{ id: "r1", track: "相手", speaker: "相手 A", start: 1, end: 2, text: "A なら移行が早い" }],
      },
    });

    expect(prompt).toContain("# 利用者の指示\n派ごとに、利点と欠点を並べて");
    expect(prompt).toContain("会議: 技術選定");
    expect(prompt).toContain("- [議題] フロントエンドの技術（状態: 済み）");
    expect(prompt).toContain("  - [論点（未決）] どの技術を選ぶか");
    expect(prompt).toContain("    - [案（検討中）] A を使う（出した人: 相手 A）");
    expect(prompt).toContain("      - [要点] 移行が早い（脱線: はい / 根拠: r1）");
    expect(prompt).toContain("- r1 [相手 A] A なら移行が早い");
    expect(REFRAME_SYSTEM).toContain("案の出した人は text に入れず proposer に入れる");
    expect(JSON.stringify(REFRAME_JSON_SCHEMA)).toContain('"proposer"');
    expect(JSON.stringify(REFRAME_JSON_SCHEMA)).toContain('"assigneeSpeaker"');
  });

  it("decode は人の欄の省略・空文字・null を同じ「無し」に戻し、値は残す", () => {
    const decoded = Schema.decodeUnknownSync(ReframeResult)({
      title: "整理",
      lines: [
        { indent: 0, text: "分類" },
        { indent: 1, text: "[案] 週 1", proposer: "", assignee: null, assigneeSpeaker: null, due: null },
        { indent: 1, text: "[TODO] 資料を送る", assigneeSpeaker: "相手 B", due: "10/15" },
      ],
    });

    expect(decoded.lines.map((line) => [line.text, "proposer" in line, "assigneeSpeaker" in line, "due" in line])).toEqual([
      ["分類", false, false, false],
      ["[案] 週 1", false, false, false],
      ["[TODO] 資料を送る", false, true, true],
    ]);
    expect(decoded.lines[2]).toMatchObject({ assigneeSpeaker: "相手 B", due: "10/15" });
  });

  it("Apple 向けの schema は数値の上下限を外し、配列と文字列の制約は残す", () => {
    const json = JSON.stringify(REFRAME_APPLE_JSON_SCHEMA);
    expect(json).not.toContain('"minimum"');
    expect(json).not.toContain('"maximum"');
    expect(json).toContain('"minItems":3');
    expect(json).toContain('"maxItems":20');
    expect(json).toContain('"maxLength":40');
    const line = (REFRAME_APPLE_JSON_SCHEMA as { properties: { lines: { items: { required: readonly string[] } } } }).properties.lines.items;
    expect(line.required).toEqual(["indent", "text", "proposer", "assignee", "assigneeSpeaker", "due"]);
  });
});
