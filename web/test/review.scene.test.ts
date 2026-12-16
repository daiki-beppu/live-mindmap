import { HashMap, Option } from "effect";
import { click, expect as expectScene, findAll, given, Mount, scene, selector, Subscription, tap, textContent } from "./sceneHelper.ts";
import { describe, expect, it } from "vitest";
import { MapSurfaceMessage } from "../src/app/mapSurface/message.ts";
import { SlideCaptions } from "../src/app/sessionLayout/mount.ts";
import { ObserveMapSurface } from "../src/app/mapSurface/mount.ts";
import { makeContext } from "../src/app/review/context.ts";
import { init, type ReviewModel as Model, makeComponent, makeUpdate, snapshotOf } from "../src/app/review/main.ts";
import { foldView } from "../src/folding.ts";
import { layout } from "../src/layout.ts";
import { ReviewMessage } from "../src/app/review/message.ts";
import { ObserveSeekPointer } from "../src/app/review/mount.ts";
import { settle } from "./reviewHarness.ts";
import { attrOf, styleOf, type VNode } from "./sceneTree.ts";

const remark = (id: string, end: number, text: string) => ({ at: "x", type: "remark", remark: { id, track: "相手", start: end - 5, end, text } });
const add = (ref: string, parent: string, kind: string, text: string, evidence: string[]) => ({ op: "add", ref, parent, kind, text, evidence });
const diff = (fresh: string[], ops: unknown[]) => ({ at: "x", type: "diff", input: { recent: [], fresh, nodeCount: 0 }, ops, dropped: [] });
const events = [
  { at: "a", type: "start", title: "定例" },
  remark("r1", 10, "採用の話をします。"),
  diff(["r1"], [add("t1", "root", "議題", "採用", ["r1"])]),
  remark("r2", 30, "予算です。"),
  diff(["r2"], [add("t2", "root", "議題", "予算", ["r2"]), add("p1", "t2", "論点", "上限をどうするか", ["r2"])]),
];

const context = makeContext(events);
const app = makeComponent(context);
const update = makeUpdate(context);
const at = (time: number): Model => {
  const start = init(context);
  return { ...start, playback: { ...start.playback, time } };
};
const expectedIds = (time: number): string[] => foldView(snapshotOf(context, at(time)), undefined, null).nodes.map((n) => n.id);
const measuredAll = (time: number) => Mount.resolve(ObserveMapSurface, MapSurfaceMessage.MeasuredMapSurface({ width: 800, height: 600, cssNodeHeights: Object.fromEntries(expectedIds(time).map((id) => [id, 40])) }));
const renderedIds = (html: VNode): string[] =>
  findAll(html, "[data-node-id]").map((v) => attrOf(v, "data-node-id")!);

describe("見返しの Scene: 時刻のマップが表示面に出る", () => {
  it("用途つきの新しいログでは会議をタイムライン、solo をマップで開き、用途のない古いログはマップのままにする", () => {
    const opening = (usage?: "meeting" | "solo") => init(makeContext([{ type: "start", title: "定例", ...(usage === undefined ? {} : { usage }) }])).viewMode;
    expect(opening("meeting")).toBe("timeline");
    expect(opening("solo")).toBe("map");
    expect(opening()).toBe("map");
  });

  const supplementContext = () => makeContext([
    { type: "start", title: "定例" },
    remark("r1", 10, "サービス水準を決めます"),
    remark("r2", 10, "月間の稼働率を使います"),
    diff(["r1", "r2"], [add("t1", "root", "議題", "サービス水準", ["r1", "r2"])]),
    { type: "supplement", op: { op: "add", parent: "n1", text: "月間稼働率による目標", evidence: ["r2"], origin: "会議の中" }, category: "用語", term: "SLO", ms: 1, reflectedAt: 15 },
    { type: "supplement", op: { op: "delete", node: "n2" }, category: "用語", ms: 1, reflectedAt: 20 },
  ]);

  it.each([
    { from: 19, to: 20, button: "反映 1 つ進む", operation: "削除時刻へ進む" },
    { from: 15, to: 10, button: "反映 1 つ戻る", operation: "追加前へ戻る" },
  ])("補足を選んで同じ round の $operation と、親の選択表示と根拠へ切り替わる", ({ from, to, button }) => {
    const context = supplementContext();
    const start = init(context);
    const model = { ...start, playback: { ...start.playback, time: from } };
    const before = snapshotOf(context, model);
    const after = snapshotOf(context, { ...model, playback: { ...model.playback, time: to } });
    expect(before.round).toBe(after.round);
    expect(before.nodes.some((node) => node.id === "n2")).toBe(true);
    expect(after.nodes.some((node) => node.id === "n2")).toBe(false);
    scene(makeComponent(context), given(model),
      Mount.resolve(ObserveMapSurface, MapSurfaceMessage.MeasuredMapSurface({ width: 800, height: 600, cssNodeHeights: { root: 40, n1: 40, n2: 40 } })),
      settle,
      expectScene(selector('[data-node-id="n2"] button.map-node__button')).toExist(),
      Mount.resolve(ObserveMapSurface, MapSurfaceMessage.ClickedNodeButton({ nodeId: "n2", clientX: 0, clientY: 0 })),
      settle,
      expectScene(selector('[data-node-id="n2"] .map-node')).toHaveClass("map-node--selected"),
      expectScene(selector(".evidence__text")).toHaveText("月間稼働率による目標"),
      expectScene(selector(".evidence__remark-text")).toHaveText("月間の稼働率を使います"),
      click(selector(`[aria-label="${button}"]`)),
      settle,
      expectScene(selector('[aria-label="時刻"]')).toHaveAttr("aria-valuenow", String(to)),
      expectScene(selector('[data-node-id="n2"]')).toBeAbsent(),
      expectScene(selector('[data-node-id="n1"] .map-node')).toHaveClass("map-node--selected"),
      expectScene(selector(".evidence__text")).toHaveText("サービス水準"),
      tap((sim) => expect(findAll(sim.html, ".evidence__remark-text").map(textContent)).toEqual(["サービス水準を決めます", "月間の稼働率を使います"])),
    );
  });

  it("判断軸を一度表示し、通知を表示しない", () => {
    const withCriteria = makeContext([{ type: "start", title: "定例", criteria: ["採用のしやすさ", "運用負荷"] }, ...events.slice(1)]);
    scene(makeComponent(withCriteria), given(init(withCriteria)), settle,
      tap((sim) => {
        expect(findAll(sim.html, ".criteria-strip")).toHaveLength(1);
        expect(findAll(sim.html, ".criteria-strip li").map(textContent)).toEqual(["採用のしやすさ", "運用負荷"]);
        expect(findAll(sim.html, ".discussion-notice")).toHaveLength(0);
      }));
  });
  it("時刻 10 のマップのノードだけが描かれ、測ると見える", () => {
    expect(expectedIds(10).length).toBeGreaterThan(0);
    scene(
      app,
      given(at(10)),
      Mount.expectExact(ObserveMapSurface, SlideCaptions, ObserveSeekPointer),
      tap((simulation) => expect(renderedIds(simulation.html).sort()).toEqual(expectedIds(10).sort())),
      measuredAll(10),
      expectScene(selector(`[data-node-id="${expectedIds(10)[0]}"]`)).not.toHaveStyle("visibility", "hidden"),
      settle,
    );
  });

  it("時刻 30 のマップは、時刻 10 より多くのノードを描く（時刻に追従する）", () => {
    expect(expectedIds(30).length).toBeGreaterThan(expectedIds(10).length);
    scene(
      app,
      given(at(30)),
      tap((simulation) => expect(renderedIds(simulation.html).sort()).toEqual(expectedIds(30).sort())),
      measuredAll(30),
      settle,
    );
  });

  it("最初の表示では画面とノードの寸法は未測定", () => {
    const m = init(context);
    expect(Option.isNone(m.mapSurface.size)).toBe(true);
    expect(HashMap.size(m.mapSurface.cssNodeHeights)).toBe(0);
  });

  it("タイムラインに切り替えると流れと根拠が出て、根拠を選ぶとその発言の時刻へ移る", () => {
    scene(
      app,
      given(at(30)),
      settle,
      expectScene(selector(".map-surface")).toExist(),
      click(selector('[aria-label="タイムラインを表示"]')),
      settle,
      expectScene(selector(".map-surface")).toBeAbsent(),
      expectScene(selector(".timeline")).toExist(),
      tap((sim) => {
        expect(findAll(sim.html, ".timeline__text").map(textContent)).toEqual(["採用", "予算", "上限をどうするか"]);
        expect(findAll(sim.html, ".timeline__quote").map(textContent)).toContain("採用の話をします。");
      }),
      click(selector(".timeline__evidence-button")),
      settle,
      expectScene(selector('[aria-label="時刻"]')).toHaveAttr("aria-valuenow", "5"),
    );
  });

  it("測定済みの後に目標の位置が変わる高さを再測定すると補間が始まり、Tick 500 の後に描く位置は新しい高さの layout になる", () => {
    const ids = expectedIds(30);
    const nodes = foldView(snapshotOf(context, at(30)), undefined, null).nodes;
    const base = Object.fromEntries(ids.map((id) => [id, 40]));
    const changed = { ...base, [ids[1]!]: 160 };
    const before = layout(nodes, base);
    const after = layout(nodes, changed);
    expect(ids.some((id) => before[id]!.y !== after[id]!.y)).toBe(true);
    const measure = (m: Model, cssNodeHeights: Record<string, number>): Model =>
      update(m, MapSurfaceMessage.MeasuredMapSurface({ width: 800, height: 600, cssNodeHeights })).model;
    const remeasured = measure(measure(at(30), base), changed);
    expect(Option.isSome(remeasured.mapSurface.motion)).toBe(true);
    const settledModel = update(remeasured, MapSurfaceMessage.TickedAnimationFrame({ deltaMs: 500 })).model;
    expect(Option.isNone(settledModel.mapSurface.motion)).toBe(true);
    scene(
      app,
      given(settledModel),
      Mount.resolve(ObserveMapSurface, MapSurfaceMessage.MeasuredMapSurface({ width: 800, height: 600, cssNodeHeights: changed })),
      tap((simulation) => {
        for (const w of findAll(simulation.html, "[data-node-id]")) {
          const id = attrOf(w, "data-node-id")!;
          const [x, y] = (styleOf(w).transform ?? "").match(/-?\d+(?:\.\d+)?/g)!.map(Number);
          expect([x, y]).toEqual([after[id]!.x, after[id]!.y]);
        }
      }),
      settle,
    );
  });
});
