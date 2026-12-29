import { describe, expect, it } from "@effect/vitest";
import { formatRow, formatSession, formatTables, parseTokenLog, tokenStats } from "../bench/tokenStats.ts";

const usage = (input: number, cacheWrite: number, cacheRead: number, output: number, model: string) => ({ input, cacheWrite, cacheRead, output, model });

describe("tokenStats", () => {
  it("呼び出し種別・モデルごとに usage・noop・画像添付を集計し、本文は出さない", () => {
    const secret = "非公開の発言";
    const stats = tokenStats("run-1", parseTokenLog([
      JSON.stringify({ type: "start", title: "会議", usage: "meeting", model: { name: "claude", route: "claude", local: false } }),
      JSON.stringify({ type: "remark", remark: { id: "r1", track: "相手", start: 0, end: 10, text: secret } }),
      JSON.stringify({ type: "screen", start: 2, image: "a.jpg", lines: [secret] }),
      JSON.stringify({
        type: "diff",
        input: { recent: [], fresh: ["r1"], nodeCount: 1, screens: [{ start: 2, image: "a.jpg" }, { start: 3, image: null }] },
        ops: [{ op: "noop", reason: "進行だけ" }],
        dropped: [],
        usage: usage(100, 20, 300, 4, "claude-haiku-5-5"),
        judge: { model: "claude-haiku-5-5", ms: 10 },
        query: { generation: 1, call: 1 },
      }),
      JSON.stringify({
        type: "diff",
        input: { recent: [], fresh: ["r1"], nodeCount: 2 },
        ops: [{ op: "add" }],
        dropped: [],
        usage: usage(200, 30, 400, 8, "claude-sonnet-5-5"),
        judge: { model: "claude-sonnet-5-5", ms: 10 },
        query: { generation: 2, call: 1 },
      }),
      JSON.stringify({ type: "supplement", op: null, category: null, usage: usage(50, 0, 40, 5, "claude-sonnet-5-5"), ms: 1, reflectedAt: 1 }),
      JSON.stringify({ type: "model-call", call: "katakana", usage: usage(10, 0, 0, 2, "claude-sonnet-5-5") }),
      JSON.stringify({ type: "model-call", call: "vocabulary-judge", model: "jev", usage: usage(5, 0, 0, 1, "jev") }),
      JSON.stringify({ type: "model-call", call: "summary", usage: usage(70, 0, 60, 9, "claude-sonnet-5-5") }),
      JSON.stringify({ type: "model-call", call: "summary-visual", usage: usage(90, 0, 70, 30, "claude-sonnet-5-5") }),
    ].join("\n")));

    expect(stats.remarks).toBe(1);
    expect(stats.sentRemarks).toBe(1);
    expect(stats.seconds).toBe(10);
    expect(stats.screenEvents).toBe(1);
    expect(stats.screenImages).toBe(1);
    expect(stats.queryRenewals).toBe(0);
    const diffHaiku = stats.rows.find((row) => row.callType === "diff" && row.model === "claude-haiku-5-5");
    expect(diffHaiku).toMatchObject({ calls: 1, usageCalls: 1, input: 100, cacheWrite: 20, cacheRead: 300, output: 4, noop: 1, imageAttachments: 1, callsWithImages: 1 });
    expect(diffHaiku && formatRow(diffHaiku)).toContain("| 420 | 151200 | 1440 |");
    const diffSonnet = stats.rows.find((row) => row.callType === "diff" && row.model === "claude-sonnet-5-5");
    expect(diffSonnet).toMatchObject({ calls: 1, noop: 0, imageAttachments: 0, input: 200 });
    expect(stats.rows.find((row) => row.callType === "supplement")).toMatchObject({ input: 50, cacheRead: 40 });
    expect(stats.rows.find((row) => row.callType === "katakana")).toMatchObject({ input: 10, output: 2 });
    expect(stats.rows.find((row) => row.callType === "vocabulary-judge")).toMatchObject({ calls: 1, input: 5, output: 1, model: "jev" });
    expect(stats.rows.find((row) => row.callType === "summary")).toMatchObject({ input: 70, output: 9 });
    expect(stats.rows.find((row) => row.callType === "summary-visual")).toMatchObject({ input: 90, output: 30 });

    const output = formatTables([stats]);
    expect(output).not.toContain(secret);
    expect(output).toContain("query開き直し");
    expect(output).toContain("cacheWrite");
  });

  it("noopFiltered の remark は本文を出さず件数だけ数える", () => {
    const secret = "非公開の相槌";
    const stats = tokenStats("run-1", parseTokenLog([
      JSON.stringify({ type: "remark", remark: { id: "r1", end: 1, text: secret }, noopFiltered: true }),
      JSON.stringify({ type: "remark", remark: { id: "r2", end: 2, text: "通常" } }),
    ].join("\n")));

    expect(stats).toMatchObject({ remarks: 2, noopFiltered: 1, sentRemarks: 0 });
    const output = formatTables([stats]);
    expect(output).toContain("noop除外");
    expect(output).toContain("送信発言");
    expect(output).toContain("| run-1 | 不明 | meeting | 2 | 2 | 1 | 0 |");
    expect(output).not.toContain(secret);
  });

  it("query の開き直しはモデルごとの 2 代目以降だけ数える", () => {
    const diff = (model: string, generation: number) => JSON.stringify({ type: "diff", input: { fresh: [] }, ops: [{ op: "noop", reason: "x" }], usage: usage(1, 0, 0, 1, model), query: { generation, call: 1 } });
    const stats = tokenStats("run-1", parseTokenLog([
      diff("claude-sonnet-5-5", 1),
      diff("claude-haiku-5-5", 1),
      diff("claude-sonnet-5-5", 2),
    ].join("\n")));
    expect(stats.queryRenewals).toBe(1);
  });

  it("失敗は noop に数えず、usage の無い行は usageあり に入れない", () => {
    const stats = tokenStats("run-1", parseTokenLog([
      JSON.stringify({ type: "diff", input: { fresh: [] }, ops: [], error: "timeout" }),
      JSON.stringify({ type: "diff", input: { fresh: [] }, ops: [{ op: "noop", reason: "x" }] }),
    ].join("\n")));
    const row = stats.rows.find((r) => r.callType === "diff");
    expect(row).toMatchObject({ calls: 2, errors: 1, usageCalls: 0, noop: 1 });
    expect(row && formatRow(row)).toContain("1（100%）");
  });

  it("画像のない画面変化も長さに含め、未計測と失敗を区別する", () => {
    const stats = tokenStats("run", [
      { type: "screen", start: 60, image: null },
      { type: "model-call", call: "summary" },
      { type: "model-call", call: "summary", error: true },
    ]);
    expect(stats.seconds).toBe(60);
    expect(stats.rows[0]).toMatchObject({ screen: "なし", calls: 2, errors: 1, usageCalls: 0 });
  });

  it("cache の内訳が無い usage は入力と出力だけを集計し、usage の無い呼び出しと同じモデル行にする", () => {
    const stats = tokenStats("run-1", parseTokenLog([
      JSON.stringify({ type: "start", title: "会議", model: { name: "devin", route: "devin", local: false, model: "swe" } }),
      JSON.stringify({ type: "diff", input: { fresh: [] }, ops: [] }),
      JSON.stringify({ type: "diff", input: { fresh: [] }, ops: [], usage: { input: 100, output: 20, model: "swe" } }),
    ].join("\n")));

    const rows = stats.rows.filter((r) => r.callType === "diff");
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ model: "swe", calls: 2, usageCalls: 1, cacheWriteCalls: 0, cacheReadCalls: 0, input: 100, output: 20 });
    expect(rows[0] && formatRow(rows[0])).toContain("| 100 | - | - | 20 | 100 |");
  });

  it("usage の無い model-call は行のモデルで集計し、開始時モデルに混ぜない", () => {
    const stats = tokenStats("run-1", parseTokenLog([
      JSON.stringify({ type: "start", title: "会議", model: { name: "claude", route: "claude", local: false, model: "claude-sonnet-5-5" } }),
      JSON.stringify({ type: "model-call", call: "summary", model: "swe" }),
    ].join("\n")));

    expect(stats.rows).toHaveLength(1);
    expect(stats.rows[0]).toMatchObject({ callType: "summary", model: "swe", usageCalls: 0 });
  });

  it("壊れた行とオブジェクトでない行は飛ばす", () => {
    expect(parseTokenLog(['{"type":"diff"', "42", "null", JSON.stringify({ type: "diff", ops: [{ op: "noop", reason: "x" }] })].join("\n"))).toEqual([{ type: "diff", ops: [{ op: "noop", reason: "x" }] }]);
  });

  it("成功した diff までの反映遅れを processedRemarks までで数える", () => {
    const stats = tokenStats("run-1", parseTokenLog([
      JSON.stringify({ at: "2026-01-01T00:00:10.000Z", type: "remark", remark: { id: "r1", end: 10 } }),
      JSON.stringify({ at: "2026-01-01T00:00:15.000Z", type: "diff", input: { fresh: ["r1"] }, ops: [], usage: usage(1, 0, 0, 1, "m") }),
      JSON.stringify({ at: "2026-01-01T00:00:20.000Z", type: "remark", remark: { id: "r2", end: 20 } }),
      JSON.stringify({ at: "2026-01-01T00:00:25.000Z", type: "diff", input: { fresh: ["r2"] }, ops: [], error: "timeout" }),
      JSON.stringify({ at: "2026-01-01T00:00:28.000Z", type: "remark", remark: { id: "r3", end: 28 } }),
      JSON.stringify({ at: "2026-01-01T00:00:29.000Z", type: "diff", input: { fresh: ["r2", "r3"] }, ops: [], processedRemarks: 1, usage: usage(1, 0, 0, 1, "m") }),
    ].join("\n")));

    expect(stats).toMatchObject({ reflectionCount: 2, reflectionP50: 5, reflectionP90: 9 });
    expect(formatSession(stats)).toContain("| 2 | 5.0 | 9.0 |");
  });

  it("model や画面の無いログでも空でない表を作れる", () => {
    const stats = tokenStats("run-1", []);
    expect(stats.rows).toEqual([]);
    expect(formatSession(stats)).toContain("不明");
    expect(formatTables([stats])).toContain("| run-1 | 不明 |");
  });
});
