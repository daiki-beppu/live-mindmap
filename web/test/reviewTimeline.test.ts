import { decodeEmbeddedReviewEvents } from "../src/app/review/embedded.ts";
import { describe, expect, it } from "@effect/vitest";
import { Effect } from "effect";
import { mapOnlyReviewEvents, reviewSnapshot } from "../../server/src/core/index.ts";
import { buildReviewTimeline, captionBubblesAt, chapterNameAt, formatHms, reviewChapters, reviewMarks, reviewTimelineSections, snapshotAt, topicNameOf } from "../../server/src/core/reviewTimeline.ts";
import { supplementLog } from "../../server/test/fixtures/supplement.ts";

const remark = (id: string, track: "自分" | "相手", start: number, end: number, text: string, speaker?: string) => ({
  at: `2099-01-01T00:00:${String(90 - end).padStart(2, "0")}.000Z`,
  type: "remark",
  remark: { id, track, start, end, text, ...(speaker !== undefined ? { speaker } : {}) },
});
const add = (ref: string, text: string, evidence: string[]) => ({ op: "add", ref, parent: "root", kind: "議題", text, evidence });
const diff = (fresh: string[], ops: unknown[], error?: string) => ({
  at: "2000-01-01T00:00:00.000Z",
  type: "diff",
  input: { recent: [], fresh, nodeCount: 0 },
  ops,
  dropped: [],
  ...(error !== undefined ? { error } : {}),
});

const events = [
  { at: "a", type: "start", title: "定例" },
  remark("r1", "相手", 0, 5, "採用の話をします。"),
  remark("r2", "自分", 5, 10, "はい。"),
  diff(["r1", "r2"], [add("t1", "採用", ["r1"])]),
  { at: "b", type: "intake", note: "途切れ" },
  remark("r3", "相手", 12, 20, "予算です。"),
  remark("r4", "自分", 20, 30, "了解。"),
  diff(["r3", "r4"], [add("t2", "予算", ["r3"])]),
  remark("r5", "相手", 32, 40, "最後の発言。"),
];

describe("buildReviewTimeline の入力境界", () => {
  it.each(["[", "null", "{}"])("不正な JSON または配列でない埋め込みログ %s を拒否する", (text) => {
    expect(() => decodeEmbeddedReviewEvents(text)).toThrow();
  });

  it.each([
    { name: "null", event: null },
    { name: "配列", event: [] },
    { name: "type のないオブジェクト", event: { note: "x" } },
    { name: "type が文字列でないオブジェクト", event: { type: 7 } },
  ])("既知の種類ではない $name は従来どおり読み飛ばす", ({ event }) => {
    const tl = buildReviewTimeline([{ type: "start", title: "定例" }, event, remark("r1", "相手", 0, 5, "あ。")]);
    expect(tl.duration).toBe(5);
    expect(snapshotAt(tl, 5).nodes[0]?.text).toBe("定例");
  });

  it.each([
    { name: "remark の必須項目欠落", event: { type: "remark" } },
    { name: "diff の必須項目欠落", event: { type: "diff", input: 5 } },
    { name: "supplement の必須項目欠落", event: { type: "supplement", op: null, category: null } },
  ])("不正な既知イベント（$name）はイベント index を持つエラーになる", ({ event }) => {
    expect(() => buildReviewTimeline([{ type: "start", title: "定例" }, { type: "intake", note: "読み飛ばす" }, event])).toThrow(/出来事 3 件目/);
  });

  it("未知の種類を含む従来形式のログは読み飛ばして復元する", () => {
    const tl = buildReviewTimeline([
      { type: "start", title: "定例" },
      { type: "intake", note: "旧形式" },
      { type: "future-event", payload: { nested: true } },
      remark("r1", "相手", 0, 5, "あ。"),
      diff(["r1"], [add("t1", "採用", ["r1"])]),
    ]);

    expect(tl.duration).toBe(5);
    expect(tl.reflections).toMatchObject([{ round: 1, at: 5, index: 4 }]);
    expect(snapshotAt(tl, 5).nodes.map((node) => node.text)).toEqual(["定例", "採用"]);
  });
});

describe("buildReviewTimeline（反映の一覧・会議の長さ）", () => {
  it("反映は 1 からの通し番号と、fresh の発言の end の最大。会議の長さは発言の end の最大（未反映の発言も数える）", () => {
    const tl = buildReviewTimeline(events);
    expect(tl.reflections).toMatchObject([{ round: 1, at: 10 }, { round: 2, at: 30 }]);
    expect(tl.duration).toBe(40);
    expect(tl.reflectionTimes).toEqual([10, 30]);
  });

  it("error のある diff と、知らない種類の行は反映に数えない。番号も進めない", () => {
    const log = [
      { at: "a", type: "start", title: "定例" },
      remark("r1", "相手", 0, 5, "あ。"),
      diff(["r1"], [], "失敗"),
      { at: "b", type: "intake", note: "x" },
      remark("r2", "自分", 5, 8, "い。"),
      diff(["r2"], [add("t1", "採用", ["r2"])]),
    ];
    const tl = buildReviewTimeline(log);
    expect(tl.reflections).toMatchObject([{ round: 1, at: 8 }]);
    expect(tl.reflectionTimes).toEqual([8]);
  });

  it("会議の長さは、反映の時刻より後ろの発言（end が小さい発言を含む並び）でも、発言の end の最大", () => {
    const log = [
      { at: "a", type: "start", title: "定例" },
      remark("r1", "相手", 0, 50, "長い。"),
      diff(["r1"], [add("t1", "採用", ["r1"])]),
      remark("r2", "自分", 50, 20, "短い。"),
    ];
    expect(buildReviewTimeline(log).duration).toBe(50);
  });

  it("ログの at は使わない（発言が無く反映もなければ長さは 0）", () => {
    expect(buildReviewTimeline([{ at: "2099-12-31T23:59:59.000Z", type: "start", title: "定例" }]).duration).toBe(0);
  });

  it("反映の時刻は重複を除いて昇順（反映の時刻が逆転するログでも）", () => {
    const log = [
      { at: "a", type: "start", title: "定例" },
      remark("r1", "相手", 0, 10, "a。"),
      remark("r2", "自分", 10, 30, "b。"),
      remark("r3", "相手", 30, 30, "c。"),
      diff(["r2"], [add("t1", "採用", ["r2"])]),
      diff(["r1"], [add("t2", "予算", ["r1"])]),
      diff(["r3"], [add("t3", "人事", ["r3"])]),
    ];
    const tl = buildReviewTimeline(log);
    expect(tl.reflections.map((r) => r.at)).toEqual([30, 30, 30]);
    expect(tl.reflectionTimes).toEqual([30]);
  });
});

describe("snapshotAt（時刻 t のスナップショット）", () => {
  it.effect.each([false, true])("見返しでも言い直しの許可・拒否と根拠の保持を共通反映から受け取る（本文なし=%s）", (mapOnly) => Effect.gen(function* () {
    const log = supplementLog("SLO", ["r2"]);
    const timeline = buildReviewTimeline(mapOnly ? (yield* mapOnlyReviewEvents(log)) : log);
    expect(snapshotAt(timeline, 25).nodes.find((n) => n.id === "n4")).toMatchObject({ text: "サービス水準の目標", evidence: ["r1"] });
    const after = snapshotAt(timeline, 30);
    expect(after.nodes.find((n) => n.id === "n4")).toMatchObject({ text: "月間稼働率による目標", evidence: ["r1", "r2"] });
    expect(after.remarks.map((r) => r.text)).toEqual(mapOnly ? ["", ""] : ["サービス水準を決めます", "月間の稼働率を使います"]);
    const rejectedLog = supplementLog("SLA", ["r2"]);
    const rejectedTimeline = buildReviewTimeline(mapOnly ? (yield* mapOnlyReviewEvents(rejectedLog)) : rejectedLog);
    expect(snapshotAt(rejectedTimeline, 30).nodes.find((n) => n.id === "n4")).toMatchObject({ text: "サービス水準の目標", evidence: ["r1"] });
    expect(snapshotAt(timeline, 25).nodes.find((n) => n.id === "n4")).toMatchObject({ evidence: ["r1"] });
  }));

  it.effect.each([false, true])("同じ時間軸で補足の前後を往復し、過去へ先出しせずキャッシュを区別する（本文なし=%s）", (mapOnly) => Effect.gen(function* () {
    const row = { type: "supplement", op: { op: "add", parent: "n1", text: "用語の説明", evidence: ["r1"], origin: "会議の外" }, category: "用語", term: "用語", ms: 2, reflectedAt: 15 };
    const log = [...events.slice(0, 4), row, ...events.slice(4)];
    const timeline = buildReviewTimeline(mapOnly ? (yield* mapOnlyReviewEvents(log)) : log);
    expect(snapshotAt(timeline, 10).nodes.filter((n) => n.kind === "補足")).toEqual([]);
    expect(snapshotAt(timeline, 15).nodes.find((n) => n.kind === "補足")).toMatchObject({ parent: "n1", text: "用語の説明", origin: "会議の外" });
    expect(snapshotAt(timeline, 10).nodes.filter((n) => n.kind === "補足")).toEqual([]);
    expect(snapshotAt(timeline, 30).nodes.find((n) => n.kind === "補足")).toMatchObject({ text: "用語の説明" });
    expect(snapshotAt(timeline, 30).round).toBe(2);
  }));

  const tl = buildReviewTimeline(events);

  it("未処理の発言が残る差分でも、同じ時間軸を往復したときに処理済み時刻の関係づけを表示する", () => {
    const criteria = ["採用のしやすさ", "運用負荷"];
    const timeline = buildReviewTimeline([
      { type: "start", title: "合成会議", criteria },
      remark("r1", "相手", 0, 2, "合成1"),
      remark("r2", "相手", 2, 4, "合成2"),
      remark("r3", "相手", 4, 6, "合成3"),
      { ...diff(["r1", "r2", "r3"], [add("t", "導入方法", ["r1"]), { op: "add", ref: "a", parent: "t", kind: "案", text: "試験導入", evidence: ["r1"], criteria: [criteria[0]] }]), processedRemarks: 1 },
      { ...diff(["r2", "r3"], [{ op: "update", node: "n2", evidence: ["r2"], criteria: [criteria[1]] }]), processedRemarks: 1 },
      { ...diff(["r3"], [{ op: "update", node: "n2", evidence: ["r3"], criteria: [] }]), processedRemarks: 1 },
    ]);
    expect(timeline.reflectionTimes).toEqual([2, 4, 6]);
    for (const [time, links] of [[2, [criteria[0]]], [4, [criteria[1]]], [6, []], [4, [criteria[1]]], [2, [criteria[0]]]] as const) {
      const snapshot = snapshotAt(timeline, time);
      expect(snapshot.nodes.find((node) => node.id === "n2")?.criteria ?? []).toEqual(links);
      expect(snapshot.now).toBe(time);
    }
  });

  it("t が反映の時刻のちょうど手前では、その反映を含めず、end が t より後の発言も含めない", () => {
    const s = snapshotAt(tl, 9.9);
    expect(s.round).toBe(0);
    expect(s.nodes.map((n) => n.text)).toEqual(["定例"]);
    expect(s.changes).toEqual([]);
    expect(s.currentTopic).toBeUndefined();
    expect(s.now).toBe(5);
  });

  it("t が反映の時刻ちょうどなら、その反映を含む。変わったことは t までの反映の分だけ", () => {
    const s = snapshotAt(tl, 10);
    expect(s.round).toBe(1);
    expect(s.nodes.map((n) => n.text)).toEqual(["定例", "採用"]);
    expect(s.changes.length).toBeGreaterThan(0);
    expect(s.changes.every((c) => c.round === 1 && c.at === 10)).toBe(true);
    expect(topicNameOf(s)).toBe("採用");
    expect(s.remarks.map((r) => r.id)).toEqual(["r1"]);
    expect(s.now).toBe(10);
  });

  it("反映の間の t では、前の反映までの状態で、end が t 以下の発言だけが now・根拠に出る", () => {
    const s = snapshotAt(tl, 25);
    expect(s.round).toBe(1);
    expect(s.nodes.map((n) => n.text)).toEqual(["定例", "採用"]);
    expect(s.now).toBe(20);
    expect(s.remarks.map((r) => r.id)).toEqual(["r1"]);
  });

  it("t が次の反映の時刻に着くと、今の議題とマップがその反映のものになる", () => {
    const s = snapshotAt(tl, 30);
    expect(s.round).toBe(2);
    expect(s.nodes.map((n) => n.text)).toEqual(["定例", "採用", "予算"]);
    expect(topicNameOf(s)).toBe("予算");
    expect(s.changes.map((c) => c.round)).toContain(1);
    expect(s.changes.map((c) => c.round)).toContain(2);
  });

  it("t ＝ 会議の長さでは、reviewSnapshot と同じになる", () => {
    expect(snapshotAt(tl, tl.duration)).toEqual(reviewSnapshot(events));
  });

  it("元のログの出来事を書き換えない", () => {
    const before = JSON.stringify(events);
    snapshotAt(tl, 0);
    snapshotAt(tl, 10);
    snapshotAt(tl, tl.duration);
    expect(JSON.stringify(events)).toBe(before);
  });

  it("同じ時間軸で t を 後ろ → 前 → 後ろ と動かしても、それぞれその時点の内容になり、旧状態が残らない", () => {
    const first = snapshotAt(tl, 30);
    const back = snapshotAt(tl, 10);
    const again = snapshotAt(tl, 30);
    expect(back.nodes.map((n) => n.text)).toEqual(["定例", "採用"]);
    expect(back.changes.some((c) => c.round === 2)).toBe(false);
    expect(again).toEqual(first);
    expect(again.round).toBe(2);
  });

  it("同じ区間（同じ反映・同じ発言の集合）の t では同じオブジェクトを返し、区間が変わると別のオブジェクトを返す", () => {
    expect(snapshotAt(tl, 10)).toBe(snapshotAt(tl, 15));
    expect(snapshotAt(tl, 10)).not.toBe(snapshotAt(tl, 20));
    expect(snapshotAt(tl, 20)).toBe(snapshotAt(tl, 21));
    expect(snapshotAt(tl, 21)).not.toBe(snapshotAt(tl, 30));
  });

  it("反映の時刻が番号の順に並ばないログでも、t より後の反映と、それより後ろの反映は出さない", () => {
    const log = [
      { at: "a", type: "start", title: "定例" },
      remark("r1", "相手", 0, 10, "a。"),
      remark("r2", "自分", 10, 30, "b。"),
      diff(["r2"], [add("t1", "採用", ["r2"])]),
      diff(["r1"], [add("t2", "予算", ["r1"])]),
    ];
    const rev = buildReviewTimeline(log);
    const mid = snapshotAt(rev, 20);
    expect(mid.round).toBe(0);
    expect(mid.nodes.map((n) => n.text)).toEqual(["定例"]);
    expect(mid.changes).toEqual([]);
    const end = snapshotAt(rev, 30);
    expect(end.round).toBe(2);
    expect(end).toEqual(reviewSnapshot(log));
  });

  it("error のある diff の fresh に、end が t より後の発言が入っていても throw せず、マップを変えない", () => {
    const log = [
      { at: "a", type: "start", title: "定例" },
      remark("r1", "相手", 0, 5, "あ。"),
      diff(["r1"], [add("t1", "採用", ["r1"])]),
      remark("r2", "自分", 5, 10, "い。"),
      remark("r3", "相手", 10, 20, "う。"),
      diff(["r2", "r3"], [], "失敗"),
    ];
    const t = buildReviewTimeline(log);
    const s = snapshotAt(t, 7);
    expect(s.round).toBe(1);
    expect(s.nodes.map((n) => n.text)).toEqual(["定例", "採用"]);
    expect(snapshotAt(t, t.duration)).toEqual(reviewSnapshot(log));
  });
});

const idsAt = (tl: ReturnType<typeof buildReviewTimeline>, t: number) => captionBubblesAt(tl, t).map((b) => b.id);

describe("captionBubblesAt（見返しの字幕の吹き出し）", () => {
  const tl = buildReviewTimeline(events);

  it("end が t 以下で、t − end が 8 秒未満の発言を、1 発言 1 吹き出しで出す（end ちょうどは出す）", () => {
    expect(idsAt(tl, 5)).toEqual(["r1"]);
    expect(idsAt(tl, 12.9)).toEqual(["r1", "r2"]);
  });

  it("t − end が 8 秒ちょうどなら消える", () => {
    expect(idsAt(tl, 13)).toEqual(["r2"]);
    expect(idsAt(tl, 18)).toEqual([]);
  });

  it("end が t より後の発言は出さない。t に着く前は空", () => {
    expect(idsAt(tl, 4.9)).toEqual([]);
    expect(idsAt(tl, 19.9)).toEqual([]);
  });

  it("同じトラックの古い発言も、8 秒の窓の中なら残す（トラックごとの最新 1 件にしない）", () => {
    const log = [remark("a", "相手", 1, 3, "Aです。"), remark("b", "相手", 4, 6, "Bです。")];
    expect(idsAt(buildReviewTimeline(log), 6)).toEqual(["a", "b"]);
  });

  it("吹き出しは start の順に並ぶ（ログの順ではない）", () => {
    const log = [remark("late", "相手", 5, 6, "後。"), remark("early", "自分", 1, 4, "先。")];
    expect(idsAt(buildReviewTimeline(log), 6)).toEqual(["early", "late"]);
  });

  it("吹き出しの中身は、発言の id・トラック・start・end・本文で、本文は全部確定として渡す", () => {
    expect(captionBubblesAt(tl, 12.9)).toMatchObject([
      { id: "r1", track: "相手", start: 0, end: 5, text: "採用の話をします。", settledLength: "採用の話をします。".length },
      { id: "r2", track: "自分", start: 5, end: 10, text: "はい。", settledLength: "はい。".length },
    ]);
  });

  it("発言に話者があれば、その話者を持つ確定の吹き出し。話者が無い（古いログ）なら speaker を持たない「なし」の吹き出し", () => {
    const log = [remark("a", "相手", 1, 3, "新。", "相手 B"), remark("b", "相手", 4, 6, "古。")];
    const [withSpeaker, legacy] = captionBubblesAt(buildReviewTimeline(log), 6);
    expect(withSpeaker).toMatchObject({ id: "a", speaker: "相手 B", label: "確定" });
    expect(legacy).toMatchObject({ id: "b", label: "なし" });
    expect(legacy).not.toHaveProperty("speaker");
  });

  it("本文が空（空白だけを含む）の発言は吹き出しにしない", () => {
    const log = [remark("empty", "相手", 1, 3, ""), remark("blank", "相手", 3, 4, "  "), remark("ok", "相手", 4, 6, "あります。")];
    expect(idsAt(buildReviewTimeline(log), 6)).toEqual(["ok"]);
  });
});

describe("speakerNames（見返しの名前の表）", () => {
  const nameRow = (label: string, name: string, source = "推定") => ({ at: "x", type: "speaker-name", label, name, source });

  it("ラベルごとに、ログで最後に付いた名前になる（途中の名前や、時刻には左右されない）", () => {
    const log = [remark("r1", "相手", 0, 3, "一。", "相手 B"), nameRow("相手 B", "鈴木"), remark("r2", "相手", 4, 6, "二。", "相手 B"), nameRow("相手 A", "佐藤"), nameRow("相手 B", "田中", "手入力")];
    expect(buildReviewTimeline(log).speakerNames).toEqual({ "相手 B": "田中", "相手 A": "佐藤" });
  });

  it("名前の行が無ければ空の表", () => {
    expect(buildReviewTimeline(events).speakerNames).toEqual({});
  });
});

describe("formatHms", () => {
  it("秒を切り捨てて h:mm:ss にする", () => {
    expect(formatHms(0)).toBe("0:00:00");
    expect(formatHms(65)).toBe("0:01:05");
    expect(formatHms(3725.9)).toBe("1:02:05");
  });
});

type Round = { at: number; ops: Record<string, unknown>[] };
const addNode = (ref: string, parent: string, kind: string, text: string) => ({ op: "add", ref, parent, kind, text });
const updateNode = (node: string, fields: Record<string, unknown>) => ({ op: "update", node, ...fields });
const meeting = (rounds: Round[], tail?: number) => {
  const log: unknown[] = [{ at: "a", type: "start", title: "定例" }];
  rounds.forEach((round, i) => {
    const id = `r${i + 1}`;
    log.push(remark(id, "相手", i === 0 ? 0 : rounds[i - 1]!.at, round.at, "発言。"));
    log.push(diff([id], round.ops.map((o) => (o.op === "add" || o.op === "update" ? { ...o, evidence: [id] } : o))));
  });
  if (tail !== undefined) log.push(remark("tail", "自分", rounds.at(-1)?.at ?? 0, tail, "最後の発言。"));
  return buildReviewTimeline(log);
};
const brief = (tl: ReturnType<typeof buildReviewTimeline>) => reviewChapters(tl).map(({ name, start, end }) => ({ name, start, end }));

describe("reviewChapters（議題ごとの章）", () => {
  it("変わったノードの議題が切り替わるところで区切る。最初の章は 0 秒から、最後の章は会議の長さまで。子の変化は親の議題に数える", () => {
    const tl = meeting(
      [
        { at: 10, ops: [addNode("a", "root", "議題", "A")] },
        { at: 100, ops: [addNode("b", "root", "議題", "B")] },
        { at: 200, ops: [addNode("c", "n1", "要点", "Aの要点")] },
      ],
      260,
    );
    expect(brief(tl)).toEqual([
      { name: "A", start: 0, end: 100 },
      { name: "B", start: 100, end: 200 },
      { name: "A", start: 200, end: 260 },
    ]);
  });

  it("同じ議題が続けば章を分けない", () => {
    const tl = meeting(
      [
        { at: 10, ops: [addNode("a", "root", "議題", "A")] },
        { at: 100, ops: [addNode("c", "n1", "要点", "Aの要点")] },
        { at: 160, ops: [addNode("d", "n1", "論点", "Aの論点")] },
      ],
      200,
    );
    expect(brief(tl)).toEqual([{ name: "A", start: 0, end: 200 }]);
  });

  it("45 秒未満の章は前の章に含める。その後に同じ議題が隣り合えばつなぐ", () => {
    const tl = meeting(
      [
        { at: 10, ops: [addNode("a", "root", "議題", "A")] },
        { at: 100, ops: [addNode("b", "root", "議題", "B")] },
        { at: 130, ops: [addNode("c", "n1", "要点", "Aの要点")] },
      ],
      300,
    );
    expect(brief(tl)).toEqual([{ name: "A", start: 0, end: 300 }]);
  });

  it("45 秒未満の章を含めると、前の章の終わりだけが伸びて、次の別の議題の章はそのまま残る", () => {
    const tl = meeting(
      [
        { at: 10, ops: [addNode("a", "root", "議題", "A")] },
        { at: 100, ops: [addNode("b", "root", "議題", "B")] },
        { at: 130, ops: [addNode("c", "root", "議題", "C")] },
      ],
      300,
    );
    expect(brief(tl)).toEqual([
      { name: "A", start: 0, end: 130 },
      { name: "C", start: 130, end: 300 },
    ]);
  });

  it("45 秒ちょうどの章は残す", () => {
    const tl = meeting(
      [
        { at: 10, ops: [addNode("a", "root", "議題", "A")] },
        { at: 100, ops: [addNode("b", "root", "議題", "B")] },
        { at: 145, ops: [addNode("c", "n1", "要点", "Aの要点")] },
      ],
      300,
    );
    expect(brief(tl)).toEqual([
      { name: "A", start: 0, end: 100 },
      { name: "B", start: 100, end: 145 },
      { name: "A", start: 145, end: 300 },
    ]);
  });

  it("45 秒未満の章が続けば、どちらも前の章に含める（統合した後の章を前として見る）", () => {
    const tl = meeting(
      [
        { at: 10, ops: [addNode("a", "root", "議題", "A")] },
        { at: 100, ops: [addNode("b", "root", "議題", "B")] },
        { at: 120, ops: [addNode("c", "root", "議題", "C")] },
        { at: 140, ops: [addNode("d", "root", "議題", "D")] },
      ],
      300,
    );
    expect(brief(tl)).toEqual([
      { name: "A", start: 0, end: 140 },
      { name: "D", start: 140, end: 300 },
    ]);
  });

  it("議題が見つからない変化（議題の外のノード・最後の時点に無いノード）は区切りを作らない", () => {
    const tl = meeting(
      [
        { at: 10, ops: [addNode("a", "root", "議題", "A")] },
        { at: 100, ops: [addNode("x", "root", "要点", "議題の外")] },
        { at: 150, ops: [addNode("b", "root", "議題", "B")] },
        { at: 220, ops: [{ op: "delete", node: "n3" }] },
      ],
      300,
    );
    expect(brief(tl)).toEqual([{ name: "A", start: 0, end: 300 }]);
  });

  it("章の名前は、最後の時点の議題ノードの text", () => {
    const tl = meeting(
      [
        { at: 10, ops: [addNode("a", "root", "議題", "採用")] },
        { at: 50, ops: [updateNode("n1", { text: "採用面接" })] },
      ],
      100,
    );
    expect(brief(tl)).toEqual([{ name: "採用面接", start: 0, end: 100 }]);
  });

  it("議題が 1 つも無ければ章は無い", () => {
    expect(reviewChapters(meeting([{ at: 10, ops: [addNode("x", "root", "要点", "議題の外")] }], 60))).toEqual([]);
    expect(reviewChapters(meeting([], 60))).toEqual([]);
  });
});

describe("chapterNameAt（時刻の位置の章の名前）", () => {
  const tl = meeting(
    [
      { at: 10, ops: [addNode("a", "root", "議題", "A")] },
      { at: 100, ops: [addNode("b", "root", "議題", "B")] },
    ],
    200,
  );

  it("start ≤ t < end の章の名前。章の境目ちょうどは後ろの章。会議の長さちょうどは最後の章", () => {
    const chapters = reviewChapters(tl);
    expect(chapterNameAt(chapters, 0)).toBe("A");
    expect(chapterNameAt(chapters, 99.9)).toBe("A");
    expect(chapterNameAt(chapters, 100)).toBe("B");
    expect(chapterNameAt(chapters, 200)).toBe("B");
  });

  it("章が無ければ空文字", () => {
    expect(chapterNameAt([], 50)).toBe("");
  });
});

describe("reviewTimelineSections（時系列の一覧）", () => {
  it("議題ごとの章に反映を時系列で入れ、各反映に根拠の発言を付ける", () => {
    const tl = meeting(
      [
        { at: 10, ops: [addNode("a", "root", "議題", "A")] },
        { at: 100, ops: [addNode("b", "root", "議題", "B")] },
        { at: 200, ops: [addNode("t", "n1", "TODO", "資料を送る")] },
      ],
      260,
    );

    const sections = reviewTimelineSections(tl);
    expect(sections.map((section) => ({ name: section.name, entries: section.entries.map((entry) => [entry.at, entry.change, entry.kind, entry.text]) }))).toEqual([
      { name: "A", entries: [[10, "追加", "議題", "A"]] },
      { name: "B", entries: [[100, "追加", "議題", "B"]] },
      { name: "A", entries: [[200, "追加", "TODO", "資料を送る"]] },
    ]);
    expect(sections[0]?.entries[0]?.evidence).toEqual([{ id: "r1", start: 0, end: 10, track: "相手", speaker: "相手", text: "発言。" }]);
  });

  it("後の反映で増えた根拠は、前の項目に出さない", () => {
    const tl = meeting(
      [
        { at: 10, ops: [addNode("a", "root", "議題", "A")] },
        { at: 100, ops: [updateNode("n1", {})] },
      ],
      160,
    );
    const sections = reviewTimelineSections(tl);
    expect(sections[0]?.entries.map((entry) => [entry.at, entry.evidence.map((remark) => remark.id)])).toEqual([
      [10, ["r1"]],
      [100, ["r1", "r2"]],
    ]);
  });

  it("反映時刻が同じでも、後の反映の根拠を前の項目に混ぜない", () => {
    const tl = buildReviewTimeline([
      { at: "a", type: "start", title: "定例" },
      remark("r1", "相手", 0, 10, "発言。"),
      remark("r2", "自分", 5, 10, "応答。"),
      diff(["r1"], [add("a", "A", ["r1"])]),
      diff(["r2"], [updateNode("n1", { evidence: ["r2"] })]),
    ]);
    const entries = reviewTimelineSections(tl)[0]?.entries;
    expect(entries?.map((entry) => entry.evidence.map((r) => r.id))).toEqual([["r1"], ["r1", "r2"]]);
  });

  it("決定済み化の項目には、決定した内容の根拠も付ける", () => {
    const tl = meeting(
      [
        { at: 10, ops: [addNode("a", "root", "議題", "A"), addNode("p", "n1", "論点", "どうするか")] },
        { at: 40, ops: [addNode("d", "n2", "決定", "これで行く")] },
      ],
      80,
    );
    const entry = reviewTimelineSections(tl).flatMap((section) => section.entries).find((e) => e.change === "決定済み化");
    expect(entry?.evidence.map((remark) => remark.id)).toEqual(["r1", "r2"]);
  });

  it("反映時刻が逆転するログでは、後の反映の表示時刻を前の反映以降にそろえる", () => {
    const tl = buildReviewTimeline([
      { at: "a", type: "start", title: "定例" },
      remark("r1", "相手", 0, 10, "早い発言。"),
      remark("r2", "自分", 10, 30, "遅い発言。"),
      diff(["r2"], [add("t1", "採用", ["r2"])]),
      diff(["r1"], [add("t2", "予算", ["r1"])]),
    ]);
    const entries = reviewTimelineSections(tl).flatMap((section) => section.entries);
    expect(entries.map((entry) => [entry.at, entry.text])).toEqual([
      [30, "採用"],
      [30, "予算"],
    ]);
    expect(snapshotAt(tl, 30).nodes.map((node) => node.text)).toEqual(["定例", "採用", "予算"]);
  });

  it("同じ round の補足が後にあっても、差分の項目の表示時刻は変えない", () => {
    const tl = buildReviewTimeline([
      { at: "a", type: "start", title: "定例" },
      remark("r1", "相手", 0, 10, "発言。"),
      diff(["r1"], [add("a", "A", ["r1"])]),
      { type: "supplement", op: { op: "add", parent: "n1", text: "用語の説明", evidence: ["r1"], origin: "会議の外" }, category: "用語", term: "用語", ms: 2, reflectedAt: 80 },
    ]);
    expect(reviewTimelineSections(tl)[0]?.entries[0]?.at).toBe(10);
  });

  it("同じ反映で 2 つの議題が増えても、並んだ順に章を分ける", () => {
    const tl = meeting([{ at: 10, ops: [addNode("a", "root", "議題", "A"), addNode("b", "root", "議題", "B")] }], 60);
    const sections = reviewTimelineSections(tl);
    expect(sections.map((section) => [section.name, section.entries.map((entry) => entry.text)])).toEqual([
      ["A", ["A"]],
      ["B", ["B"]],
    ]);
  });

  it("議題がなければ、反映を「会議の流れ」1 つの章に入れる", () => {
    const tl = meeting([{ at: 10, ops: [addNode("x", "root", "要点", "議題の外")] }], 60);
    const sections = reviewTimelineSections(tl);
    expect(sections).toHaveLength(1);
    expect(sections[0]).toMatchObject({ name: "会議の流れ", start: 0, end: 60 });
    expect(sections[0]?.entries.map((entry) => entry.text)).toEqual(["議題の外"]);
  });

  it("反映がなければ章も項目も出さない", () => {
    expect(reviewTimelineSections(meeting([], 60))).toEqual([]);
  });
});

describe("reviewMarks（決定・TODO の目印）", () => {
  it("決定と TODO の追加、論点が決定済みになった変化を、反映の時刻で出す。決定済み化は決定の目印", () => {
    const tl = meeting(
      [
        { at: 10, ops: [addNode("a", "root", "議題", "A"), addNode("p", "n1", "論点", "どうするか")] },
        { at: 40, ops: [addNode("t", "n1", "TODO", "資料を送る")] },
        { at: 70, ops: [addNode("d", "n2", "決定", "これで行く")] },
      ],
      100,
    );
    const marks = reviewMarks(tl);
    expect([...marks].sort((x, y) => x.at - y.at)).toEqual([
      { at: 40, kind: "TODO" },
      { at: 70, kind: "決定" },
      { at: 70, kind: "決定" },
    ]);
  });

  it("議題・論点・要点・案の追加と、更新・移動・却下は目印にならない", () => {
    const tl = meeting(
      [
        { at: 10, ops: [addNode("a", "root", "議題", "A"), addNode("b", "root", "議題", "B")] },
        { at: 20, ops: [addNode("p", "n1", "論点", "論点"), addNode("k", "n1", "要点", "要点"), addNode("s", "n1", "案", "案")] },
        { at: 30, ops: [updateNode("n4", { text: "要点を直す" })] },
        { at: 40, ops: [{ op: "move", node: "n4", parent: "n2" }] },
        { at: 50, ops: [updateNode("n5", { planStatus: "却下" })] },
      ],
      100,
    );
    expect(reviewMarks(tl)).toEqual([]);
  });

  it("決定・TODO の更新や移動は目印にならない（追加の時刻の目印だけが残る）", () => {
    const tl = meeting(
      [
        { at: 10, ops: [addNode("a", "root", "議題", "A"), addNode("b", "root", "議題", "B"), addNode("t", "n1", "TODO", "送る")] },
        { at: 30, ops: [updateNode("n3", { text: "すぐ送る" })] },
        { at: 50, ops: [{ op: "move", node: "n3", parent: "n2" }] },
      ],
      100,
    );
    expect(reviewMarks(tl)).toEqual([{ at: 10, kind: "TODO" }]);
  });

  it("変わったことが無ければ目印は無い", () => {
    expect(reviewMarks(meeting([], 60))).toEqual([]);
  });
});

describe("マップだけの版の出来事（字幕が出ない）", () => {
  const remarkEnds = [5, 10, 20, 30, 40];

  it("元の出来事では、発言の end と end + 1 の時刻に字幕が出る（比べる対象が空ではない）", () => {
    const tl = buildReviewTimeline(events);
    for (const t of remarkEnds) expect(captionBubblesAt(tl, t), `t=${t}`).not.toEqual([]);
  });

  it.effect("マップだけの出来事では、すべての発言の end と end + 1 の時刻で、字幕が出ない", () => Effect.gen(function* () {
    const tl = buildReviewTimeline((yield* mapOnlyReviewEvents(events)));
    for (const t of remarkEnds) {
      expect(captionBubblesAt(tl, t), `t=${t}`).toEqual([]);
      expect(captionBubblesAt(tl, t + 1), `t=${t + 1}`).toEqual([]);
    }
  }));

  it.effect("マップだけの出来事では、時系列の根拠にも発言の文字を残さない", () => Effect.gen(function* () {
    const tl = buildReviewTimeline((yield* mapOnlyReviewEvents(events)));
    const texts = reviewTimelineSections(tl).flatMap((section) => section.entries.flatMap((entry) => entry.evidence.map((remark) => remark.text)));
    expect(texts.length).toBeGreaterThan(0);
    expect(new Set(texts)).toEqual(new Set([""]));
  }));

  it.effect("マップだけの出来事でも、反映の時刻・会議の長さ・各時刻のマップは元と同じ", () => Effect.gen(function* () {
    const original = buildReviewTimeline(events);
    const mapOnly = buildReviewTimeline((yield* mapOnlyReviewEvents(events)));

    expect(mapOnly.reflectionTimes).toEqual(original.reflectionTimes);
    expect(mapOnly.duration).toBe(original.duration);
    for (const t of [0, 9.9, 10, 25, 30, 40]) {
      const a = snapshotAt(original, t);
      const b = snapshotAt(mapOnly, t);
      expect(b.nodes, `t=${t}`).toEqual(a.nodes);
      expect(b.changes, `t=${t}`).toEqual(a.changes);
      expect(b.round, `t=${t}`).toBe(a.round);
      expect(b.now, `t=${t}`).toBe(a.now);
    }
  }));
});
