import { describe, expect, it } from "@effect/vitest";
import { Effect, Schema } from "effect";
import {
  JsonExport,
  KINDS,
  agendaTextFromExport,
  parseAgendaText,
  exportFiles,
  embedReviewLog,
  reviewSnapshot,
  speakerNameMap,
  toDrawnix,
  toJsonExport,
  toMarkdown,
  type ExportNode,
  type Remark,
  type Snapshot,
  type SpeakerNameTable,
} from "../src/core/index.ts";
import { prepareReviewEvents } from "../src/core/review.ts";
import { KIND_COLORS } from "../src/core/drawnix.ts";
import { playBatches } from "./fixtures/batches.ts";
import { restore } from "./fixtures/restore.ts";
import { supplementLog } from "./fixtures/supplement.ts";
import { embeddedText, TEMPLATE } from "./fixtures/review.ts";

it.effect("補足を言い直したログの復元後も、JSON文字列に以前と新しい根拠の発言が残る", () => Effect.gen(function* () {
  for (const evidence of [["r1"], ["r2"]]) {
    const session = yield* restore(supplementLog("SLO", evidence));
    const text = exportFiles(yield* session.exportJson)["map.json"];
    const json = Schema.decodeUnknownSync(Schema.fromJsonString(JsonExport))(text);
    const supplement = json.root.children.find((n) => n.id === "n2")!.children.find((n) => n.id === "n4")!;
    expect(supplement.text).toBe("月間稼働率による目標");
    expect(supplement.evidence.map((r) => r.id)).toEqual(evidence[0] === "r1" ? ["r1"] : ["r1", "r2"]);
    expect(supplement.evidence.map((r) => r.text)).toEqual(evidence[0] === "r1" ? ["サービス水準を決めます"] : ["サービス水準を決めます", "月間の稼働率を使います"]);
  }
}));

const remark = (id: string, start: number, text = "発言"): Remark => ({ id, track: "相手", start, end: start + 5, text });

type NodeInit = Partial<Omit<Exclude<ExportNode, { kind: "補足" }>, "id" | "kind" | "text" | "children">> & {
  children?: ExportNode[];
};
const node = (id: string, kind: Exclude<ExportNode["kind"], "補足">, text: string, init: NodeInit = {}): ExportNode => ({
  id,
  kind,
  text,
  evidence: [],
  children: [],
  ...init,
});

const sample = (): JsonExport => ({
  root: node("root", "会議", "定例", {
    children: [
      node("n1", "議題", "採用", {
        evidence: [remark("r1", 0)],
        children: [
          node("n2", "論点", "面接は何回か", {
            pointStatus: "決定済み",
            evidence: [remark("r2", 9.8)],
            children: [
              node("n3", "決定", "2 回にする", { evidence: [remark("r3", 19.2)] }),
              node("n4", "案", "3 回", { planStatus: "却下", evidence: [remark("r4", 12)] }),
              node("n5", "案", "1 回", { planStatus: "検討中", evidence: [remark("r5", 14)] }),
            ],
          }),
          node("n6", "論点", "評価基準", { pointStatus: "未決", evidence: [remark("r6", 1830)] }),
          node("n7", "TODO", "求人票を直す", { assignee: "佐藤", due: "来週", evidence: [remark("r7", 28)] }),
        ],
      }),
      node("n8", "TODO", "日程を決める", { evidence: [remark("r8", 3725), remark("r9", 3700)] }),
    ],
  }),
});

describe("壁打ちから次の会議のアジェンダへの書き出し", () => {
  it("議題を前順に平坦化し、配下の未決の論点を --agenda の入力形式で出す", () => {
    const exp: JsonExport = {
      root: node("root", "会議", "壁打ち", {
        purpose: "導入方針を決める",
        children: [
          node("n1", "議題", "現状確認", {
            plannedMinutes: 5,
            children: [
              node("n2", "論点", "何を確認するか", {
                pointStatus: "未決",
                children: [node("n8", "論点", "誰の数値を見るか", { pointStatus: "未決" })],
              }),
              node("n3", "論点", "誰が確認するか", { pointStatus: "決定済み" }),
              node("n4", "議題", "確認の進め方", {
                children: [node("n5", "論点", "どこまで事前に読むか", { pointStatus: "未決" })],
              }),
            ],
          }),
          node("n6", "議題", "導入案の比較"),
          node("n7", "議題", "脱線メモ", { digression: true }),
        ],
      }),
    };
    const written = agendaTextFromExport(exp);
    expect(written).toEqual({
      ok: true,
      text: "目的: 導入方針を決める\n現状確認 (5分)\n  - 論点: 何を確認するか\n  - 論点: 誰の数値を見るか\n確認の進め方\n  - 論点: どこまで事前に読むか\n導入案の比較\n",
    });
    if (written.ok) {
      expect(parseAgendaText(written.text)).toEqual({
        ok: true,
        agenda: {
          purpose: "導入方針を決める",
          items: [
            { text: "現状確認", plannedMinutes: 5, points: ["何を確認するか", "誰の数値を見るか"] },
            { text: "確認の進め方", points: ["どこまで事前に読むか"] },
            { text: "導入案の比較" },
          ],
        },
      });
    }
  });

  it("pointStatus のない古い export では、決定の子がない論点を未決として出す", () => {
    const exp: JsonExport = {
      root: node("root", "会議", "壁打ち", {
        children: [node("n1", "議題", "現状確認", {
          children: [
            node("n2", "論点", "何を確認するか"),
            node("n3", "論点", "誰が確認するか", { children: [node("n4", "決定", "自分が確認する")] }),
          ],
        })],
      }),
    };
    expect(agendaTextFromExport(exp)).toEqual({
      ok: true,
      text: "目的: 壁打ち\n現状確認\n  - 論点: 何を確認するか\n",
    });
  });

  it("議題がなければ理由を返す", () => {
    expect(agendaTextFromExport({ root: node("root", "会議", "壁打ち") })).toEqual({ ok: false, reason: "マップに議題がありません" });
  });
});

describe("補足の書き出し", () => {
  const categories = ["用語", "背景", "案の違い", "理由", "前の決定とのつながり", "未確認", "認知のズレ", "推奨"] as const;

  it.effect("map.json は復元した補足の種別・両方の出どころ・添える先と根拠を保持する", () => Effect.gen(function* () {
    const session = yield* restore(supplementLog("SLO", ["r2"]));
    const raw = JSON.parse(exportFiles(yield* session.exportJson)["map.json"]);
    const json = Schema.decodeUnknownSync(JsonExport)(raw);
    expect(json.root.children.map((parent) => ({ id: parent.id, supplements: parent.children }))).toEqual([
      { id: "n1", supplements: [{ id: "n3", kind: "補足", text: "サービス水準の合意", origin: "会議の外", evidence: [{ id: "r1", track: "相手", start: 0, end: 10, text: "サービス水準を決めます" }], children: [] }] },
      { id: "n2", supplements: [{ id: "n4", kind: "補足", text: "月間稼働率による目標", origin: "会議の中", evidence: [
        { id: "r1", track: "相手", start: 0, end: 10, text: "サービス水準を決めます" },
        { id: "r2", track: "自分", start: 10, end: 20, text: "月間の稼働率を使います" },
      ], children: [] }] },
    ]);
    for (const parent of raw.root.children) for (const supplement of parent.children) expect(supplement).not.toHaveProperty("category");
  }));

  it.effect("map.html は区分を隠しても、親に無い2件の根拠を持つ確認の問いを復元する", () => Effect.gen(function* () {
    const log = supplementLog("SLO", ["r2"]).map((row) => {
      if (row.type === "diff") return { ...row, ops: row.ops.map((op) => op.op === "add" && op.ref === "a" ? { ...op, evidence: ["r1"] } : op) };
      if (row.type === "supplement" && row.op?.op === "add" && row.op.parent === "n1") {
        const { term: _term, ...withoutTerm } = row;
        return { ...withoutTerm, category: "認知のズレ" as const, op: { ...row.op, evidence: ["r1", "r2"], origin: "会議の中" as const } };
      }
      return row;
    });
    const rows = JSON.parse(embeddedText(embedReviewLog(TEMPLATE, yield* prepareReviewEvents(log))));
    expect(reviewSnapshot(rows)).toEqual(reviewSnapshot(log));
    expect(rows.filter((row: { type: string }) => row.type === "supplement").every((row: { category?: unknown }) => row.category === null)).toBe(true);
  }));

  it.effect("map.html は親に無い1件の根拠で言い直した確認の問いも復元する", () => Effect.gen(function* () {
    const log = supplementLog("SLO", ["r2"]).map((row) => {
      if (row.type === "diff") return { ...row, ops: row.ops.map((op) => op.op === "add" && op.ref === "a" ? { ...op, evidence: ["r1"] } : op) };
      if (row.type === "supplement" && row.op?.op === "add" && row.op.parent === "n1") {
        const { term: _term, ...withoutTerm } = row;
        return { ...withoutTerm, category: "認知のズレ" as const, op: { ...row.op, evidence: ["r1", "r2"], origin: "会議の中" as const } };
      }
      if (row.type === "supplement" && row.op?.op === "update") {
        const { term: _term, ...withoutTerm } = row;
        return { ...withoutTerm, category: "認知のズレ" as const, op: { ...row.op, node: "n3", evidence: ["r2"], origin: "会議の中" as const } };
      }
      return row;
    });
    const rows = JSON.parse(embeddedText(embedReviewLog(TEMPLATE, yield* prepareReviewEvents(log))));
    expect(reviewSnapshot(rows)).toEqual(reviewSnapshot(log));
  }));

  it.effect("map.html の埋め込みは追加・更新の補足を種別と出どころ付きで持ち、最後のマップに復元できる", () => Effect.gen(function* () {
    const log = supplementLog("SLO", ["r2"]);
    const rows = JSON.parse(embeddedText(embedReviewLog(TEMPLATE, yield* prepareReviewEvents(log))));
    expect(rows.filter((row: { type: string }) => row.type === "supplement").map((row: { op: unknown }) => row.op)).toMatchObject([
      { op: "add", kind: "補足", origin: "会議の外" },
      { op: "add", kind: "補足", origin: "会議の外" },
      { op: "update", kind: "補足", origin: "会議の中" },
    ]);
    expect(reviewSnapshot(rows)).toEqual(reviewSnapshot(log));
  }));

  it.effect.each(categories)("map.html は補足行の区分「%s」を出さず、元ログを保持する", (category) => Effect.gen(function* () {
    const log = supplementLog("SLO", ["r2"]).map((row) => row.type === "supplement" ? {
      ...row, category,
      ...(category === "認知のズレ" && row.op?.op === "add" ? { op: { ...row.op, evidence: ["r1", "r2"] } } : {}),
    } : row);
    const before = JSON.stringify(log);
    const rows = JSON.parse(embeddedText(embedReviewLog(TEMPLATE, yield* prepareReviewEvents(log))));
    const supplements = rows.filter((row: { type: string }) => row.type === "supplement");
    expect(supplements).toHaveLength(3);
    for (const row of supplements) expect(categories).not.toContain(row.category);
    expect(reviewSnapshot(rows)).toEqual(reviewSnapshot(log));
    expect(JSON.stringify(log)).toBe(before);
  }));

  it.effect("map.html は分類と同じ文字や引用・フェンスのある補足本文をそのまま復元する", () => Effect.gen(function* () {
    const text = '背景を説明する\n> {"category":"用語"}\n`{"category":"用語"}`\n```json\n{"category":"用語"}\n```\n~~~json\n{"category":"用語"}\n~~~\n```json\n{"category":"用語"}';
    const log = supplementLog("SLO", ["r2"]).map((row) => row.type === "supplement" && row.op !== null && row.op.op !== "delete" ? { ...row, op: { ...row.op, text } } : row);
    const rows = JSON.parse(embeddedText(embedReviewLog(TEMPLATE, yield* prepareReviewEvents(log))));
    const supplements = reviewSnapshot(rows).nodes.filter((n) => n.kind === "補足");
    expect(supplements).toHaveLength(2);
    expect(supplements.map((n) => n.text)).toEqual([text, text]);
  }));

  it.effect("補足行のない map.html は埋め込みの出来事と復元結果を変えない", () => Effect.gen(function* () {
    const log = supplementLog("SLO", ["r2"]).filter((row) => row.type !== "supplement");
    const rows = JSON.parse(embeddedText(embedReviewLog(TEMPLATE, yield* prepareReviewEvents(log))));
    expect(rows).toEqual(log);
    expect(reviewSnapshot(rows)).toEqual(reviewSnapshot(log));
  }));

  it.effect("map.html は補足の削除と操作なしの行を復元でき、本文や出どころを捏造しない", () => Effect.gen(function* () {
    const log = [
      ...supplementLog("SLO", ["r2"]),
      { type: "supplement", op: { op: "delete", node: "n3" }, category: null, ms: 1, reflectedAt: 31 },
      { type: "supplement", op: null, category: null, ms: 1, reflectedAt: 32 },
    ];
    const rows = JSON.parse(embeddedText(embedReviewLog(TEMPLATE, yield* prepareReviewEvents(log))));
    expect(rows.slice(-2).map((row: { op: unknown }) => row.op)).toEqual([{ op: "delete", node: "n3" }, null]);
    expect(reviewSnapshot(rows).nodes.filter((n) => n.kind === "補足")).toMatchObject([{ id: "n4", origin: "会議の中" }]);
  }));

  it.effect("map.drawnix は補足の data に種別と両方の出どころを持ち、添える先と表示文を保つ", () => Effect.gen(function* () {
    const session = yield* restore(supplementLog("SLO", ["r2"]));
    const file = JSON.parse(exportFiles(yield* session.exportJson)["map.drawnix"]);
    const parents = file.elements[0].children;
    expect(parents.map((parent: { id: string }) => parent.id)).toEqual(["n1", "n2"]);
    for (const [index, origin, text] of [[0, "会議の外", "サービス水準の合意"], [1, "会議の中", "月間稼働率による目標"]] as const) {
      const supplement = parents[index].children[0];
      expect(supplement.data).toMatchObject({ kind: "補足", origin });
      expect(supplement.data.topic.children.map((piece: { text: string }) => piece.text).join("")).toBe(`${text}（${origin}）`);
      expect(supplement.data).not.toHaveProperty("category");
      expect(parents[index].data).not.toHaveProperty("origin");
      expect(parents[index].data).not.toHaveProperty("kind");
    }
  }));

  const withSupplements = (): JsonExport => {
    const attach = (n: ExportNode): ExportNode => ({
      ...n,
      children: [...n.children.map(attach), ...(["n2", "n3", "n6", "n7"].includes(n.id) ? [{
        id: `s-${n.id}`, kind: "補足", origin: n.id === "n3" ? "会議の中" : "会議の外", text: `${n.text}の補足`, evidence: n.evidence, children: [],
      } satisfies ExportNode] : [])],
    });
    return { root: attach(sample().root) };
  };

  it.each([
    ["決定", "- 面接は何回か → 2 回にする（00:19）", ["面接は何回かの補足（会議の外）（00:09）", "2 回にするの補足（会議の中）（00:19）"]],
    ["TODO", "- 求人票を直す（担当：佐藤・期限：来週）（00:28）", ["求人票を直すの補足（会議の外）（00:28）"]],
    ["未決の論点", "- 評価基準（30:30）", ["評価基準の補足（会議の外）（30:30）"]],
  ] as const)("Markdown の%s一覧では掲載した添付先の直下に出どころ付きの補足を添える", (heading, parent, supplements) => {
    const md = exportFiles(withSupplements())["map.md"];
    const section = md.split(`## ${heading}\n`)[1]!.split("\n## ")[0]!;
    const lines = section.trim().split("\n");
    const at = lines.indexOf(parent);
    expect(at).toBeGreaterThanOrEqual(0);
    expect(lines.slice(at + 1, at + 1 + supplements.length).map((line) => line.trim()).sort()).toEqual(supplements.map((text) => `- ${text}`).sort());
    for (const text of supplements) expect(lines).not.toContain(`- ${text}`);
  });

  it("Markdown のアウトラインでは補足を添付先の子として載せ、外の知識を見分けられる", () => {
    const outline = exportFiles(withSupplements())["map.md"].split("## アウトライン\n")[1]!;
    expect(outline).toContain("    - → 決定：2 回にする（00:19）\n      - 2 回にするの補足（会議の中）（00:19）");
    expect(outline).toContain("  - 評価基準（未決）（30:30）\n    - 評価基準の補足（会議の外）（30:30）");
    expect(outline).toContain("  - 求人票を直す（担当：佐藤・期限：来週）（00:28）\n    - 求人票を直すの補足（会議の外）（00:28）");
  });
});

describe("map.md（toMarkdown）", () => {
  it("冒頭に 3 つの一覧、その後にアウトラインを置く。根拠は最も早い時刻 1 つだけ", () => {
    expect(toMarkdown(sample()).trimEnd()).toBe(
      [
        "# 定例",
        "",
        "## 決定",
        "- 面接は何回か → 2 回にする（00:19）",
        "",
        "## TODO",
        "- 求人票を直す（担当：佐藤・期限：来週）（00:28）",
        "- 日程を決める（61:40）",
        "",
        "## 未決の論点",
        "- 評価基準（30:30）",
        "",
        "## アウトライン",
        "- 採用（00:00）",
        "  - 面接は何回か（00:09）",
        "    - → 決定：2 回にする（00:19）",
        "    - ~~3 回~~（00:12）",
        "    - 1 回（00:14）",
        "  - 評価基準（未決）（30:30）",
        "  - 求人票を直す（担当：佐藤・期限：来週）（00:28）",
        "- 日程を決める（61:40）",
      ].join("\n"),
    );
  });

  it("検討中の案には印を付けず、却下だけを取り消し線にする。決定済みの論点に（未決）は付かない", () => {
    const lines = toMarkdown(sample()).split("\n");
    expect(lines).toContain("    - 1 回（00:14）");
    expect(lines).toContain("    - ~~3 回~~（00:12）");
    expect(lines).toContain("  - 面接は何回か（00:09）");
    expect(lines.filter((l) => l.includes("（未決）"))).toEqual(["  - 評価基準（未決）（30:30）"]);
  });

  it("項目のない一覧は「なし」と書く", () => {
    const md = toMarkdown({ root: node("root", "会議", "定例", { children: [node("n1", "議題", "採用", { evidence: [remark("r1", 0)] })] }) });
    expect(md).toContain("## 決定\n- なし");
    expect(md).toContain("## TODO\n- なし");
    expect(md).toContain("## 未決の論点\n- なし");
    expect(md).toContain("## アウトライン\n- 採用（00:00）");
  });

  it("担当者だけ・期限だけの TODO は、あるものだけを出す", () => {
    const md = toMarkdown({
      root: node("root", "会議", "定例", {
        children: [
          node("n1", "TODO", "A", { assignee: "佐藤", evidence: [remark("r1", 1)] }),
          node("n2", "TODO", "B", { due: "来週", evidence: [remark("r2", 2)] }),
        ],
      }),
    });
    expect(md).toContain("- A（担当：佐藤）（00:01）");
    expect(md).toContain("- B（期限：来週）（00:02）");
  });
});

describe("map.drawnix（toDrawnix）", () => {
  const texts = (el: { data: { topic: { children: { text: string }[] } }; children?: unknown[] }): unknown => ({
    text: el.data.topic.children[0]!.text,
    children: (el.children ?? []).map((c) => texts(c as typeof el)),
  });
  const expected = (n: ExportNode): unknown => ({ text: n.text, children: n.children.map(expected) });

  it("Drawnix の読み込み条件（type・elements が配列・viewport がオブジェクト）を満たす", () => {
    const file = toDrawnix(sample());
    expect(file.type).toBe("drawnix");
    expect(file.version).toBe(1);
    expect(file.source).toBe("web");
    expect(Array.isArray(file.elements)).toBe(true);
    expect(typeof file.viewport).toBe("object");
    expect(file.viewport).not.toBeNull();
  });

  it("mindmap 要素 1 つに、マップの木が children の入れ子と data.topic で一致する", () => {
    const file = toDrawnix(sample());
    expect(file.elements).toHaveLength(1);
    expect(file.elements[0]).toMatchObject({ type: "mindmap" });
    expect(texts(file.elements[0] as never)).toEqual(expected(sample().root));
  });

  it("種別ごとの色を fill / strokeColor / branchColor で付け、同じ種別は同じ色、違う種別は違う塗りになる", () => {
    expect(Object.keys(KIND_COLORS).sort()).toEqual([...KINDS].sort());
    type El = { id: string; fill?: string; strokeColor?: string; branchColor?: string; children?: El[] };
    const flat = (e: El): El[] => [e, ...(e.children ?? []).flatMap(flat)];
    const all = flat(toDrawnix(sample()).elements[0] as El);
    const byId = new Map(all.map((e) => [e.id, e]));
    const fills = new Map<string, string>();
    for (const [id, kind] of [["n1", "議題"], ["n2", "論点"], ["n3", "決定"], ["n4", "案"], ["n6", "論点"], ["n7", "TODO"]] as const) {
      const e = byId.get(id)!;
      expect(e.fill, id).toEqual(expect.any(String));
      expect(e.strokeColor, id).toEqual(expect.any(String));
      expect(e.branchColor, id).toBe(e.strokeColor);
      const prev = fills.get(kind);
      if (prev) expect(e.fill).toBe(prev);
      fills.set(kind, e.fill!);
    }
    expect(new Set(fills.values()).size).toBe(fills.size);
    expect(byId.get("n2")!.fill).toBe(byId.get("n6")!.fill);
  });

  it("根拠・状態を出力に含めない", () => {
    const json = JSON.stringify(toDrawnix(sample()));
    expect(json).not.toContain("evidence");
    expect(json).not.toContain("発言");
  });
});

describe("exportFiles と map.json", () => {
  it("3 つのファイルを、同じ JsonExport から作る。map.json は export --format json と同じ文字列", () => {
    const exp = sample();
    const files = exportFiles(exp);
    expect(Object.keys(files).sort()).toEqual(["map.drawnix", "map.json", "map.md"]);
    expect(files["map.json"]).toBe(JSON.stringify(exp, null, 2));
    expect(files["map.md"]).toBe(toMarkdown(exp));
    expect(JSON.parse(files["map.drawnix"])).toEqual(JSON.parse(JSON.stringify(toDrawnix(exp))));
  });

  it.effect("map.json はノードの木と根拠の発言（本文・トラック・時刻）を持ち、決定や TODO の一覧は持たない", () =>
    Effect.gen(function* () {
      const r1 = remark("r1", 3, "採用の話をします");
      const r2 = remark("r2", 7, "面接は何回にしますか");
      const { session } = yield* playBatches(
        [[r1], [r2]],
        [
          [{ op: "add", ref: "t1", parent: "root", kind: "議題", text: "採用", evidence: ["r1"] }],
          [{ op: "add", ref: "t2", parent: "n1", kind: "論点", text: "面接は何回か", evidence: ["r2"] }],
        ],
      );
      const json = JSON.parse(exportFiles(yield* session.exportJson)["map.json"]);
      expect(Object.keys(json)).toEqual(["root"]);
      expect(json.root.children[0]).toMatchObject({
        kind: "議題",
        text: "採用",
        evidence: [{ id: "r1", track: "相手", start: 3, end: 8, text: "採用の話をします" }],
        children: [{ kind: "論点", pointStatus: "未決", evidence: [{ id: "r2", start: 7, text: "面接は何回にしますか" }] }],
      });
    }));
});

describe("種別「要点」の書き出し", () => {
  const shared = (): JsonExport => ({
    root: node("root", "会議", "共有会", {
      children: [
        node("n1", "議題", "ふりかえり", {
          evidence: [remark("r1", 0)],
          children: [node("n2", "要点", "毎週 15 分で回している", { evidence: [remark("r2", 75)] })],
        }),
      ],
    }),
  });

  it("map.md のアウトラインに、要点の本文と時刻が議題の下の項目として出る。決定・TODO・未決の論点の一覧には入らない", () => {
    const md = toMarkdown(shared());

    expect(md).toContain("## アウトライン\n- ふりかえり（00:00）\n  - 毎週 15 分で回している（01:15）");
    expect(md).toContain("## 決定\n- なし");
    expect(md).toContain("## TODO\n- なし");
    expect(md).toContain("## 未決の論点\n- なし");
  });

  it("map.drawnix で、要点は色を持ち、ほかのどの種別とも違う塗りと枠になる", () => {
    type El = { id: string; fill?: string; strokeColor?: string; branchColor?: string; children?: El[] };
    const flat = (e: El): El[] => [e, ...(e.children ?? []).flatMap(flat)];
    const byId = new Map(flat(toDrawnix(shared()).elements[0] as El).map((e) => [e.id, e]));
    const point = byId.get("n2")!;

    expect(point.fill).toEqual(expect.any(String));
    expect(point.strokeColor).toEqual(expect.any(String));
    expect(point.branchColor).toBe(point.strokeColor);
    const others = Object.entries(KIND_COLORS).filter(([k]) => k !== "要点").map(([, c]) => c);
    expect(others).toHaveLength(KINDS.length - 1);
    for (const c of others) {
      expect(c.fill).not.toBe(point.fill);
      expect(c.stroke).not.toBe(point.strokeColor);
    }
  });
});

describe("話者の書き出し: map.md", () => {
  const withNames = (children: ExportNode[], speakerNames?: Record<string, string>): JsonExport => ({
    root: node("root", "会議", "定例", { children }),
    ...(speakerNames ? { speakerNames } : {}),
  });
  const at = (sec: number) => [remark("r", sec)];
  const mdLines = (exp: JsonExport) => toMarkdown(exp).split("\n");
  const section = (exp: JsonExport, heading: string) => {
    const lines = mdLines(exp);
    const from = lines.indexOf(heading) + 1;
    const rest = lines.slice(from);
    const end = rest.findIndex((l) => l.startsWith("## "));
    return (end === -1 ? rest : rest.slice(0, end)).filter((l) => l !== "");
  };

  describe("案の出した人", () => {
    it("名前があれば「- 本文 — 名前（mm:ss）」で、アウトラインに出る", () => {
      const exp = withNames([node("p", "案", "1 回", { proposer: "相手 A", evidence: at(14) })], { "相手 A": "田中" });
      expect(section(exp, "## アウトライン")).toEqual(["- 1 回 — 田中（00:14）"]);
    });
    it("名前が無ければラベル（相手 A）で出す", () => {
      const exp = withNames([node("p", "案", "1 回", { proposer: "相手 A", evidence: at(14) })]);
      expect(section(exp, "## アウトライン")).toEqual(["- 1 回 — 相手 A（00:14）"]);
    });
    it("名前の表に別のラベルしか無ければ、その案はラベルのまま", () => {
      const exp = withNames([node("p", "案", "1 回", { proposer: "相手 A", evidence: at(14) })], { "相手 B": "田中" });
      expect(section(exp, "## アウトライン")).toEqual(["- 1 回 — 相手 A（00:14）"]);
    });
    it("自分は「自分」のまま", () => {
      const exp = withNames([node("p", "案", "1 回", { proposer: "自分", evidence: at(14) })], { "相手 A": "田中" });
      expect(section(exp, "## アウトライン")).toEqual(["- 1 回 — 自分（00:14）"]);
    });
    it("出した人のいない案・話者なしの相手（相手）の案は、本文だけで何も足さない", () => {
      const exp = withNames([
        node("p1", "案", "出した人なし", { evidence: at(1) }),
        node("p2", "案", "相手のみ", { proposer: "相手", evidence: at(2) }),
      ], { "相手 A": "田中" });
      expect(section(exp, "## アウトライン")).toEqual(["- 出した人なし（00:01）", "- 相手のみ（00:02）"]);
    });
    it("却下の案は、取り消し線を本文だけに掛け、人の欄は線の外に出す", () => {
      const exp = withNames([node("p", "案", "3 回", { planStatus: "却下", proposer: "相手 A", evidence: at(12) })], { "相手 A": "田中" });
      expect(section(exp, "## アウトライン")).toEqual(["- ~~3 回~~ — 田中（00:12）"]);
    });
  });

  describe("TODO の担当", () => {
    const todo = (init: NodeInit) => node("t", "TODO", "資料を送る", { evidence: at(190), ...init });

    it("担当の話者に名前があれば、「担当：」欄に名前と期限が入る。冒頭の一覧とアウトラインで同じ書き方", () => {
      const exp = withNames([todo({ assigneeSpeaker: "相手 B", due: "10/15" })], { "相手 B": "田中" });
      const line = "- 資料を送る（担当：田中・期限：10/15）（03:10）";
      expect(section(exp, "## TODO")).toEqual([line]);
      expect(section(exp, "## アウトライン")).toEqual([line]);
    });
    it("名前が無ければラベル（相手 B）で、同じ「担当：」欄に出す", () => {
      const exp = withNames([todo({ assigneeSpeaker: "相手 B", due: "10/15" })]);
      const line = "- 資料を送る（担当：相手 B・期限：10/15）（03:10）";
      expect(section(exp, "## TODO")).toEqual([line]);
      expect(section(exp, "## アウトライン")).toEqual([line]);
    });
    it("自分は「自分」のまま", () => {
      const exp = withNames([todo({ assigneeSpeaker: "自分", due: "10/15" })], { "相手 B": "田中" });
      const line = "- 資料を送る（担当：自分・期限：10/15）（03:10）";
      expect(section(exp, "## TODO")).toEqual([line]);
      expect(section(exp, "## アウトライン")).toEqual([line]);
    });
    it("担当の話者だけ（期限なし）なら「担当：」だけ", () => {
      const exp = withNames([todo({ assigneeSpeaker: "相手 B" })], { "相手 B": "田中" });
      expect(section(exp, "## TODO")).toEqual(["- 資料を送る（担当：田中）（03:10）"]);
    });
    it("担当の人がいない TODO は、期限だけ（担当：の欄を作らない）", () => {
      const exp = withNames([todo({ due: "10/15" })], { "相手 B": "田中" });
      expect(section(exp, "## TODO")).toEqual(["- 資料を送る（期限：10/15）（03:10）"]);
    });
    it("担当の話者が話者なしの相手（相手）なら担当者としては出さない", () => {
      const exp = withNames([todo({ assigneeSpeaker: "相手", due: "10/15" })]);
      expect(section(exp, "## TODO")).toEqual(["- 資料を送る（期限：10/15）（03:10）"]);
    });
    it("会話に出た名前（assignee）は、担当の話者より優先する", () => {
      const exp = withNames([todo({ assignee: "高橋", assigneeSpeaker: "相手 B", due: "10/15" })], { "相手 B": "田中" });
      expect(section(exp, "## TODO")).toEqual(["- 資料を送る（担当：高橋・期限：10/15）（03:10）"]);
    });
    it("完了した TODO は、担当と期限の前に完了を出す", () => {
      const exp = withNames([todo({ todoStatus: "完了", assignee: "高橋", due: "10/15" })]);
      expect(section(exp, "## TODO")).toEqual(["- 資料を送る（完了・担当：高橋・期限：10/15）（03:10）"]);
    });
  });

  it("決定・論点には人の欄を足さない（出した人・担当の話者を持っていても）", () => {
    const exp = withNames([
      node("d", "決定", "2 回にする", { proposer: "相手 A", assigneeSpeaker: "相手 A", evidence: at(5) }),
    ], { "相手 A": "田中" });
    expect(section(exp, "## 決定")).toEqual(["- 定例 → 2 回にする（00:05）"]);
    expect(section(exp, "## アウトライン")).toEqual(["- → 決定：2 回にする（00:05）"]);
  });
});

describe("話者の書き出し: map.drawnix", () => {
  type Piece = { text: string; color?: string };
  type El = { id: string; data: { topic: { children: Piece[] } }; children: El[] };
  const pieces = (exp: JsonExport, id: string): Piece[] => {
    const find = (e: El): El | undefined => (e.id === id ? e : e.children.map(find).find(Boolean));
    return find(toDrawnix(exp).elements[0] as unknown as El)!.data.topic.children;
  };
  const spoken = (children: ExportNode[], speakerNames?: Record<string, string>): JsonExport => ({
    root: node("root", "会議", "定例", {
      evidence: [{ ...remark("r0", 0), speaker: "相手 A" }],
      children,
    }),
    ...(speakerNames ? { speakerNames } : {}),
  });
  const GRAY = "#6b7280";

  it("案は、本文の後ろに薄い文字の「 — 名前」を別の片として足す（本文の片に連結しない）", () => {
    const exp = spoken([node("p", "案", "1 回", { proposer: "相手 A" })], { "相手 A": "田中" });
    expect(pieces(exp, "p")).toEqual([{ text: "1 回" }, { text: " — 田中", color: GRAY }]);
  });
  it("案の名前が無ければラベルで出す", () => {
    expect(pieces(spoken([node("p", "案", "1 回", { proposer: "相手 A" })]), "p")).toEqual([{ text: "1 回" }, { text: " — 相手 A", color: GRAY }]);
  });
  it("TODO は、本文の後ろに薄い文字の「 → 担当者 · 期限」を足す", () => {
    const exp = spoken([node("t", "TODO", "資料を送る", { assigneeSpeaker: "相手 B", due: "10/15" })], { "相手 B": "田中" });
    expect(pieces(exp, "t")).toEqual([{ text: "資料を送る" }, { text: " → 田中 · 10/15", color: GRAY }]);
  });
  it("出した人のいない案・話者なしの相手の案は本文の 1 片だけ", () => {
    const exp = spoken([node("p1", "案", "出した人なし"), node("p2", "案", "相手のみ", { proposer: "相手" })]);
    expect(pieces(exp, "p1")).toEqual([{ text: "出した人なし" }]);
    expect(pieces(exp, "p2")).toEqual([{ text: "相手のみ" }]);
  });
  it("案と TODO 以外の種別には人を足さない", () => {
    const exp = spoken([node("d", "決定", "2 回", { proposer: "相手 A", assigneeSpeaker: "相手 A", due: "来週" }), node("i", "論点", "何回", { proposer: "相手 A" })]);
    expect(pieces(exp, "d")).toEqual([{ text: "2 回" }]);
    expect(pieces(exp, "i")).toEqual([{ text: "何回" }]);
  });
  it("話者を持たない古いセッション（話者のある根拠の発言が無い）は、担当者・期限のある TODO も今までどおり本文の 1 片だけ", () => {
    const exp = sample();
    expect(pieces(exp, "n7")).toEqual([{ text: "求人票を直す" }]);
    expect(pieces(exp, "n4")).toEqual([{ text: "3 回" }]);
    expect(JSON.stringify(toDrawnix(exp))).not.toContain("color");
  });
  describe("根拠の発言に話者が無くても、ノードに「自分」があれば人を出す", () => {
    const noSpeaker = (children: ExportNode[]): JsonExport => ({ root: node("root", "会議", "定例", { children }) });
    it("案の出した人が「自分」", () => {
      expect(pieces(noSpeaker([node("p", "案", "1 回", { proposer: "自分" })]), "p")).toEqual([{ text: "1 回" }, { text: " — 自分", color: GRAY }]);
    });
    it("TODO の担当の話者が「自分」（期限つき）", () => {
      expect(pieces(noSpeaker([node("t", "TODO", "資料を送る", { assigneeSpeaker: "自分", due: "10/15" })]), "t")).toEqual([
        { text: "資料を送る" },
        { text: " → 自分 · 10/15", color: GRAY },
      ]);
    });
    it("案の出した人が「相手」だけなら人の印にならず、TODO の担当者・期限も出ない", () => {
      const exp = noSpeaker([node("p", "案", "1 回", { proposer: "相手" }), node("t", "TODO", "資料を送る", { assignee: "佐藤", due: "来週" })]);
      expect(pieces(exp, "p")).toEqual([{ text: "1 回" }]);
      expect(pieces(exp, "t")).toEqual([{ text: "資料を送る" }]);
    });
  });
});

describe("話者の書き出し: map.json（toJsonExport）", () => {
  const rem = (id: string, speaker?: string): Remark => ({ id, track: "相手", start: 1, end: 2, text: "発言", ...(speaker ? { speaker } : {}) });
  const snapshot = (): Snapshot => ({
    nodes: [
      { id: "root", parent: null, kind: "会議", text: "定例", evidence: [] },
      { id: "n1", parent: "root", kind: "案", text: "1 回", evidence: ["r1"], proposer: "相手 B" },
      { id: "n2", parent: "root", kind: "TODO", text: "資料を送る", evidence: ["r2"], assigneeSpeaker: "相手 B", due: "10/15" },
    ],
    round: 1,
    changes: [],
    remarks: [rem("r1", "相手 B"), rem("r2", "自分")],
  });
  const json = (exp: JsonExport) => JSON.parse(exportFiles(exp)["map.json"]);

  it("案の出した人・TODO の担当の話者・根拠の発言の話者は、名前に置き換えずラベルのまま載る", () => {
    const out = json(toJsonExport(snapshot(), snapshot().remarks, new Map([["相手 B", "田中"]])));
    const [plan, todo] = out.root.children;
    expect(plan).toMatchObject({ proposer: "相手 B", evidence: [{ id: "r1", speaker: "相手 B" }] });
    expect(todo).toMatchObject({ assigneeSpeaker: "相手 B", due: "10/15", evidence: [{ id: "r2", speaker: "自分" }] });
    expect(JSON.stringify(out.root)).not.toContain("田中");
  });
  it("ラベルと名前の対応表を、ルートの speakerNames に 1 つだけ載せる", () => {
    const out = json(toJsonExport(snapshot(), snapshot().remarks, new Map([["相手 B", "田中"], ["相手 A", "佐藤"]])));
    expect(out.speakerNames).toEqual({ "相手 B": "田中", "相手 A": "佐藤" });
    expect(Object.keys(out).sort()).toEqual(["root", "speakerNames"]);
    expect(JSON.stringify(out).match(/speakerNames/g)).toHaveLength(1);
  });
  it("名前が無い（表が空・渡さない）ときは speakerNames のキーごと出さない", () => {
    expect(Object.keys(json(toJsonExport(snapshot(), snapshot().remarks)))).toEqual(["root"]);
    expect(Object.keys(json(toJsonExport(snapshot(), snapshot().remarks, new Map())))).toEqual(["root"]);
  });
  it("書き出した JSON は JsonExport の Schema で読み戻せ、人の欄と対応表を保つ", () => {
    const exp = toJsonExport(snapshot(), snapshot().remarks, new Map([["相手 B", "田中"]]));
    const decoded = Schema.decodeUnknownSync(JsonExport)(JSON.parse(exportFiles(exp)["map.json"]));
    expect(decoded).toEqual(exp);
    expect(decoded.speakerNames).toEqual({ "相手 B": "田中" });
  });
  it("名前を渡すと map.md にも同じ表が使われ、渡さなければラベルで出る（JsonExport 1 つから 3 形式に届く）", () => {
    const named = exportFiles(toJsonExport(snapshot(), snapshot().remarks, new Map([["相手 B", "田中"]])));
    expect(named["map.md"]).toContain("- 1 回 — 田中（00:01）");
    expect(named["map.md"]).toContain("- 資料を送る（担当：田中・期限：10/15）（00:01）");
    expect(named["map.drawnix"]).toContain(" — 田中");
    const unnamed = exportFiles(toJsonExport(snapshot(), snapshot().remarks));
    expect(unnamed["map.md"]).toContain("- 1 回 — 相手 B（00:01）");
  });
  it("話者を持たない古い入力の map.json は、人の欄も speakerNames も出さない", () => {
    const old: Snapshot = {
      nodes: [{ id: "root", parent: null, kind: "会議", text: "定例", evidence: [] }, { id: "n1", parent: "root", kind: "案", text: "1 回", evidence: ["r1"] }],
      round: 1,
      changes: [],
      remarks: [rem("r1")],
    };
    const text = exportFiles(toJsonExport(old, old.remarks))["map.json"];
    expect(text).not.toContain("proposer");
    expect(text).not.toContain("assigneeSpeaker");
    expect(text).not.toContain("speaker");
  });
});

describe("speakerNameMap（名前の表 → ラベルと名前の Map）", () => {
  it("ラベル → 名前だけを取り出す（出どころは落とす）", () => {
    const table: SpeakerNameTable = new Map([["相手 A", { name: "佐藤", source: "推定" }], ["相手 B", { name: "田中", source: "手入力" }]]);
    expect([...speakerNameMap(table)]).toEqual([["相手 A", "佐藤"], ["相手 B", "田中"]]);
  });
  it("空の表は空の Map", () => expect(speakerNameMap(new Map()).size).toBe(0));
});
