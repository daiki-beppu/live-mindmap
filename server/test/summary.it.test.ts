import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "@effect/vitest";
import { ConfigProvider, Effect, Layer, Schema } from "effect";
import { MeetingSummary, type LogEvent, type MeetingSummaryAsk, type MeetingSummaryTopic, type MeetingSummaryVisualAsk, type Snapshot } from "../src/core/index.ts";
import { mergeSummaryPatch, sparseSummaryConfig, summaryDefaultsFrom } from "../src/summaryConfig.ts";
import { normalizeMeetingSummaryOutput, SUMMARY_APPLE_JSON_SCHEMA, SUMMARY_JSON_SCHEMA, summaryPrompt } from "../src/summaryPrompt.ts";
import { renderMeetingSummarySvg } from "../src/summarySvg.ts";
import { sanitizeSummarySvg } from "../src/summarySvgSanitize.ts";
import { inspectSummarySvg, summarySvgFactProblems } from "../src/summarySvgFacts.ts";
import { writeExportsAndCapture } from "../src/sessionFiles.ts";
import { fakeExportServices } from "./fixtures/exportServices.ts";

const item = (text: string) => ({ text, detail: null, at: null, assignee: null, due: null });
const topic = (overrides: Partial<MeetingSummaryTopic> = {}): MeetingSummaryTopic => ({
  title: "議題",
  digression: false,
  decisions: [item("決める")],
  todos: [item("やる")],
  unresolved: [item("残す")],
  issues: [item("心配")],
  notes: [item("背景")],
  ...overrides,
});
const summary = (topics: MeetingSummaryTopic[] = [topic()]): MeetingSummary => ({ headline: "全体の結論", omitted: null, topics });

describe("会議の要約", () => {
  it("MeetingSummary は nullable な項目を受け、余分なキーを弾く", () => {
    expect(Schema.decodeUnknownSync(MeetingSummary)(summary())).toMatchObject({ headline: "全体の結論" });
    expect(() => Schema.decodeUnknownSync(MeetingSummary, { onExcessProperty: "error" })({ ...summary(), extra: true })).toThrow();
  });

  it("Apple 向け JSON schema は数値の上下限と null 型を外し、省略分を decode 前に null へ戻す", () => {
    const wire = JSON.stringify(SUMMARY_APPLE_JSON_SCHEMA);
    expect(JSON.stringify(SUMMARY_JSON_SCHEMA)).toContain("minimum");
    expect(wire).not.toContain("minimum");
    expect(wire).not.toContain("maximum");
    expect(wire).not.toContain('"null"');
    expect(wire).toContain("maxLength");
    const itemSchema = (SUMMARY_APPLE_JSON_SCHEMA as {
      properties: { topics: { items: { properties: { decisions: { items: { required?: readonly string[] } } } } } };
    }).properties.topics.items.properties.decisions.items;
    expect(itemSchema.required).toEqual(["text"]);

    const sparse = JSON.parse(JSON.stringify(summary()));
    delete sparse.headline;
    delete sparse.omitted;
    for (const key of ["decisions", "todos", "unresolved", "issues", "notes"]) for (const output of sparse.topics[0][key]) {
      delete output.detail;
      delete output.at;
      delete output.assignee;
      delete output.due;
    }
    expect(Schema.decodeUnknownSync(MeetingSummary)(normalizeMeetingSummaryOutput(sparse))).toMatchObject({ headline: null, omitted: null });
  });

  it("normalizeMeetingSummaryOutput は配列を object として扱わない", () => {
    const output: unknown[] = [];
    expect(normalizeMeetingSummaryOutput(output)).toBe(output);
    expect(Object.keys(output)).toEqual([]);

    const item: unknown[] = [];
    normalizeMeetingSummaryOutput({ topics: [{ decisions: [item] }] });
    expect(Object.keys(item)).toEqual([]);
  });

  it("描画は XML を逃がし、brief と alerts では背景欄を出さない", () => {
    const input = summary([topic({ title: "<議題&>", notes: [item("背景は出ない")] })]);
    for (const style of ["brief", "alerts"] as const) {
      const svg = renderMeetingSummarySvg({ summary: input, title: "<会議&>", style });
      expect(svg).toContain("&lt;会議&amp;&gt;");
      expect(svg).toContain("&lt;議題&amp;&gt;");
      expect(svg).not.toContain("背景は出ない");
      expect(svg).toMatch(/^<svg[\s\S]*<\/svg>$/);
    }
    expect(renderMeetingSummarySvg({ summary: input, title: "会議", style: "detail" })).toContain("背景は出ない");

    const notesOnly = summary([topic({ decisions: [], todos: [], unresolved: [], issues: [], notes: [item("背景だけ")] })]);
    expect(renderMeetingSummarySvg({ summary: notesOnly, title: "会議", style: "brief" })).toContain("要約できる議題はありませんでした");
    expect(renderMeetingSummarySvg({ summary: notesOnly, title: "会議", style: "detail" })).toContain("背景だけ");
  });

  it("alerts では課題をやることより先に置く", () => {
    const svg = renderMeetingSummarySvg({ summary: summary(), title: "会議", style: "alerts" });
    expect(svg.indexOf("課題・気がかり")).toBeLessThan(svg.indexOf("やること"));
    expect(svg.indexOf("やること")).toBeLessThan(svg.indexOf("決まったこと"));
  });

  it("プロンプトは注文を 500 字に切り、根拠とその前後の発言を話者名付きで入れる", () => {
    const snapshot: Snapshot = {
      nodes: [
        { id: "root", parent: null, kind: "会議", text: "定例", evidence: [] },
        { id: "n1", parent: "root", kind: "議題", text: "採用", evidence: ["r1"] },
      ],
      round: 1,
      changes: [],
      remarks: [
        { id: "r1", track: "相手", speaker: "相手 A", start: 0, end: 3, text: "採用を決めます" },
        { id: "r2", track: "相手", speaker: "相手 A", start: 4, end: 6, text: "引用されていない" },
      ],
    };
    const contextRemarks = [
      { id: "before", track: "相手" as const, speaker: "相手 A", start: 0, end: 1, text: "佐藤が引き受けます" },
      ...snapshot.remarks,
      { id: "mid1", track: "相手" as const, speaker: "相手 A", start: 7, end: 8, text: "近い発言1" },
      { id: "mid2", track: "相手" as const, speaker: "相手 A", start: 9, end: 10, text: "近い発言2" },
      { id: "far", track: "相手" as const, speaker: "相手 A", start: 30, end: 31, text: "ずっと離れた発言" },
    ];
    const prompt = summaryPrompt({ style: "detail", note: `頭${"あ".repeat(600)}`, snapshot, contextRemarks, speakerNames: new Map([["相手 A", "佐藤"]]) });
    expect(prompt).toContain("# 利用者の注文");
    expect(prompt).toContain(`頭${"あ".repeat(499)}`);
    expect(prompt).not.toContain(`頭${"あ".repeat(500)}`);
    expect(prompt).toContain("r1 [00:00] 佐藤: 採用を決めます");
    expect(prompt).toContain("# 根拠の発言の前後");
    expect(prompt).toContain("佐藤が引き受けます");
    expect(prompt).toContain("引用されていない");
    expect(prompt).not.toContain("ずっと離れた発言");
    expect(prompt).toContain("重要な議題は 8 件まで");
  });


  it("AI の SVG は script・外部読み込み・イベント属性を持つ出力を使わず、安全な SVG だけ残す", () => {
    const safe = sanitizeSummarySvg(`<svg xmlns="http://www.w3.org/2000/svg" width="1600" height="900"><text x="10" y="30">読める&amp;安全</text></svg>`);
    expect(safe).toContain("読める&amp;安全");
    expect(safe).toContain("xmlns=\"http://www.w3.org/2000/svg\"");
    for (const unsafe of [
      `<svg width="1600" height="900"><script>alert(1)</script></svg>`,
      `<svg width="1600" height="900"><foreignObject><div xmlns="http://www.w3.org/1999/xhtml">x</div></foreignObject></svg>`,
      `<svg width="1600" height="900"><text onclick="alert(1)">x</text></svg>`,
      `<svg width="1600" height="900"><image href="https://example.invalid/x.png"/></svg>`,
      `<svg width="1600" height="900"><text fill="url(https://example.invalid/x)">x</text></svg>`,
      `<svg width="1600" height="900"><text>&#0;</text></svg>`,
      `<svg width="1600" height="900"><text fill="url(//example.invalid/x">x</text></svg>`,
      `<!DOCTYPE svg><svg width="1600" height="900"><text>x</text></svg>`,
    ]) {
      expect(sanitizeSummarySvg(unsafe)).toBeUndefined();
    }
  });

  it("AI の SVG に facts に無い担当・期限・時刻があることを検出する", () => {
    const facts = summary([topic({ todos: [{ ...item("直す"), at: 754, assignee: "佐藤", due: "明日" }] })]);
    expect(summarySvgFactProblems(`<svg width="1600" height="900"><text>担当: 佐藤 / 期限: 明日 / 12:34</text></svg>`, facts, new Set(["12:34"]))).toEqual([]);
    expect(inspectSummarySvg('<svg width="1600" height="900"><title>会議</title><rect/></svg>', facts)).toHaveProperty("problems");
    expect(summarySvgFactProblems("<text><tspan>担当:</tspan><tspan>鈴木</tspan></text>", facts)).toEqual(["担当「鈴木」は facts にありません"]);
    const spaced = summary([topic({ todos: [{ ...item("直す"), assignee: "佐藤 太郎", due: "明日" }] })]);
    expect(summarySvgFactProblems(`<svg width="1600" height="900"><text>担当: 佐藤 太郎 / 期限: 明日</text></svg>`, spaced)).toEqual([]);
    expect(summarySvgFactProblems(`<svg width="1600" height="900"><text>担当: 佐藤</text><text>期限: 明日</text></svg>`, facts)).toEqual([]);
    expect(summarySvgFactProblems(`<svg width="1600" height="900"><text>担当: 佐藤 太郎 / 期限: 明日</text></svg>`, facts)).toEqual([
      "担当「佐藤 太郎」は facts にありません",
    ]);
    expect(summarySvgFactProblems(`<svg width="1600" height="900"><text>担当: 鈴木 / 期限: 来週 / 99:00</text></svg>`, facts, new Set(["12:34"]))).toEqual([
      "担当「鈴木」は facts にありません",
      "期限「来週」は facts にありません",
      "時刻「99:00」は facts にありません",
    ]);
  });

  const visualTestSetup = Effect.gen(function* () {
    const dir = yield* Effect.acquireRelease(
      Effect.sync(() => mkdtempSync(join(tmpdir(), "live-mindmap-summary-visual-"))),
      (path) => Effect.sync(() => rmSync(path, { recursive: true, force: true })),
    );
    writeFileSync(join(dir, "log.jsonl"), `${JSON.stringify({ at: "2026-12-16T00:00:00.000Z", type: "start", title: "朝会" })}\n`);
    const configPath = join(dir, "config.json");
    writeFileSync(configPath, JSON.stringify({
      summary: {
        direction: "遅れへの対応を決める人が読む。遅れを目立たせる",
        criteria: ["担当ごとのやることが 1 か所で分かる"],
      },
    }));
    const snapshot: Snapshot = {
      nodes: [
        { id: "root", parent: null, kind: "会議", text: "朝会", evidence: [] },
        { id: "n1", parent: "root", kind: "議題", text: "採用", evidence: [] },
      ],
      round: 1,
      changes: [],
      remarks: [],
      now: 60,
    };
    const format = (error: unknown) => error instanceof Error ? error.message : String(error);
    const layer = Layer.mergeAll(
      fakeExportServices(),
      ConfigProvider.layer(ConfigProvider.fromEnvRecord({ HOME: dir, LIVE_MINDMAP_CONFIG: configPath })),
    );
    return { dir, snapshot, format, layer };
  });

  const aiSvg = (text: string) => `<svg xmlns="http://www.w3.org/2000/svg" width="1600" height="900"><text x="20" y="40" font-size="24">${text}</text></svg>`;
  const summarizeFacts: MeetingSummaryAsk = () => Effect.succeed(summary());
  const summarizeVisualWith = (outputs: readonly string[], inputs: Array<{ direction?: string; criteria?: readonly string[]; checkImage?: Uint8Array }>): MeetingSummaryVisualAsk =>
    (input) => Effect.sync(() => {
      inputs.push({
        ...(input.direction === undefined ? {} : { direction: input.direction }),
        ...(input.criteria === undefined ? {} : { criteria: input.criteria }),
        ...(input.checkImage === undefined ? {} : { checkImage: input.checkImage }),
      });
      return { svg: outputs[Math.min(inputs.length - 1, outputs.length - 1)]! };
    });

  it.effect("方向性と指標があるときは AI の SVG を書き、facts 選定と描画の両方へ渡す", () => Effect.scoped(Effect.gen(function* () {
    const { dir, snapshot, format, layer } = yield* visualTestSetup;
    const visualInputs: Array<{ direction?: string; criteria?: readonly string[] }> = [];
    const written = yield* writeExportsAndCapture(dir, snapshot, format, new Map(), {
      summarize: summarizeFacts,
      summarizeVisual: summarizeVisualWith([aiSvg("AI が組んだ図")], visualInputs),
    }).pipe(Effect.provide(layer));

    expect(written.warnings).toEqual([]);
    expect(readFileSync(join(dir, "map-summary.svg"), "utf8")).toContain("AI が組んだ図");
    expect(readFileSync(join(dir, "map-summary.svg"), "utf8")).not.toContain("決まったこと");
    expect(visualInputs).toEqual([{ direction: "遅れへの対応を決める人が読む。遅れを目立たせる", criteria: ["担当ごとのやることが 1 か所で分かる"] }]);
  })));

  it.effect("AI の SVG が unsafe なら 1 回直させ、直らなければ既存の描画へ戻す", () => Effect.scoped(Effect.gen(function* () {
    const { dir, snapshot, format, layer } = yield* visualTestSetup;
    const visualInputs: Array<{ direction?: string }> = [];
    const malicious = `<svg width="1600" height="900"><script>alert(1)</script></svg>`;
    const written = yield* writeExportsAndCapture(dir, snapshot, format, new Map(), {
      summarize: summarizeFacts,
      summarizeVisual: summarizeVisualWith([malicious, malicious], visualInputs),
    }).pipe(Effect.provide(layer));

    expect(visualInputs.length).toBe(2);
    expect(written.warnings).toEqual([expect.stringContaining("既存の描画に戻しました")]);
    const svg = readFileSync(join(dir, "map-summary.svg"), "utf8");
    expect(svg).toContain("決まったこと");
    expect(svg).not.toContain("<script");
  })));

  it.effect("画像を見られるモデルでは描いた SVG を撮影し、確認画像を付けて直させる", () => Effect.scoped(Effect.gen(function* () {
    const { dir, snapshot, format, layer } = yield* visualTestSetup;
    const visualInputs: Array<{ checkImage?: Uint8Array }> = [];
    const written = yield* writeExportsAndCapture(dir, snapshot, format, new Map(), {
      summarize: summarizeFacts,
      summarizeVisual: summarizeVisualWith([aiSvg("最初の図"), aiSvg("画像確認後の図")], visualInputs),
      summaryVisualImages: true,
    }).pipe(Effect.provide(layer));

    expect(written.warnings).toEqual([]);
    expect(visualInputs.length).toBe(2);
    expect(visualInputs[1]?.checkImage).toBeInstanceOf(Uint8Array);
    expect(readFileSync(join(dir, "map-summary.svg"), "utf8")).toContain("画像確認後の図");
    expect(existsSync(join(dir, "map-summary-check.png"))).toBe(false);
  })));

  it.effect("writeExportsAndCapture は設定ファイルの型と注文を使い、その回の指定を優先する", () => Effect.scoped(Effect.gen(function* () {
    const dir = yield* Effect.acquireRelease(
      Effect.sync(() => mkdtempSync(join(tmpdir(), "live-mindmap-summary-export-"))),
      (path) => Effect.sync(() => rmSync(path, { recursive: true, force: true })),
    );
    writeFileSync(join(dir, "log.jsonl"), `${JSON.stringify({ at: "2026-12-16T00:00:00.000Z", type: "start", title: "朝会" })}\n`);
    const configPath = join(dir, "config.json");
    writeFileSync(configPath, JSON.stringify({ summary: { style: "alerts", note: "やることを上に" } }));
    const snapshot: Snapshot = {
      nodes: [
        { id: "root", parent: null, kind: "会議", text: "朝会", evidence: [] },
        { id: "n1", parent: "root", kind: "議題", text: "採用", evidence: [] },
      ],
      round: 1,
      changes: [],
      remarks: [],
      now: 60,
    };
    const asked: Array<{ style: string; note?: string }> = [];
    const usage = { input: 10, cacheWrite: 2, cacheRead: 30, output: 4, model: "test-model" };
    const summarize: MeetingSummaryAsk = (input) => Effect.sync(() => {
      asked.push({ style: input.style, ...(input.note === undefined ? {} : { note: input.note }) });
      return asked.length === 1 ? { ...summary(), usage } : summary();
    });
    const usageLines: Extract<LogEvent, { type: "model-call" }>[] = [];
    const logUsage = (line: Extract<LogEvent, { type: "model-call" }>) => Effect.sync(() => { usageLines.push(line); });
    const layer = Layer.mergeAll(
      fakeExportServices(),
      ConfigProvider.layer(ConfigProvider.fromEnvRecord({ HOME: dir, LIVE_MINDMAP_CONFIG: configPath })),
    );
    const format = (error: unknown) => error instanceof Error ? error.message : String(error);

    const configured = yield* writeExportsAndCapture(dir, snapshot, format, new Map(), { summarize, logUsage }).pipe(Effect.provide(layer));
    const explicit = yield* writeExportsAndCapture(dir, snapshot, format, new Map(), { summarize, logUsage, summary: "brief", summaryNote: "", model: "swe" }).pipe(Effect.provide(layer));

    for (const written of [configured, explicit]) {
      expect(written.paths.map((path) => path.split("/").pop())).toEqual(["map.md", "map.json", "map.drawnix", "map.png", "map-summary.svg", "map-summary.png", "map.html"]);
      expect(written.warnings).toEqual([]);
    }
    for (const invalid of ["{", '{"summary":{"style":"invalid"}}']) {
      writeFileSync(configPath, invalid);
      const skipped = yield* writeExportsAndCapture(dir, snapshot, format, new Map(), { summarize }).pipe(Effect.provide(layer));
      expect(skipped.warnings).toEqual([expect.stringContaining("要約の設定を読めません")]);
      expect(skipped.paths).toContain(join(dir, "map.html"));
      const off = yield* writeExportsAndCapture(dir, snapshot, format, new Map(), { summarize, summary: "off" }).pipe(Effect.provide(layer));
      expect(off.warnings).toEqual([]);
    }
    expect(asked).toEqual([{ style: "alerts", note: "やることを上に" }, { style: "brief", note: "" }]);
    expect(usageLines).toEqual([
      { type: "model-call", call: "summary", usage },
      { type: "model-call", call: "summary", model: "swe" },
    ]);
  })));

  it("summary 設定は detail を既定にし、空 note は消して書ける分だけ残す", () => {
    expect(summaryDefaultsFrom({})).toEqual({ style: "detail" });
    expect(summaryDefaultsFrom({ summary: { style: "alerts", note: "アラート優先" } })).toEqual({ style: "alerts", note: "アラート優先" });
    expect(mergeSummaryPatch({ style: "brief", note: "短く" }, { note: "" })).toEqual({ style: "brief" });
    expect(sparseSummaryConfig({ style: "detail" })).toEqual({});
    expect(sparseSummaryConfig({ style: "detail", note: "短く" })).toEqual({ note: "短く" });
    expect(sparseSummaryConfig({ style: "off" })).toEqual({ style: "off" });
  });
});
