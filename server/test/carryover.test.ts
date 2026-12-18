import { describe, expect, it } from "@effect/vitest";
import { Effect, Layer } from "effect";
import { addCarryover, carryoverItemsFromExport, children, emptyMap, logMetrics, makeSession, restoreState, type ExportNode, type JsonExport, type LogEvent } from "../src/core/index.ts";
import { supplementMetrics } from "../src/core/supplementMetrics.ts";
import { collectLog, updaterLayer } from "./fixtures/sessionLayers.ts";

const node = (id: string, kind: Exclude<ExportNode["kind"], "補足">, text: string, init: Partial<ExportNode> = {}): ExportNode => ({
  id,
  kind,
  text,
  evidence: [],
  children: [],
  ...init,
} as ExportNode);

describe("前回セッションからの持ち越し", () => {
  it("未決の論点と未完了の TODO だけを抜き出し、決定済みの論点と完了済みの TODO は除く", () => {
    const exp: JsonExport = {
      speakerNames: { "相手 A": "田中" },
      root: node("root", "会議", "前回", {
        children: [
          node("n1", "議題", "採用", {
            children: [
              node("n2", "論点", "面接は何回か", {
                pointStatus: "決定済み",
                children: [node("n3", "決定", "2 回にする")],
              }),
              node("n4", "論点", "評価基準を誰が決めるか", { pointStatus: "未決" }),
              node("n5", "TODO", "求人票を直す", { assignee: "佐藤", due: "来週" }),
              node("n6", "TODO", "日程を決める", { todoStatus: "完了" }),
            ],
          }),
          node("n7", "議題", "予算", {
            children: [
              node("n8", "TODO", "見積もりを取る", { todoStatus: "未完了", assigneeSpeaker: "相手 A" }),
              node("n9", "TODO", "予算を確認", { assigneeSpeaker: "相手 B" }),
            ],
          }),
        ],
      }),
    };

    expect(carryoverItemsFromExport(exp)).toEqual([
      { kind: "論点", text: "評価基準を誰が決めるか" },
      { kind: "TODO", text: "求人票を直す", assignee: "佐藤", due: "来週" },
      { kind: "TODO", text: "見積もりを取る", assignee: "田中" },
      { kind: "TODO", text: "予算を確認", assignee: "前回の相手 B" },
    ]);
  });

  it.effect("開始ログの持ち越しを、発言がなくても同じ枝へ復元する", () => Effect.gen(function* () {
    const carryover = {
      source: "前回",
      items: [
        { kind: "論点" as const, text: "評価基準を誰が決めるか" },
        { kind: "TODO" as const, text: "求人票を直す", assignee: "佐藤" },
      ],
    };
    const restored = yield* restoreState([{ type: "start", title: "今回", usage: "meeting", carryover }]);
    const branch = children(restored.map, "root").find((n) => n.text === "持ち越し")!;
    expect(children(restored.map, branch.id).map((n) => [n.kind, n.text])).toEqual([
      ["論点", "評価基準を誰が決めるか"],
      ["TODO", "求人票を直す"],
    ]);
    expect(restored.remarks).toEqual([]);
  }));

  it.effect("今回の決定と TODO 完了は今回の記録に残り、次の持ち越しから消える", () => Effect.gen(function* () {
    const carryover = {
      source: "前回",
      items: [
        { kind: "論点" as const, text: "評価基準を誰が決めるか" },
        { kind: "TODO" as const, text: "求人票を直す", assignee: "佐藤" },
      ],
    };
    const events: LogEvent[] = [];
    const update = () => Effect.succeed({
      ops: [
        { op: "add" as const, ref: "d1", parent: "n2", kind: "決定" as const, text: "佐藤が決める", evidence: ["r1"] },
        { op: "update" as const, node: "n3", todoStatus: "完了" as const, evidence: ["r1"] },
      ],
    });
    const session = yield* makeSession({ title: "今回", carryover }).pipe(Effect.provide(Layer.merge(updaterLayer(update), collectLog(events))));
    yield* session.push({ id: "r1", track: "相手", start: 0, end: 1, text: "評価基準は佐藤が決めることにして、求人票は直しました" });
    yield* session.idle;

    const snapshot = yield* session.snapshot;
    const exported = yield* session.exportJson;
    expect(snapshot.nodes.find((node) => node.id === "n2")).toMatchObject({ pointStatus: "決定済み" });
    expect(snapshot.nodes.find((node) => node.id === "n3")).toMatchObject({ todoStatus: "完了", evidence: ["r1"] });
    expect(snapshot.nodes.find((node) => node.kind === "決定")).toMatchObject({ parent: "n2", evidence: ["r1"] });
    expect(carryoverItemsFromExport(exported)).toEqual([]);
  }));

  it.effect("集計の再生でも持ち越し初期ノードを同じ id で作る", () => Effect.gen(function* () {
    const events: LogEvent[] = [
      {
        type: "start",
        title: "今回",
        carryover: { source: "前回", items: [{ kind: "論点", text: "評価基準を誰が決めるか" }] },
      },
      { type: "remark", remark: { id: "r1", track: "相手", start: 0, end: 1, text: "評価基準の確認対象を絞ります" } },
      {
        type: "diff",
        input: { recent: [], fresh: ["r1"], nodeCount: 2 },
        ops: [{ op: "update", node: "n2", text: "評価基準の確認対象は何か", evidence: ["r1"] }],
        dropped: [],
      },
    ];
    expect((yield* logMetrics(events)).rewrites).toBe(1);
    yield* supplementMetrics([], events);
  }));

  it("持ち越しの枝を最初のマップに作り、TODO は未完了として担当と期限を保つ", () => {
    const map = addCarryover(emptyMap("今回"), {
      source: "前回",
      items: [
        { kind: "論点", text: "評価基準を誰が決めるか" },
        { kind: "TODO", text: "求人票を直す", assignee: "佐藤", due: "来週" },
      ],
    });

    const branch = children(map, "root").find((n) => n.text === "持ち越し")!;
    expect(branch.kind).toBe("議題");
    expect(children(map, branch.id)).toEqual([
      expect.objectContaining({ kind: "論点", text: "評価基準を誰が決めるか", evidence: [] }),
      expect.objectContaining({ kind: "TODO", text: "求人票を直す", todoStatus: "未完了", assignee: "佐藤", due: "来週", evidence: [] }),
    ]);
  });
});
