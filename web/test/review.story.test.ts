import { Story } from "effect/ui/testing";
import { makeComponent } from "../src/app/review/main.ts";
import { INITIAL_VIEWING } from "../src/viewing.ts";
import { HashMap, Option, Schema } from "effect";
import { given, message, model, story } from "./storyHelper.ts";
import { describe, expect, it } from "vitest";
import type { Snapshot } from "../../server/src/core/index.ts";
import { makeContext } from "../src/app/review/context.ts";
import { restartedBlink, settleNotice } from "./reviewHarness.ts";
import { init, ReviewModel as Model, makeUpdate, snapshotOf, surfaceOf } from "../src/app/review/main.ts";
import { ReviewMessage as Message } from "../src/app/review/message.ts";
import { MapSurfaceMessage } from "../src/app/mapSurface/message.ts";
import { initialPlayback, PLAYBACK_RATES } from "../src/reviewPlayback.ts";
import { snapshotAt, topicNameOf } from "../../server/src/core/reviewTimeline.ts";
import { MapSurfaceModel, displayedPositions as mapSurfaceDisplayedPositions, update as mapSurfaceUpdate } from "../src/app/mapSurface/main.ts";
import { cameraFocus, fitViewport, screenPoint, USER_MAX_ZOOM } from "../src/camera.ts";
import { NODE_WIDTH } from "../src/layout.ts";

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
const restarted = restartedBlink;
const update = makeUpdate(context);
const at = (time: number): Model => {
  const start = init(context);
  return { ...start, playback: { ...start.playback, time } };
};
const topicsOf = (snapshot: Snapshot): string[] => snapshot.nodes.filter((n) => n.kind === "議題" || n.kind === "論点").map((n) => n.text);
const topicsAt = (time: number): string[] => topicsOf(snapshotOf(context, at(time)));

describe("見返しの Model: 本物の Schema で、再生の状態だけを持つ", () => {
  it("最初は会議の終わりの時刻で止まり、表示面は未測定（Option の None と空の HashMap）", () => {
    const m = init(context);
    expect(m.playback).toEqual(initialPlayback(30));
    expect(m.playback.time).toBe(30);
    expect(m.playback.playing).toBe(false);
    expect(Option.isNone(m.mapSurface.size)).toBe(true);
    expect(HashMap.size(m.mapSurface.cssNodeHeights)).toBe(0);
  });

  it("本物の Model は通り、壊した playback・null の size・素のオブジェクトの cssNodeHeights は通らない", () => {
    const is = Schema.is(Model);
    const m = init(context);
    expect(is(m)).toBe(true);
    expect(is({ ...m, playback: { ...m.playback, time: "10" } })).toBe(false);
    expect(is({ ...m, playback: { ...m.playback, playing: 1 } })).toBe(false);
    expect(is({ ...m, playback: { time: 10 } })).toBe(false);
    expect(is({ ...m, mapSurface: { ...m.mapSurface, size: null } })).toBe(false);
    expect(is({ ...m, mapSurface: { ...m.mapSurface, cssNodeHeights: { A: 40 } } })).toBe(false);
  });
});

describe("見返しの Snapshot: 時刻から導く", () => {
  it("時刻ごとに、その時刻までに反映されたマップになる（0・10・29・30）", () => {
    expect(topicsAt(0)).toEqual([]);
    expect(topicsAt(10)).toEqual(["採用"]);
    expect(topicsAt(29)).toEqual(["採用"]);
    expect(topicsAt(30)).toEqual(["採用", "予算", "上限をどうするか"]);
  });

  it("既存の snapshotAt と同じ結果（時間軸の規則を作り直していない）", () => {
    for (const time of [0, 10, 29, 30]) expect(snapshotOf(context, at(time))).toEqual(snapshotAt(context.timeline, time));
  });

});

describe("見返しの update: 反映の時刻への移動", () => {
  it("1 つの続いた Model の上で、前へ・次へと動かすと、時刻とその時刻の Snapshot が追従する", () => {
    const seen: string[][] = [];
    const record = (m: Model) => seen.push(topicsOf(snapshotOf(context, m)));
    story(
      (initial) => Story.make(makeComponent(context), { initial }),
      given(init(context)),
      model((m) => {
        expect(m.playback.time).toBe(30);
        record(m);
      }),
      message(Message.ClickedPrev()),
      model((m) => {
        expect(m.playback.time).toBe(10);
        record(m);
      }),
      message(Message.ClickedPrev()),
      model((m) => {
        expect(m.playback.time).toBe(10);
        record(m);
      }),
      message(Message.ClickedNext()),
      model((m) => {
        expect(m.playback.time).toBe(30);
        record(m);
      }),
      message(Message.ClickedNext()),
      model((m) => {
        expect(m.playback.time).toBe(30);
        record(m);
      }),
    );
    expect(seen).toEqual([["採用", "予算", "上限をどうするか"], ["採用"], ["採用"], ["採用", "予算", "上限をどうするか"], ["採用", "予算", "上限をどうするか"]]);
  });

  it("反映と反映の間の時刻からは、手前・先の反映の時刻へ動く", () => {
    story(
      (initial) => Story.make(makeComponent(context), { initial }),
      given(at(20)),
      message(Message.ClickedNext()),
      model((m) => expect(m.playback.time).toBe(30)),
    );
    story(
      (initial) => Story.make(makeComponent(context), { initial }),
      given(at(20)),
      message(Message.ClickedPrev()),
      model((m) => expect(m.playback.time).toBe(10)),
    );
  });

  it("最初の反映より前の時刻（0）から次へ動くと、最初の反映の時刻になる", () => {
    story(
      (initial) => Story.make(makeComponent(context), { initial }),
      given(at(0)),
      message(Message.ClickedNext()),
      model((m) => expect(m.playback.time).toBe(10)),
    );
  });

  it("時刻を動かしても playing・rate・muted・volume と表示面の実測は変わらず、未測定なら Command も無い", () => {
    const start = { ...at(30), playback: { time: 30, playing: true, rate: PLAYBACK_RATES[3]!, muted: true, volume: 0.4 } };
    const result = update(start, Message.ClickedPrev());
    expect(result.model.playback).toEqual({ time: 10, playing: true, rate: PLAYBACK_RATES[3], muted: true, volume: 0.4 });
    expect(result.model.mapSurface.size).toEqual(start.mapSurface.size);
    expect(result.model.mapSurface.cssNodeHeights).toEqual(start.mapSurface.cssNodeHeights);
    expect(result.commands ?? []).toEqual([]);
  });

  it("タイムラインに切り替え、タイムラインの項目の時刻へそのまま移動する", () => {
    const switched = update(init(context), Message.SelectedViewMode({ viewMode: "timeline" }));
    expect(switched.model.viewMode).toBe("timeline");

    const jumped = update(switched.model, Message.JumpedToTime({ time: 5 }));
    expect(jumped.model.playback.time).toBe(5);
    expect(jumped.model.viewMode).toBe("timeline");
  });
});

describe("見返しの update: 表示面の実測", () => {
  it("MeasuredMapSurface で、画面の大きさとノードの高さが入り、再生の状態は変わらない", () => {
    story(
      (initial) => Story.make(makeComponent(context), { initial }),
      given(at(10)),
      message(MapSurfaceMessage.MeasuredMapSurface({ width: 800, height: 600, cssNodeHeights: { root: 40, t1: 64 } })),
      model((m) => {
        expect(m.mapSurface.size).toEqual(Option.some({ width: 800, height: 600 }));
        expect(Object.fromEntries(HashMap.toEntries(m.mapSurface.cssNodeHeights))).toEqual({ root: 40, t1: 64 });
        expect(m.playback).toEqual(at(10).playback);
      }),
    );
  });

  it("実測の後に時刻を動かしても、実測は残り、Snapshot は新しい時刻のものになる", () => {
    story(
      (initial) => Story.make(makeComponent(context), { initial }),
      given(at(10)),
      message(MapSurfaceMessage.MeasuredMapSurface({ width: 800, height: 600, cssNodeHeights: { root: 40 } })),
      message(Message.ClickedNext()),
      restarted,
      model((m) => {
        expect(m.playback.time).toBe(30);
        expect(m.mapSurface.size).toEqual(Option.some({ width: 800, height: 600 }));
        expect(HashMap.has(m.mapSurface.cssNodeHeights, "root")).toBe(true);
        expect(topicsOf(snapshotOf(context, m))).toEqual(["採用", "予算", "上限をどうするか"]);
      }),
    );
  });
});

describe("見返しの update: 表示面の見る状態", () => {
  it("初期は自動のカメラ・選択なしで、本物の Model に通る", () => {
    expect(init(context).mapSurface.viewing).toEqual(INITIAL_VIEWING);
    expect(init(context).mapSurface.camera.mode).toBe("auto");
    expect(Schema.is(Model)(init(context))).toBe(true);
  });

  it("狭い幅で開くと（Flags の startsNarrow）、右の列と字幕を隠して始める。広い幅では両方出して始める", () => {
    const narrow = init(context, { startsNarrow: true });
    expect(narrow.mapSurface.viewing).toEqual({ ...INITIAL_VIEWING, sideHidden: true });
    expect(narrow.mapSurface.camera.mode).toBe("auto");
    expect(narrow.captionsHidden).toBe(true);
    expect(Schema.is(Model)(narrow)).toBe(true);
    const wide = init(context, { startsNarrow: false });
    expect(wide).toEqual(init(context));
    expect(wide.captionsHidden).toBe(false);
  });

  it("表示面のノードを click して選ぶと mapSurface.viewing に入り、時刻を動かしても残る", () => {
    story(
      (initial) => Story.make(makeComponent(context), { initial }),
      given(at(30)),
      message(MapSurfaceMessage.ClickedNodeButton({ nodeId: "t2", clientX: 0, clientY: 0 })),
      model((m) => { expect(m.mapSurface.viewing).toEqual({ ...INITIAL_VIEWING, selection: Option.some({ id: "t2", byKey: false }) });
      expect(m.mapSurface.camera.mode).toBe("auto"); }),
      message(Message.ClickedPrev()),
      model((m) => {
        expect(m.playback.time).toBe(10);
        expect(m.mapSurface.viewing).toEqual({ ...INITIAL_VIEWING, selection: Option.some({ id: "t2", byKey: false }) });
        expect(m.mapSurface.camera.mode).toBe("auto");
      }),
    );
  });
});

describe("見返しの update: 表示面のカメラ", () => {
  const surface = (message: MapSurfaceMessage) => message;
  const measured = (m: Model): Model => update(m, surface(MapSurfaceMessage.MeasuredMapSurface({ width: 800, height: 600, cssNodeHeights: { root: 40, t1: 40, t2: 40, p1: 40 } }))).model;
  const scrolled = (m: Model): Model =>
    update(m, surface(MapSurfaceMessage.WheeledMapSurface({ x: 0, y: 0, deltaX: 40, deltaY: 100, deltaMode: 0, shiftKey: false, ctrlKey: false, metaKey: false, timeStamp: 0 }))).model;

  it("人が動かすと見る状態が manual になり、viewport と idleStamp が mapSurface に残る。人が時刻を動かすと自動に戻る", () => {
    const base = measured(at(30));
    story(
      (initial) => Story.make(makeComponent(context), { initial }),
      given(base),
      message(surface(MapSurfaceMessage.WheeledMapSurface({ x: 0, y: 0, deltaX: 40, deltaY: 100, deltaMode: 0, shiftKey: false, ctrlKey: false, metaKey: false, timeStamp: 0 }))),
      model((m) => {
        expect(m.mapSurface.camera.mode).toBe("manual");
        expect(m.mapSurface.camera.viewport.x).toBeCloseTo(base.mapSurface.camera.viewport.x - 20, 9);
        expect(m.mapSurface.camera.viewport.y).toBeCloseTo(base.mapSurface.camera.viewport.y - 50, 9);
        expect(m.mapSurface.idleStamp).not.toBe(base.mapSurface.idleStamp);
      }),
      settleNotice,
      message(Message.ClickedPrev()),
      restarted,
      model((m) => {
        expect(m.playback.time).toBe(10);
        expect(m.mapSurface.camera.mode).toBe("auto");
      }),
      settleNotice,
    );
  });

  it("止めている間に 10 秒が過ぎる（ElapsedIdleTime）と、自動に戻り、viewport は寄せ直される", () => {
    const moved = scrolled(measured(at(30)));
    expect(moved.mapSurface.camera.mode).toBe("manual");
    story(
      (initial) => Story.make(makeComponent(context), { initial }),
      given(moved),
      message(surface(MapSurfaceMessage.ElapsedIdleTime())),
      model((m) => {
        expect(m.mapSurface.viewing).toEqual(INITIAL_VIEWING);
        expect(m.mapSurface.camera.mode).toBe("auto");
        expect(m.mapSurface.camera.viewport).not.toEqual(moved.mapSurface.camera.viewport);
      }),
      settleNotice,
    );
  });

  it("自動のままなら、ElapsedIdleTime は何も変えない", () => {
    const base = measured(at(30));
    story(
      (initial) => Story.make(makeComponent(context), { initial }),
      given(base),
      message(surface(MapSurfaceMessage.ElapsedIdleTime())),
      model((m) => {
        expect(m.mapSurface.viewing).toEqual(INITIAL_VIEWING);
        expect(m.mapSurface.camera.mode).toBe("auto");
        expect(m.mapSurface.camera.viewport).toEqual(base.mapSurface.camera.viewport);
      }),
    );
  });

  const expectedAfter = (before: Model, to: number) =>
    mapSurfaceUpdate(
      mapSurfaceUpdate({ mode: "review", snapshot: snapshotAt(context.timeline, before.playback.time), speakerNames: {}, ...before.mapSurface }, MapSurfaceMessage.ChangedSnapshot({ snapshot: snapshotAt(context.timeline, to) })).model,
      MapSurfaceMessage.TickedAnimationFrame({ deltaMs: 500 }),
    ).model;
  const expectFollowed = (before: Model, after: Model, to: number) => {
    const expected = expectedAfter(before, to);
    expect(after.playback.time).toBe(to);
    expect(after.mapSurface.camera.viewport.x).toBeCloseTo(expected.camera.viewport.x, 9);
    expect(after.mapSurface.camera.viewport.y).toBeCloseTo(expected.camera.viewport.y, 9);
    expect(after.mapSurface.camera.viewport.zoom).toBeCloseTo(expected.camera.viewport.zoom, 9);
    expect(after.mapSurface.camera.viewport).not.toEqual(before.mapSurface.camera.viewport);
  };

  it("自動・測定済みで prev すると、viewport が移動先の Snapshot へ寄せ直される", () => {
    const before = measured(at(30));
    expect(topicNameOf(snapshotOf(context, before))).not.toBe(topicNameOf(snapshotAt(context.timeline, 10)));
    story((initial) => Story.make(makeComponent(context), { initial }), given(before), message(Message.ClickedPrev()), restarted, model((m) => expectFollowed(before, m, 10)));
  });

  it("自動・測定済みで next すると、viewport が移動先の Snapshot へ寄せ直される", () => {
    const before = measured(at(10));
    story((initial) => Story.make(makeComponent(context), { initial }), given(before), message(Message.ClickedNext()), restarted, model((m) => expectFollowed(before, m, 30)));
  });

  it("自動・測定済みで再生が進んで Snapshot が変わると（TickedFrame）、viewport が寄せ直される", () => {
    const start = measured(at(5));
    const before = { ...start, playback: { ...start.playback, playing: true, rate: 1 } };
    story((initial) => Story.make(makeComponent(context), { initial }), given(before), message(Message.TickedFrame({ ms: 5000 })), restarted, model((m) => expectFollowed(before, m, 10)));
  });

  it("自動・測定済みで曲が終わると（EndedAudio）、viewport が寄せ直される", () => {
    const start = measured(at(10));
    const before = { ...start, playback: { ...start.playback, playing: true, rate: 1 } };
    story((initial) => Story.make(makeComponent(context), { initial }), given(before), message(Message.EndedAudio()), restarted, model((m) => expectFollowed(before, m, 30)));
  });

  it("Snapshot が変わらない時刻変更と、時刻を変えない操作では mapSurface を変えない", () => {
    const before = measured(at(10));
    const start = { ...before, playback: { ...before.playback, playing: true, rate: 1 } };
    story((initial) => Story.make(makeComponent(context), { initial }), given(start), message(Message.TickedFrame({ ms: 19000 })), model((m) => {
      expect(m.playback.time).toBe(29);
      expect(m.mapSurface).toEqual(before.mapSurface);
    }));
    expect(update(before, Message.ClickedMute()).model.mapSurface).toEqual(before.mapSurface);
  });
});

describe("見返しの update: 開閉の後の最終配置とカメラ", () => {
  const ctx = makeContext([
    { at: "a", type: "start", title: "定例" },
    remark("r1", 10, "採用の話をします。"),
    diff(["r1"], [add("t1", "root", "議題", "採用", ["r1"]), add("q1", "t1", "論点", "一つ目", ["r1"]), add("q2", "t1", "論点", "二つ目", ["r1"])]),
    remark("r2", 30, "予算です。"),
    diff(["r2"], [add("t2", "root", "議題", "予算", ["r2"]), add("p1", "t2", "論点", "上限をどうするか", ["r2"])]),
  ]);
  const upd = makeUpdate(ctx);
  const surfaceOf = (m: Model): MapSurfaceModel => ({ mode: "review", snapshot: snapshotOf(ctx, m), speakerNames: {}, ...m.mapSurface });
  const got = (message: MapSurfaceMessage) => message;
  const idOf = (text: string): string => snapshotAt(ctx.timeline, 30).nodes.find((n) => n.text === text)!.id;
  const T1 = idOf("採用");
  const HEIGHTS = { root: 40, [T1]: 40, [idOf("一つ目")]: 40, [idOf("二つ目")]: 200, [idOf("予算")]: 40, [idOf("上限をどうするか")]: 40 };
  const measureMsg = (cssNodeHeights: Record<string, number> = HEIGHTS) => got(MapSurfaceMessage.MeasuredMapSurface({ width: 800, height: 600, cssNodeHeights }));
  const keyMsg = (k: "F") => got(MapSurfaceMessage.PressedViewKey({ key: k, metaKey: false, ctrlKey: false, altKey: false }));
  const wheelMsg = got(MapSurfaceMessage.WheeledMapSurface({ x: 0, y: 0, deltaX: 40, deltaY: 100, deltaMode: 0, shiftKey: false, ctrlKey: false, metaKey: false, timeStamp: 0 }));
  const clickDot = (nodeId: string) => got(MapSurfaceMessage.ClickedFoldDot({ nodeId }));
  const run = (start: Model, ...messages: Message[]): Model => messages.reduce((m, next) => upd(m, next).model, start);
  const tick = (deltaMs: number) => got(MapSurfaceMessage.TickedAnimationFrame({ deltaMs }));
  const initial = (): Model => {
    const start = init(ctx);
    return { ...start, playback: { ...start.playback, time: 30 } };
  };
  const drawnAt = (m: Model, id: string) => {
    const surface = surfaceOf(m);
    return screenPoint(surface.camera.viewport, mapSurfaceDisplayedPositions(surface)[id]!);
  };
  const expectDrawnAt = (m: Model, id: string, point: { x: number; y: number }) => {
    const at = drawnAt(m, id);
    expect(at.x).toBeCloseTo(point.x, 6);
    expect(at.y).toBeCloseTo(point.y, 6);
  };
  const expectChildStartsMotion = (m: Model, message: MapSurfaceMessage) => {
    const child = mapSurfaceUpdate(surfaceOf(m), message).model;
    expect(Option.isSome(child.motion)).toBe(true);
    const target = mapSurfaceDisplayedPositions({ ...child, motion: Option.none() });
    const shown = mapSurfaceDisplayedPositions(child);
    expect(Object.keys(target).some((id) => Math.abs(target[id]!.x - shown[id]!.x) + Math.abs(target[id]!.y - shown[id]!.y) > 1e-3)).toBe(true);
  };

  it("止めている間（manual）に丸を押すと、押したノードの画面座標は押す前と同じ。補間の最中も終わった後も、位置を保っている間に高さが変わっても同じ", () => {
    const start = run(initial(), measureMsg(), wheelMsg);
    expect(start.mapSurface.camera.mode).toBe("manual");
    const point = drawnAt(start, T1);
    expectChildStartsMotion(start, clickDot(T1));
    story(
      (initial) => Story.make(makeComponent(ctx), { initial }),
      given(start),
      message(clickDot(T1)),
      model((m) => {
        expect(Option.isSome(m.mapSurface.motion)).toBe(true);
        expect(m.mapSurface.camera.viewport.zoom).toBe(start.mapSurface.camera.viewport.zoom);
        expectDrawnAt(m, T1, point);
      }),
      message(tick(250)),
      model((m) => {
        expect(Option.isSome(m.mapSurface.motion)).toBe(true);
        expectDrawnAt(m, T1, point);
      }),
      message(tick(250)),
      model((m) => {
        expect(Option.isNone(m.mapSurface.motion)).toBe(true);
        expectDrawnAt(m, T1, point);
      }),
      message(measureMsg({ ...HEIGHTS, [T1]: 120 })),
      model((m) => {
        expect(Option.isSome(m.mapSurface.motion)).toBe(true);
        expectDrawnAt(m, T1, point);
      }),
      message(tick(500)),
      model((m) => {
        expect(Option.isNone(m.mapSurface.motion)).toBe(true);
        expectDrawnAt(m, T1, point);
      }),
    );
    expectChildStartsMotion(run(start, clickDot(T1)), measureMsg({ ...HEIGHTS, [T1]: 120 }));
  });

  it("全体を見ている間（overview）の開閉も、押したノードの画面座標は押す前と同じ", () => {
    const start = run(initial(), measureMsg(), keyMsg("F"));
    expect(start.mapSurface.camera.mode).toBe("overview");
    const point = drawnAt(start, T1);
    expectChildStartsMotion(start, clickDot(T1));
    story(
      (initial) => Story.make(makeComponent(ctx), { initial }),
      given(start),
      message(clickDot(T1)),
      model((m) => {
        expect(m.mapSurface.camera.mode).toBe("overview");
        expect(Option.isSome(m.mapSurface.motion)).toBe(true);
        expect(m.mapSurface.camera.viewport.zoom).toBe(start.mapSurface.camera.viewport.zoom);
        expectDrawnAt(m, T1, point);
      }),
      message(tick(250)),
      model((m) => {
        expectDrawnAt(m, T1, point);
      }),
      message(tick(250)),
      model((m) => {
        expect(Option.isNone(m.mapSurface.motion)).toBe(true);
        expectDrawnAt(m, T1, point);
      }),
    );
  });
});

describe("見返しの update: 今の議題が無い自動のカメラ", () => {
  const ctx = makeContext([
    { at: "a", type: "start", title: "定例" },
    remark("r1", 10, "雑談です。"),
    diff(["r1"], [add("x1", "root", "論点", "天気", ["r1"]), add("x2", "root", "論点", "移動", ["r1"])]),
  ]);
  const upd = makeUpdate(ctx);
  const surfaceOf = (m: Model): MapSurfaceModel => ({ mode: "review", snapshot: snapshotOf(ctx, m), speakerNames: {}, ...m.mapSurface });
  const got = (message: MapSurfaceMessage) => message;
  const start = init(ctx);
  const ids = snapshotAt(ctx.timeline, start.playback.time).nodes.map((n) => n.id);

  it("測り直しで目標の位置が動くと補間が始まり、Tick 500 の後の viewport は最終配置で収めた位置と一致する", () => {
    const heights = (h: number) => Object.fromEntries(ids.map((id) => [id, id === "root" ? 40 : h]));
    const first = upd(start, got(MapSurfaceMessage.MeasuredMapSurface({ width: 800, height: 600, cssNodeHeights: heights(40) }))).model;
    const message = got(MapSurfaceMessage.MeasuredMapSurface({ width: 800, height: 600, cssNodeHeights: heights(300) }));
    expect(cameraFocus(snapshotOf(ctx, first))).toBeNull();
    expect(first.mapSurface.camera.mode).toBe("auto");
    const child = mapSurfaceUpdate(surfaceOf(first), message).model;
    expect(Option.isSome(child.motion)).toBe(true);
    const during = upd(first, message).model;
    expect(Option.isSome(during.mapSurface.motion)).toBe(true);
    const next = upd(during, got(MapSurfaceMessage.TickedAnimationFrame({ deltaMs: 500 }))).model;
    expect(Option.isNone(next.mapSurface.motion)).toBe(true);
    const surface = surfaceOf(next);
    const positions = mapSurfaceDisplayedPositions(surface);
    const rects = surface.snapshot.nodes.map((n) => ({ x: positions[n.id]!.x, y: positions[n.id]!.y, width: NODE_WIDTH, height: heights(300)[n.id]! }));
    const expected = fitViewport(rects, { width: 800, height: 600 }, 0.5, USER_MAX_ZOOM)!;
    expect(next.mapSurface.camera.viewport.x).toBeCloseTo(expected.x, 6);
    expect(next.mapSurface.camera.viewport.y).toBeCloseTo(expected.y, 6);
    expect(next.mapSurface.camera.viewport.zoom).toBeCloseTo(expected.zoom, 6);
    const childFit = mapSurfaceUpdate({ ...surfaceOf(first) }, message).model.camera.viewport;
    expect(Math.abs(childFit.x - expected.x) + Math.abs(childFit.y - expected.y) + Math.abs(childFit.zoom - expected.zoom)).toBeGreaterThan(1e-3);
  });
});

describe("見返しの update: 反映をまたぐ移動の補間", () => {
  const got = (message: MapSurfaceMessage) => message;
  const measuredAt = (time: number): Model => {
    const m = at(time);
    return update(m, got(MapSurfaceMessage.MeasuredMapSurface({ width: 800, height: 600, cssNodeHeights: { root: 40, t1: 40, t2: 40, p1: 200 } }))).model;
  };
  const displayed = (m: Model) => mapSurfaceDisplayedPositions({ mode: "review", snapshot: snapshotOf(context, m), speakerNames: {}, ...m.mapSurface });
  const finalPositions = (m: Model) => mapSurfaceDisplayedPositions({ mode: "review", snapshot: snapshotOf(context, m), speakerNames: {}, ...m.mapSurface, motion: Option.none() });
  const tick = (deltaMs: number) => got(MapSurfaceMessage.TickedAnimationFrame({ deltaMs }));

  it("ClickedNext で目標の位置が変わると motion が保存され、Tick 250 で途中、Tick 500 で最終位置に止まる", () => {
    const before = measuredAt(10);
    expect(Option.isNone(before.mapSurface.motion)).toBe(true);
    const beforePositions = displayed(before);
    story(
      (initial) => Story.make(makeComponent(context), { initial }),
      given(before),
      message(Message.ClickedNext()),
      restarted,
      model((m) => {
        expect(m.playback.time).toBe(30);
        expect(Option.isSome(m.mapSurface.motion)).toBe(true);
        const final = finalPositions(m);
        expect(displayed(m)["t1"]).toEqual(beforePositions["t1"]);
        expect(Object.keys(final).some((id) => displayed(m)[id]!.y !== final[id]!.y)).toBe(true);
      }),
      message(tick(250)),
      model((m) => {
        expect(Option.isSome(m.mapSurface.motion)).toBe(true);
        const final = finalPositions(m);
        const now = displayed(m);
        const moving = Object.keys(final).filter((id) => beforePositions[id] !== undefined && beforePositions[id]!.y !== final[id]!.y);
        expect(moving.length).toBeGreaterThan(0);
        for (const id of moving) {
          expect(now[id]!.y).not.toBe(beforePositions[id]!.y);
          expect(now[id]!.y).not.toBe(final[id]!.y);
        }
      }),
      message(tick(250)),
      model((m) => {
        expect(Option.isNone(m.mapSurface.motion)).toBe(true);
        expect(displayed(m)).toEqual(finalPositions(m));
      }),
      message(tick(16)),
      model((m) => expect(Option.isNone(m.mapSurface.motion)).toBe(true)),
    );
  });

  it("録音つきの時刻の通知（UpdatedAudioTime）と録音なしの時計（TickedFrame）でも、反映をまたぐと motion が保存される", () => {
    const audioUpdate = makeUpdate(makeContext(events, { maybeAudioUrl: Option.some("blob:x") }));
    const audioModel = measuredAt(10);
    const heard = audioUpdate({ ...audioModel, playback: { ...audioModel.playback, playing: true } }, Message.UpdatedAudioTime({ time: 30 })).model;
    expect(heard.playback.time).toBe(30);
    expect(Option.isSome(heard.mapSurface.motion)).toBe(true);
    const start = measuredAt(10);
    const ticked = update({ ...start, playback: { ...start.playback, playing: true, rate: 1 } }, Message.TickedFrame({ ms: 20000 })).model;
    expect(snapshotOf(context, ticked)).not.toBe(snapshotOf(context, start));
    expect(Option.isSome(ticked.mapSurface.motion)).toBe(true);
  });

  it("目標の位置が変わらない操作（ClickedMute）と、同じ Snapshot の中の時刻の移動では motion は作られない", () => {
    const before = measuredAt(10);
    expect(Option.isNone(update(before, Message.ClickedMute()).model.mapSurface.motion)).toBe(true);
    const start = { ...before, playback: { ...before.playback, playing: true, rate: 1 } };
    expect(Option.isNone(update(start, Message.TickedFrame({ ms: 1000 })).model.mapSurface.motion)).toBe(true);
  });
});

describe("見返しの update: 点滅のやり直し", () => {
  const got = (message: MapSurfaceMessage) => message;
  const measuredAt = (time: number): Model =>
    update(at(time), got(MapSurfaceMessage.MeasuredMapSurface({ width: 800, height: 600, cssNodeHeights: { root: 40, t1: 40, t2: 40, p1: 40 } }))).model;
  const names = (result: ReturnType<typeof update>) => (result.commands ?? []).map((c) => c.name);

  it("反映をまたぐ移動（ボタン・時計・シーク）で RestartBlink を出す", () => {
    expect(names(update(measuredAt(30), Message.ClickedPrev()))).toContain("RestartBlink");
    const start = measuredAt(10);
    expect(names(update({ ...start, playback: { ...start.playback, playing: true, rate: 1 } }, Message.TickedFrame({ ms: 20000 })))).toContain("RestartBlink");
  });

  it("補間の Tick・選択・ClickedMute では点滅を始め直さない", () => {
    const start = measuredAt(10);
    const moved = update(start, Message.ClickedNext()).model;
    expect(names(update(moved, got(MapSurfaceMessage.TickedAnimationFrame({ deltaMs: 16 }))))).not.toContain("RestartBlink");
    expect(names(update(start, got(MapSurfaceMessage.ClickedNodeButton({ nodeId: "t1", clientX: 0, clientY: 0 }))))).not.toContain("RestartBlink");
    expect(names(update(start, Message.ClickedMute()))).not.toContain("RestartBlink");
  });
});

describe("見返しの update: 測る前の時刻移動", () => {
  const context = makeContext([
    { at: "a", type: "start", title: "定例" },
    remark("r1", 10, "採用を検討します。"),
    diff(["r1"], [add("a", "root", "議題", "採用", ["r1"]), add("p", "a", "論点", "面接回数", ["r1"])]),
    remark("r2", 1000, "予算へ移ります。"),
    diff(["r2"], [add("b", "root", "議題", "予算", ["r2"])]),
  ]);
  const update = makeUpdate(context);
  const displayed = (m: Model) => Object.keys(mapSurfaceDisplayedPositions(surfaceOf(context, m))).sort();

  it("同じ未測定の画面で前へ・次へと動かすと、既存の議題の開閉も移動先の表示に追従し、点滅は始め直さない", () => {
    const start = init(context);
    expect(Option.isNone(start.mapSurface.size)).toBe(true);
    expect(displayed(start)).toEqual(["n1", "n3", "root"]);
    const previous = update(start, Message.ClickedPrev());
    expect(previous.model.playback.time).toBe(10);
    expect(displayed(previous.model)).toEqual(["n1", "n2", "root"]);
    expect((previous.commands ?? []).filter((c) => c.name === "RestartBlink")).toHaveLength(0);
    const next = update(previous.model, Message.ClickedNext());
    expect(next.model.playback.time).toBe(1000);
    expect(displayed(next.model)).toEqual(["n1", "n3", "root"]);
    expect((next.commands ?? []).filter((c) => c.name === "RestartBlink")).toHaveLength(0);
  });
});
