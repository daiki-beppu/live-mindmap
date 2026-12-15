import { describe, expect, it } from "vitest";
import { REFRAME_APPLE_JSON_SCHEMA, reframePrompt } from "../src/reframePrompt.ts";
import type { Snapshot } from "../src/core/index.ts";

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
  });

  it("Apple 向けの schema は数値の上下限だけを外し、配列と文字列の制約は残す", () => {
    const json = JSON.stringify(REFRAME_APPLE_JSON_SCHEMA);
    expect(json).not.toContain('"minimum"');
    expect(json).not.toContain('"maximum"');
    expect(json).toContain('"minItems":3');
    expect(json).toContain('"maxItems":20');
    expect(json).toContain('"maxLength":40');
  });
});
