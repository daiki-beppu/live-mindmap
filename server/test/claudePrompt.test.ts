import { beforeEach, describe, expect, it, vi } from "vitest";
import { applyOps, emptyMap } from "../src/core/index.ts";

const sdkLoad = vi.hoisted(() => vi.fn());
vi.mock("@anthropic-ai/claude-agent-sdk", () => {
  sdkLoad();
  throw new Error("Agent SDK is unavailable in this test");
});

beforeEach(() => {
  vi.resetModules();
  sdkLoad.mockClear();
});

describe("Agent SDK を読み込めない環境でのプロンプト生成", () => {
  it("判断軸の省略と空配列では従来のプロンプト全文を保つ", async () => {
    const { buildPrompt } = await import("../src/claudePrompt.ts");
    const input = { map: emptyMap("定例"), recent: [], fresh: [] };
    const expected = [
      "## 議題の一覧（話し中 0・済み 0。済みと、済みの議題の下は省略）",
      "（なし）",
      "目安: 1 つの議題・論点の話し中の部分、1 つの案・課題・要点の話し中の配下は 15〜20 ノード。1 つの親の下の話し中の兄弟が種別によらず 5 つになったら、まとめる親を考える合図（ルート直下も含む。済みは数えない）",
      "", "## 現在のマップ（ルートの ID: root）", "- root 会議: 定例",
      "", "## 直前の発言（処理済み・文脈用）", "（なし）", "", "## 新しい発言", "",
    ].join("\n");
    expect(buildPrompt(input)).toBe(expected);
    const empty = { ...input, criteria: [] };
    expect(buildPrompt(empty)).toBe(expected);
  });

  it("会議用の system prompt は従来のままで、solo には壁打ちの重点を足す", async () => {
    const { DIFF_SYSTEM, STATELESS_DIFF_SYSTEM, diffSystemFor } = await import("../src/claudePrompt.ts");
    expect(diffSystemFor("stateful", "meeting")).toBe(DIFF_SYSTEM);
    expect(diffSystemFor("stateless", "meeting")).toBe(STATELESS_DIFF_SYSTEM);
    for (const mode of ["stateful", "stateless"] as const) {
      const solo = diffSystemFor(mode, "solo");
      expect(solo).toContain("# 壁打ちの重点");
      expect(solo).toContain("アジェンダ候補と論点の意味の構造");
      expect(solo).toContain("決定・TODO: 壁打ちの主な目的ではない");
    }
  });

  it("初回と後続のモデル入力に判断軸が記載順で届く", async () => {
    const { buildPrompt } = await import("../src/claudePrompt.ts");
    const map = emptyMap("定例");
    const criteria = ["採用のしやすさ", "運用負荷"];
    const input = { map, recent: [], fresh: [], criteria };
    for (const previous of [undefined, map]) {
      const prompt = buildPrompt(input, previous);
      const first = prompt.indexOf(criteria[0]!);
      expect(first).toBeGreaterThanOrEqual(0);
      expect(prompt.indexOf(criteria[1]!)).toBeGreaterThan(first);
    }
  });

  it("新モジュールの文・スキーマと buildPrompt を SDK なしで利用できる", async () => {
    const { buildPrompt, OUTPUT_SCHEMA } = await import("../src/claudePrompt.ts");

    const prompt = buildPrompt({
      map: emptyMap("定例"),
      recent: [],
      fresh: [{ id: "r1", track: "相手", start: 65.9, end: 67, text: "来週に開催します" }],
    });

    expect(prompt.split("\n").filter((line) => line.startsWith("- root "))).toEqual(["- root 会議: 定例"]);
    expect(prompt.split("\n").filter((line) => line.startsWith("r1 "))).toEqual(["r1 [01:05] 相手: 来週に開催します"]);
    expect(OUTPUT_SCHEMA).toMatchObject({ type: "object", properties: { ops: { type: "array" } } });
    expect(sdkLoad).not.toHaveBeenCalled();
  });

  it("検討観点の意味判定を system prompt と両方の出力スキーマに載せる", async () => {
    const { DIFF_SYSTEM, OUTPUT_SCHEMA, CRITERIA_OUTPUT_SCHEMA } = await import("../src/claudePrompt.ts");
    expect(DIFF_SYSTEM).toContain("# 検討観点の印");
    expect(DIFF_SYSTEM).toContain("語句の一致ではなく意味で判断する");
    expect(DIFF_SYSTEM).toContain("複数観点を含む問いでは、実際に答えた観点だけを付ける");
    for (const schema of [OUTPUT_SCHEMA, CRITERIA_OUTPUT_SCHEMA]) {
      const members = (schema as { properties: { ops: { items: { anyOf: Array<{ required: string[] }> } } } }).properties.ops.items.anyOf;
      expect(members[0]!.required).toContain("perspectives");
      expect(members[1]!.required).toContain("perspectives");
      const json = JSON.stringify(schema);
      expect(json).toContain("withdrawal");
      expect(json).toContain("success");
    }
  });

  it("TODO の完了の出し方を system prompt・スキーマ・差分入力に載せる", async () => {
    const { buildPrompt, DIFF_SYSTEM, OUTPUT_SCHEMA } = await import("../src/claudePrompt.ts");
    expect(DIFF_SYSTEM).toContain("todoStatus: 完了");
    expect(DIFF_SYSTEM).toContain("持ち越し");
    expect(JSON.stringify(OUTPUT_SCHEMA)).toContain("todoStatus");

    const before = applyOps(emptyMap("定例"), [
      { op: "add", ref: "a", kind: "議題", parent: "root", text: "採用", evidence: ["r1"] },
      { op: "add", ref: "b", kind: "TODO", parent: "a", text: "求人票を直す", evidence: ["r1"] },
    ], new Set(["r1"]), { round: 1, at: 1 }, new Map()).map;
    const after = applyOps(before, [{ op: "update", node: "n2", todoStatus: "完了", evidence: ["r2"] }], new Set(["r1", "r2"]), { round: 2, at: 2 }, new Map()).map;
    const prompt = buildPrompt({ map: after, recent: [], fresh: [] }, before);
    expect(prompt).toContain("- 更新 n2 TODO(完了): 求人票を直す");
  });

  it("脱線の現在値と解除が、初回と差分のモデル入力に現れる", async () => {
    const { buildPrompt } = await import("../src/claudePrompt.ts");
    const plain = applyOps(emptyMap("採用"), [{ op: "add", ref: "a", kind: "議題", parent: "root", text: "旅行", evidence: ["r1"] }], new Set(["r1"]), { round: 1, at: 1 }, new Map()).map;
    const marked = applyOps(plain, [{ op: "update", node: "n1", digression: true, evidence: ["r1"] }], new Set(["r1"]), { round: 2, at: 2 }, new Map()).map;
    const cleared = applyOps(marked, [{ op: "update", node: "n1", digression: false, evidence: ["r1"] }], new Set(["r1"]), { round: 3, at: 3 }, new Map()).map;
    const promptOf = (map: typeof plain, previous?: typeof plain) => buildPrompt({ map, recent: [], fresh: [] }, previous);
    expect(promptOf(marked)).toContain("n1 議題(脱線あり): 旅行");
    expect(promptOf(marked, plain)).toContain("n1 議題(脱線あり): 旅行");
    expect(promptOf(cleared, marked)).toContain("n1 議題(脱線なし): 旅行");
    expect(sdkLoad).not.toHaveBeenCalled();
  });

  it("新しい発言と直前の発言の行に話者が出る（ラベルあり・話者なし・自分。トラック名だけの古い自分の発言も 自分:）", async () => {
    const { buildPrompt } = await import("../src/claudePrompt.ts");
    const lines = (prompt: string, section: string) => {
      const body = prompt.split(`## ${section}`)[1]!.split("\n\n## ")[0]!;
      return body.split("\n").filter((line) => /^r\d+ /.test(line));
    };

    const prompt = buildPrompt({
      map: emptyMap("定例"),
      recent: [
        { id: "r10", track: "相手", start: 194, end: 196, text: "前の発言", speaker: "相手 A" },
        { id: "r11", track: "自分", start: 197, end: 198, text: "うん", speaker: "自分" },
        { id: "r12", track: "自分", start: 199, end: 200, text: "古いログの自分" },
      ],
      fresh: [
        { id: "r13", track: "相手", start: 194.9, end: 196, text: "ラベルあり", speaker: "相手 B" },
        { id: "r14", track: "相手", start: 200, end: 201, text: "話者なし" },
        { id: "r15", track: "自分", start: 202, end: 203, text: "自分です", speaker: "自分" },
      ],
    });

    expect(lines(prompt, "直前の発言（処理済み・文脈用）")).toEqual([
      "r10 [03:14] 相手 A: 前の発言",
      "r11 [03:17] 自分: うん",
      "r12 [03:19] 自分: 古いログの自分",
    ]);
    expect(lines(prompt, "新しい発言")).toEqual([
      "r13 [03:14] 相手 B: ラベルあり",
      "r14 [03:20] 相手: 話者なし",
      "r15 [03:22] 自分: 自分です",
    ]);
  });

  it("speakerNames があれば、ラベルのある相手の発言の行が 相手 B（田中） になる。新しい発言と直前の発言の両方。名前の無いラベル・話者なし・自分は今の形のまま", async () => {
    const { buildPrompt } = await import("../src/claudePrompt.ts");
    const lines = (prompt: string, section: string) => {
      const body = prompt.split(`## ${section}`)[1]!.split("\n\n## ")[0]!;
      return body.split("\n").filter((line) => /^r\d+ /.test(line));
    };

    const prompt = buildPrompt({
      map: emptyMap("定例"),
      recent: [
        { id: "r10", track: "相手", start: 194, end: 196, text: "前の発言", speaker: "相手 A" },
        { id: "r11", track: "相手", start: 197, end: 198, text: "名前つき", speaker: "相手 B" },
        { id: "r12", track: "自分", start: 199, end: 200, text: "うん", speaker: "自分" },
      ],
      fresh: [
        { id: "r13", track: "相手", start: 194.9, end: 196, text: "名前つき", speaker: "相手 B" },
        { id: "r14", track: "相手", start: 200, end: 201, text: "話者なし" },
        { id: "r15", track: "自分", start: 202, end: 203, text: "自分です", speaker: "自分" },
      ],
      speakerNames: new Map([["相手 B", "田中"]]),
    });

    expect(lines(prompt, "直前の発言（処理済み・文脈用）")).toEqual([
      "r10 [03:14] 相手 A: 前の発言",
      "r11 [03:17] 相手 B（田中）: 名前つき",
      "r12 [03:19] 自分: うん",
    ]);
    expect(lines(prompt, "新しい発言")).toEqual([
      "r13 [03:14] 相手 B（田中）: 名前つき",
      "r14 [03:20] 相手: 話者なし",
      "r15 [03:22] 自分: 自分です",
    ]);
  });

  it("同じ名前を 2 つのラベルに付けても、行はラベルごとに別（相手 A（田中） と 相手 B（田中））", async () => {
    const { buildPrompt } = await import("../src/claudePrompt.ts");

    const prompt = buildPrompt({
      map: emptyMap("定例"),
      recent: [],
      fresh: [
        { id: "r1", track: "相手", start: 0, end: 1, text: "あ", speaker: "相手 A" },
        { id: "r2", track: "相手", start: 1, end: 2, text: "い", speaker: "相手 B" },
      ],
      speakerNames: new Map([["相手 A", "田中"], ["相手 B", "田中"]]),
    });

    expect(prompt.split("\n").filter((line) => /^r\d+ /.test(line))).toEqual(["r1 [00:00] 相手 A（田中）: あ", "r2 [00:01] 相手 B（田中）: い"]);
  });

  it("論点の配下を件数から除いても、その下の議題を全体・変更メッセージの一覧に残す", async () => {
    const { buildPrompt } = await import("../src/claudePrompt.ts");
    const previous = emptyMap("合成会議");
    const { map, dropped } = applyOps(previous, [
      { op: "add", ref: "t", parent: "root", kind: "議題", text: "親の議題", evidence: ["r1"] },
      { op: "add", ref: "p", parent: "t", kind: "論点", text: "論点", evidence: ["r1"] },
      { op: "add", ref: "a", parent: "p", kind: "案", text: "案", evidence: ["r1"] },
      { op: "add", ref: "child", parent: "p", kind: "議題", text: "子の議題", evidence: ["r1"] },
      { op: "add", ref: "k", parent: "child", kind: "要点", text: "子の中身", evidence: ["r1"] },
    ], new Set(["r1"]), { round: 1, at: 600 }, new Map());
    expect(dropped).toEqual([]);

    for (const sent of [undefined, previous]) {
      const prompt = buildPrompt({ map, recent: [], fresh: [] }, sent);
      const list = prompt.split("\n\n")[0]!;
      const rows = list.split("\n").filter((line) => /^ *- n\d+ /.test(line));
      expect(rows.map((line) => line.match(/^( *)- (n\d+) /)!.slice(1, 3))).toEqual([["", "n1"], ["  ", "n4"]]);
      expect(rows.map((line) => Number(line.match(/話し中 (\d+) ノード/)?.[1]))).toEqual([1, 1]);
      expect(rows[0]).toMatch(/子の議題 話し中 1・済み 0/);
    }
    expect(sdkLoad).not.toHaveBeenCalled();
  });

});
