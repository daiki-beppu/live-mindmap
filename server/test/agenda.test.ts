import { describe, expect, it } from "@effect/vitest";
import { Effect, Layer } from "effect";
import { agendaTextFromExport, isBlindspotEvent, logMetrics, makeSession, parseAgendaText, restoreSession, type Agenda, type LogEvent, type Op, type Remark } from "../src/core/index.ts";
import { supplementMetrics } from "../src/core/supplementMetrics.ts";
import { buildPrompt } from "../src/claudePrompt.ts";
import { embedReviewLog, mapOnlyReviewEvents, prepareReviewEvents, reviewSnapshot } from "../src/core/review.ts";
import { exportFiles } from "../src/core/export.ts";
import { collectLog, updaterLayer } from "./fixtures/sessionLayers.ts";
import { embeddedText, TEMPLATE } from "./fixtures/review.ts";

const agenda: Agenda = {
  purpose: "導入方針を決める",
  items: [
    { text: "現状確認", plannedMinutes: 5 },
    { text: "導入案の比較" },
    { text: "次の一手", plannedMinutes: 5 },
  ],
};

const spoken = (end: number): Remark => ({ id: `r${end}`, track: "相手", start: end - 1, end, text: "合成の発言です。" });
const agendaNotices = (events: readonly LogEvent[]) => events.filter((event) => event.type === "agenda-notice");

describe("--agenda のファイル形式", () => {
  it("目的・順序付きの議題・任意の予定時間を読む", () => {
    expect(parseAgendaText("目的: 導入方針を決める\n1. 現状確認 (5分)\n2. 導入案の比較\n3. 次の一手（10分）\n")).toEqual({
      ok: true,
      agenda: {
        purpose: "導入方針を決める",
        items: [
          { text: "現状確認", plannedMinutes: 5 },
          { text: "導入案の比較" },
          { text: "次の一手", plannedMinutes: 10 },
        ],
      },
    });
  });

  it("議題の下に論点を読み、初期ノードへ使える形に保つ", () => {
    expect(parseAgendaText("目的: 導入方針を決める\n1. 現状確認 (5分)\n  - 論点: 何を確認するか\n2. 導入案の比較\n  論点: 判断基準は何か\n")).toEqual({
      ok: true,
      agenda: {
        purpose: "導入方針を決める",
        items: [
          { text: "現状確認", plannedMinutes: 5, points: ["何を確認するか"] },
          { text: "導入案の比較", points: ["判断基準は何か"] },
        ],
      },
    });
  });

  it.effect("書式と重なる議題名も出力して読み戻せる", () => Effect.gen(function* () {
    const original = {
      purpose: "相談",
      items: [
        { text: "論点：予算", plannedMinutes: 5, points: ["上限は？"] },
        { text: "1. 進捗" },
        { text: "休憩（10分）" },
        { text: "議題:「確認」" },
      ],
    };
    const session = yield* makeSession({ title: "相談", agenda: original }).pipe(Effect.provide(Layer.merge(collectLog([]), updaterLayer(() => Effect.succeed({ ops: [] })))));
    const result = agendaTextFromExport(yield* session.exportJson);
    if (!result.ok) throw new Error(result.reason);
    expect(parseAgendaText(result.text)).toEqual({ ok: true, agenda: original });
  }));

  it.each([
    ["空の論点", "目的: 相談\n方針\n  - 論点： ", "3 行目の論点が空"],
    ["目的がない", "現状確認\n導入案の比較", "1 行目"],
    ["議題がない", "目的: 決める", "1 行以上の議題"],
    ["番号のみ", "目的: 決める\n1. ", "議題名が空"],
    ["空行後の負の時間", "目的: 決める\n\n比較 (-5分)", "3 行目の予定時間"],
    ["小数の時間", "目的: 決める\n比較 (1.5分)", "1 分以上"],
    ["予定時間が0分", "目的: 決める\n現状確認 (0分)", "1 分以上"],
    ["議題の前の論点", "目的: 決める\n論点: 何を決めるか\n現状確認", "論点の前に議題"],
  ])("%sは理由を付けて断る", (_, input, reason) => {
    const parsed = parseAgendaText(input);
    expect(parsed.ok).toBe(false);
    if (!parsed.ok) expect(parsed.reason).toContain(reason);
  });
});

describe("事前の目的と議題", () => {
  it.effect("発言前からマップに並び、最初の差分更新にも同じ目的と議題が渡る", () => Effect.gen(function* () {
    const events: LogEvent[] = [];
    const inputs: Parameters<typeof buildPrompt>[0][] = [];
    const session = yield* makeSession({ title: "合成会議", agenda }).pipe(Effect.provide(Layer.merge(
      collectLog(events),
      updaterLayer((input) => Effect.sync(() => {
        inputs.push(input);
        return { ops: [] };
      })),
    )));
    const before = yield* session.snapshot;
    expect(before.nodes.map((node) => [node.id, node.kind, node.text])).toEqual([
      ["root", "会議", "合成会議"],
      ["n1", "議題", "現状確認"],
      ["n2", "議題", "導入案の比較"],
      ["n3", "議題", "次の一手"],
    ]);
    expect(before.nodes[0]).toHaveProperty("purpose", agenda.purpose);
    expect(before.nodes[1]).toMatchObject({ agendaIndex: 1, plannedMinutes: 5, evidence: [] });
    expect(before.nodes[2]).toMatchObject({ agendaIndex: 2, evidence: [] });
    expect(before.nodes[3]).toMatchObject({ agendaIndex: 3, plannedMinutes: 5 });

    yield* session.push(spoken(1));
    yield* session.idle;
    expect(inputs).toHaveLength(1);
    expect(inputs[0]!.map.nodes.root).toHaveProperty("purpose", agenda.purpose);
    expect(inputs[0]!.map.order).toEqual(["root", "n1", "n2", "n3"]);
    const prompt = buildPrompt(inputs[0]!);
    expect(prompt).toContain("会議の目的と事前の議題");
    expect(prompt).toContain("目的: 導入方針を決める");
    expect(prompt).toContain("n1 現状確認（予定5分）");
    expect(events.find((event) => event.type === "start")).toMatchObject({ agenda });
  }));

  it.effect("議題に添えた論点を初期ノードにし、solo の用途を差分更新とログへ保持する", () => Effect.gen(function* () {
    const events: LogEvent[] = [];
    const inputs: Parameters<typeof buildPrompt>[0][] = [];
    const withPoints: Agenda = { purpose: "導入方針を決める", items: [{ text: "現状確認", points: ["何を確認するか"] }] };
    const session = yield* makeSession({ title: "壁打ち", usage: "solo", agenda: withPoints }).pipe(Effect.provide(Layer.merge(
      collectLog(events),
      updaterLayer((input) => Effect.sync(() => {
        inputs.push(input);
        return { ops: [{ op: "update" as const, node: "n2", text: "対象は何か", evidence: ["r1"] }] };
      })),
    )));
    const before = yield* session.snapshot;
    expect(before.nodes.map((node) => [node.id, node.kind, node.parent, node.text])).toEqual([
      ["root", "会議", null, "壁打ち"],
      ["n1", "議題", "root", "現状確認"],
      ["n2", "論点", "n1", "何を確認するか"],
    ]);
    expect(agendaTextFromExport(yield* session.exportJson)).toEqual({
      ok: true,
      text: "目的: 導入方針を決める\n現状確認\n  - 論点: 何を確認するか\n",
    });
    yield* session.push(spoken(1));
    yield* session.idle;
    expect(inputs[0]).toMatchObject({ usage: "solo" });
    expect(events.find((event) => event.type === "start")).toMatchObject({ usage: "solo" });

    expect((yield* logMetrics(events)).rewrites).toBe(1);
    yield* supplementMetrics([], events);

    const restoredInputs: Parameters<typeof buildPrompt>[0][] = [];
    const restored = yield* restoreSession(events.map((event) => JSON.parse(JSON.stringify(event)))).pipe(Effect.provide(Layer.merge(
      collectLog([]),
      updaterLayer((input) => Effect.sync(() => {
        restoredInputs.push(input);
        return { ops: [] };
      })),
    )));
    yield* restored.push(spoken(2));
    yield* restored.idle;
    expect(restoredInputs[0]).toMatchObject({ usage: "solo" });
  }));

  it.effect("予定を10分過ぎた発言時刻で一度だけ通知し、復元後は重ねない", () => Effect.gen(function* () {
    const events: LogEvent[] = [];
    const layer = Layer.merge(collectLog(events), updaterLayer(() => Effect.succeed({ ops: [] })));
    const session = yield* makeSession({ title: "合成会議", agenda }).pipe(Effect.provide(layer));
    const advance = Effect.fnUntraced(function* (end: number) {
      yield* session.push(spoken(end));
      yield* session.idle;
    });
    yield* advance(899);
    expect(agendaNotices(events)).toHaveLength(0);
    yield* advance(900);
    expect(agendaNotices(events)).toEqual([
      { type: "agenda-notice", agendaId: "n1", at: 900, text: "「現状確認」が予定時間を超えています（超過10分）。次の議題へ進むか確認しませんか" },
    ]);

    const restoredEvents: LogEvent[] = [];
    const restored = yield* restoreSession(events.map((event) => JSON.parse(JSON.stringify(event)))).pipe(Effect.provide(Layer.merge(
      collectLog(restoredEvents),
      updaterLayer(() => Effect.succeed({ ops: [] })),
    )));
    yield* restored.push(spoken(1200));
    yield* restored.idle;
    expect(agendaNotices(restoredEvents)).toHaveLength(0);
  }));

  it.effect("進行中の議題を削除した時刻から次の議題を計測し、復元後も通知する", () => Effect.gen(function* () {
    const events: LogEvent[] = [];
    const timed = { ...agenda, items: [agenda.items[0]!, agenda.items[2]!] };
    const session = yield* makeSession({ title: "合成会議", agenda: timed }).pipe(Effect.provide(Layer.merge(
      collectLog(events),
      updaterLayer(() => Effect.succeed({ ops: [{ op: "delete", node: "n1" }] })),
    )));
    yield* session.push(spoken(100));
    yield* session.idle;
    const resumed: LogEvent[] = [];
    const restored = yield* restoreSession(events).pipe(Effect.provide(Layer.merge(
      collectLog(resumed),
      updaterLayer(() => Effect.succeed({ ops: [] })),
    )));
    yield* restored.push(spoken(999));
    yield* restored.idle;
    expect(agendaNotices(resumed)).toHaveLength(0);
    yield* restored.push(spoken(1000));
    yield* restored.idle;
    expect(agendaNotices(resumed)).toEqual([expect.objectContaining({ agendaId: "n2", at: 1000 })]);
  }));

  it.effect("予定時間のない議題だけなら、長く続いても通知しない", () => Effect.gen(function* () {
    const events: LogEvent[] = [];
    const untimed: Agenda = { purpose: "共有する", items: [{ text: "近況共有" }, { text: "自由な相談" }] };
    const session = yield* makeSession({ title: "合成会議", agenda: untimed }).pipe(Effect.provide(Layer.merge(
      collectLog(events),
      updaterLayer(() => Effect.succeed({ ops: [] })),
    )));
    yield* session.push(spoken(2000));
    yield* session.idle;
    expect(agendaNotices(events)).toHaveLength(0);
  }));

  it.effect("予定時間のない議題では通知せず、済みになった次の議題は閉じた時刻から測る", () => Effect.gen(function* () {
    const events: LogEvent[] = [];
    let nextOps: Op[] = [];
    const session = yield* makeSession({ title: "合成会議", agenda }).pipe(Effect.provide(Layer.merge(
      collectLog(events),
      updaterLayer(() => Effect.succeed({ ops: nextOps })),
    )));
    const advance = Effect.fnUntraced(function* (end: number, ops: Op[] = []) {
      nextOps = ops;
      yield* session.push(spoken(end));
      yield* session.idle;
      nextOps = [];
    });
    yield* advance(100, [{ op: "close", node: "n1" }]);
    yield* advance(200, [{ op: "close", node: "n2" }]);
    yield* advance(1099);
    expect(agendaNotices(events)).toHaveLength(0);
    yield* advance(1100);
    expect(agendaNotices(events)).toEqual([
      expect.objectContaining({ agendaId: "n3", at: 1100, text: "「次の一手」が予定時間を超えています（超過10分）。次の議題へ進むか確認しませんか" }),
    ]);
  }));



  it.effect("通知のあるセッションのJSON・Markdown・見返しには通知情報を含めない", () => Effect.gen(function* () {
    const events: LogEvent[] = [];
    const session = yield* makeSession({ title: "合成会議", agenda }).pipe(Effect.provide(Layer.merge(
      collectLog(events),
      updaterLayer(() => Effect.succeed({ ops: [] })),
    )));
    yield* session.push(spoken(900));
    yield* session.idle;
    expect(agendaNotices(events)).toHaveLength(1);
    const withoutNotice = events.filter((event) => event.type !== "agenda-notice" && !isBlindspotEvent(event));
    expect(JSON.parse(embeddedText(embedReviewLog(TEMPLATE, yield* prepareReviewEvents(events))))).toEqual(withoutNotice);
    expect(reviewSnapshot((yield* mapOnlyReviewEvents(events)))).toEqual(reviewSnapshot((yield* mapOnlyReviewEvents(withoutNotice))));
    expect((yield* mapOnlyReviewEvents(events))).toEqual((yield* mapOnlyReviewEvents(withoutNotice)));
    const restored = yield* restoreSession(withoutNotice).pipe(Effect.provide(Layer.merge(collectLog([]), updaterLayer(() => Effect.succeed({ ops: [] })))));
    expect(yield* session.snapshot).toEqual(yield* restored.snapshot);
    const files = exportFiles(yield* session.exportJson);
    expect(files["map.md"]).toContain("目的：導入方針を決める");
    expect(files["map.md"]).toContain("現状確認（予定5分）");
    expect(files["map.drawnix"]).toContain("予定5分");
    expect(files).toEqual(exportFiles(yield* restored.exportJson));
  }));

  it.effect("前の議題を閉じる前に次の議題へ内容が付くと、触れた時刻から次の議題を進行中にする", () => Effect.gen(function* () {
    const events: LogEvent[] = [];
    let nextOps: Op[] = [];
    const session = yield* makeSession({ title: "合成会議", agenda }).pipe(Effect.provide(Layer.merge(
      collectLog(events),
      updaterLayer(() => Effect.succeed({ ops: nextOps })),
    )));
    const advance = Effect.fnUntraced(function* (end: number, ops: Op[] = []) {
      nextOps = ops;
      yield* session.push(spoken(end));
      yield* session.idle;
      nextOps = [];
    });
    yield* advance(100, [{ op: "add", ref: "x", parent: "n3", kind: "要点", text: "宿題の共有", evidence: ["r100"] }]);
    yield* advance(999);
    expect(agendaNotices(events)).toHaveLength(0);
    yield* advance(1000);
    expect(agendaNotices(events)).toEqual([
      expect.objectContaining({ agendaId: "n3", at: 1000 }),
    ]);
  }));

  it.effect("前の議題へ戻ると、その時刻から進行中の議題として測り直す", () => Effect.gen(function* () {
    const events: LogEvent[] = [];
    let nextOps: Op[] = [];
    const session = yield* makeSession({ title: "合成会議", agenda }).pipe(Effect.provide(Layer.merge(
      collectLog(events),
      updaterLayer(() => Effect.succeed({ ops: nextOps })),
    )));
    const advance = Effect.fnUntraced(function* (end: number, ops: Op[] = []) {
      nextOps = ops;
      yield* session.push(spoken(end));
      yield* session.idle;
      nextOps = [];
    });
    yield* advance(100, [{ op: "add", ref: "x", parent: "n3", kind: "要点", text: "宿題の共有", evidence: ["r100"] }]);
    yield* advance(200, [{ op: "add", ref: "y", parent: "n1", kind: "要点", text: "現状へ戻る", evidence: ["r200"] }]);
    yield* advance(1099);
    expect(agendaNotices(events)).toHaveLength(0);
    yield* advance(1100);
    expect(agendaNotices(events)).toEqual([
      expect.objectContaining({ agendaId: "n1", at: 1100 }),
    ]);
  }));

});
