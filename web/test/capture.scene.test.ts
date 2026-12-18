import { Effect, Option } from "effect";
import { View } from "effect/ui";
import { HtmlScene } from "effect/ui/html/testing";
import { Locator } from "effect/ui/testing";
import { describe, expect, it } from "vitest";
import { CAPTURE_OVERFLOW_ATTRIBUTE, CAPTURE_READY_ATTRIBUTE } from "../../server/src/core/capture.ts";
import type { Snapshot, SnapshotNode, SpeakerNames } from "../../server/src/core/index.ts";
import { StillSurface, StillSurfaceEvents } from "../src/app/mapSurface/still.ts";
import { Component } from "../src/app/capture/main.ts";
import { MapSurfaceMessage } from "../src/app/mapSurface/message.ts";
import { ObserveMapSurface } from "../src/app/mapSurface/mount.ts";
import { layout, NODE_WIDTH } from "../src/layout.ts";
import { getViewportForBounds } from "./fixtures/xyflowReference.ts";

const node = (id: string, parent: string | null, kind: Exclude<SnapshotNode["kind"], "補足">, text: string, extra: Partial<Exclude<SnapshotNode, { kind: "補足" }>> = {}): Exclude<SnapshotNode, { kind: "補足" }> => ({
  id,
  parent,
  kind,
  text,
  evidence: parent ? ["r1"] : [],
  ...extra,
});
const snap = (nodes: SnapshotNode[], extra: Partial<Snapshot> = {}): Snapshot => ({ nodes, round: 3, changes: [], remarks: [], ...extra });

const nodes = (): SnapshotNode[] => [
  node("root", null, "会議", "定例"),
  node("A", "root", "議題", "予算"),
  node("P", "A", "論点", "上限をどうするか", { pointStatus: "未決" }),
  node("D", "A", "案", "月額制", { planStatus: "却下" }),
];
const HEIGHTS = { root: 40, A: 64, P: 88, D: 52 };
const SIZE = { width: 800, height: 600 };

type CaptureScene = { frame: HtmlScene.Steps<typeof Component>; surface: HtmlScene.Steps<typeof StillSurface> };

const runScene = (snapshot: Snapshot, fn: (s: CaptureScene) => void, speakerNames: SpeakerNames = {}) =>
  Effect.gen(function* () {
    const frame = yield* HtmlScene.make(Component, { snapshot, speakerNames });
    const surface = yield* HtmlScene.make(StillSurface, { snapshot, speakerNames });
    fn({ frame, surface });
  }).pipe(Effect.scoped, Effect.runSync);

const measure = ({ frame, surface }: CaptureScene, cssNodeHeights: Record<string, number>, fits: Option.Option<boolean> = Option.some(true)) => {
  surface.mounted(ObserveMapSurface, MapSurfaceMessage.MeasuredMapSurface({ ...SIZE, cssNodeHeights }));
  const event = StillSurfaceEvents.MeasuredFit({ fits });
  surface.emitted(event);
  frame.childEmit(StillSurface, event);
};

const expectNoCaptureAttribute = (s: CaptureScene) => {
  s.frame.expect(Locator.attr(CAPTURE_READY_ATTRIBUTE)).toHaveCount(0);
  s.frame.expect(Locator.attr(CAPTURE_OVERFLOW_ATTRIBUTE)).toHaveCount(0);
};

describe("撮影の Scene: ready / overflow の属性", () => {
  it("判断軸を指定順に一度表示し、通知を表示しない", () => {
    runScene(snap(nodes(), { criteria: ["採用のしやすさ", "運用負荷"] }), (s) => {
      measure(s, HEIGHTS);
      s.surface.expect(Locator.className("criteria-strip")).toHaveCount(1);
      const items = Locator.all(s.surface.view as any, Locator.inside(Locator.className("criteria-strip"), Locator.tag("li")));
      expect(items.map((node) => View.textOf(node as any))).toEqual(["採用のしやすさ", "運用負荷"]);
      s.surface.expect(Locator.className("discussion-notice")).toHaveCount(0);
    });
  });

  it("属性の名前は server と共有する名前そのもの（data-capture-ready / data-capture-overflow）", () => {
    expect(CAPTURE_READY_ATTRIBUTE).toBe("data-capture-ready");
    expect(CAPTURE_OVERFLOW_ATTRIBUTE).toBe("data-capture-overflow");
  });

  it("案の提案者と TODO の担当を、渡した話者名で描き、名前の無い話者はラベルのままにする", () => {
    const peopleNodes = [
      node("root", null, "会議", "定例"),
      node("P", "root", "案", "週 1", { proposer: "相手 B" }),
      node("T", "root", "TODO", "資料を送る", { assigneeSpeaker: "相手 B", due: "10/15" }),
      node("U", "root", "TODO", "会場を押さえる", { assigneeSpeaker: "相手 C" }),
    ];
    runScene(snap(peopleNodes), (s) => {
      measure(s, { root: 40, P: 52, T: 52, U: 52 });
      const people = Locator.all(s.surface.view as any, Locator.className("map-node__person"));
      expect(people.map((node) => View.textOf(node as any))).toEqual(["— 田中", "→ 田中 · 10/15", "→ 相手 C"]);
    }, { "相手 B": "田中" });
  });

  it("実測の前は、ready も overflow も付かない", () => {
    runScene(snap(nodes()), (s) => {
      s.surface.expectMount(ObserveMapSurface());
      expectNoCaptureAttribute(s);
      measure(s, HEIGHTS);
    });
  });

  it("画面の大きさだけ分かって、ノードが 1 つも測れていない間は、付かない", () => {
    runScene(snap(nodes()), (s) => {
      measure(s, {}, Option.none());
      expectNoCaptureAttribute(s);
    });
  });

  it("一部のノードしか測れていない間は、付かない（全ノードが測られるまで待つ）", () => {
    runScene(snap(nodes()), (s) => {
      measure(s, { root: HEIGHTS.root, A: HEIGHTS.A }, Option.none());
      expectNoCaptureAttribute(s);
    });
  });

  it("全ノードが測られて全体が画面に入れば、ready だけが付く", () => {
    runScene(snap(nodes()), (s) => {
      measure(s, HEIGHTS);
      s.frame.expect(Locator.attr(CAPTURE_READY_ATTRIBUTE)).toHaveCount(1);
      s.frame.expect(Locator.attr(CAPTURE_OVERFLOW_ATTRIBUTE)).toHaveCount(0);
    });
  });

  it("ready のときの viewport は、全体を下限 0.02 で収めた値（getViewportForBounds）と一致する", () => {
    const all = nodes();
    const positions = layout(all, HEIGHTS);
    const rects = all.map((n) => ({ x: positions[n.id]!.x, y: positions[n.id]!.y, width: NODE_WIDTH, height: HEIGHTS[n.id as keyof typeof HEIGHTS] }));
    const left = Math.min(...rects.map((r) => r.x));
    const top = Math.min(...rects.map((r) => r.y));
    const bounds = { x: left, y: top, width: Math.max(...rects.map((r) => r.x + r.width)) - left, height: Math.max(...rects.map((r) => r.y + r.height)) - top };
    const expected = getViewportForBounds(bounds, SIZE.width, SIZE.height, 0.02, 2, 0.1);
    runScene(snap(all), (s) => {
      measure(s, HEIGHTS);
      const vp = Locator.all(s.surface.view as any, Locator.className("map-viewport"));
      expect(vp).toHaveLength(1);
      const transform = ((vp[0] as any).attrs?.style ?? "").match(/transform:\s*([^;]+)/)?.[1] ?? "";
      const nums = (transform.match(/-?\d+(?:\.\d+)?(?:e-?\d+)?/g) ?? []).map(Number);
      [expected.x, expected.y, expected.zoom].forEach((value, i) => expect(nums[i]).toBeCloseTo(value, 6));
    });
  });

  it("下限 0.02 まで縮めても全体が入らないときは、ready ではなく overflow だけが付く", () => {
    const tall = [node("root", null, "会議", "定例"), node("A", "root", "議題", "予算")];
    runScene(snap(tall), (s) => {
      measure(s, { root: 40, A: 100000 }, Option.some(false));
      s.frame.expect(Locator.attr(CAPTURE_OVERFLOW_ATTRIBUTE)).toHaveCount(1);
      s.frame.expect(Locator.attr(CAPTURE_READY_ATTRIBUTE)).toHaveCount(0);
    });
  });

  it("ノードが 0 件のスナップショットは、画面の大きさが分かれば ready になる", () => {
    runScene(snap([]), (s) => {
      measure(s, {});
      s.frame.expect(Locator.attr(CAPTURE_READY_ATTRIBUTE)).toHaveCount(1);
      s.frame.expect(Locator.attr(CAPTURE_OVERFLOW_ATTRIBUTE)).toHaveCount(0);
    });
  });
});

describe("撮影の Scene: 静止した 1 枚（強調・丸・選択を描かない）", () => {
  const changed = (): Snapshot =>
    snap(
      [
        node("root", null, "会議", "定例"),
        node("A", "root", "議題", "予算", { talkStatus: "済み" }),
        node("A1", "A", "論点", "済みの議題の中の論点", { pointStatus: "未決" }),
        node("P", "A", "論点", "上限をどうするか", { pointStatus: "未決" }),
        node("D", "A", "案", "月額制", { planStatus: "却下" }),
      ],
      { currentTopic: "A", changes: [{ round: 3, at: 30, change: "追加", node: "P", kind: "論点", text: "上限をどうするか" }] },
    );
  const HEIGHTS_CHANGED = { root: 40, A: 64, A1: 60, P: 88, D: 52 };

  it("最新の反映で変わったノードがあっても、点滅のクラスは付かず、済みの議題も畳まずに全ノードを描く", () => {
    runScene(changed(), (s) => {
      measure(s, HEIGHTS_CHANGED);
      s.surface.expect(Locator.className("map-node--blink")).toHaveCount(0);
      s.surface.expect(Locator.className("map-node--folded")).toHaveCount(0);
      s.surface.expect(Locator.className("map-node--selected")).toHaveCount(0);
      s.surface.expect(Locator.className("map-node__count")).toHaveCount(0);
      s.surface.expect(Locator.className("map-node-slot")).toHaveCount(5);
      for (const id of Object.keys(HEIGHTS_CHANGED)) s.surface.expect(Locator.attr("data-node-id", id)).toHaveCount(1);
      s.frame.expect(Locator.attr(CAPTURE_READY_ATTRIBUTE)).toHaveCount(1);
    });
  });

  it("仮のノード・右の列・待機の表示は描かない", () => {
    runScene(changed(), (s) => {
      measure(s, HEIGHTS_CHANGED);
      for (const cls of ["draft-node", "side", "waiting", "map-node__fold-dot"]) s.surface.expect(Locator.className(cls)).toHaveCount(0);
      s.frame.expect(Locator.className("capture")).toHaveCount(1);
      s.surface.expect(Locator.className("map-surface")).toHaveCount(1);
    });
  });
});
