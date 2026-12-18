import { describe, expect, it } from "vitest";
import { applyOps, diffMaps, emptyMap, type Change, type MeetingMap, type Op } from "../src/core/index.ts";

const known = new Set(["r1", "r2", "r3", "r4", "r5"]);
const step = (map: MeetingMap, ops: Op[]): MeetingMap => applyOps(map, ops, known, { round: 1, at: 0 }, new Map()).map;

const before = (): MeetingMap =>
  step(emptyMap("定例"), [
    { op: "add", ref: "t1", parent: "root", kind: "議題", text: "採用", evidence: ["r1"] },
    { op: "add", ref: "t2", parent: "t1", kind: "論点", text: "面接は何回か", evidence: ["r1"] },
    { op: "add", ref: "t3", parent: "t2", kind: "案", text: "3 回", evidence: ["r2"] },
    { op: "add", ref: "t4", parent: "root", kind: "課題", text: "面接官が足りない", evidence: ["r2"] },
    { op: "add", ref: "t5", parent: "root", kind: "課題", text: "面接の担当が偏る", evidence: ["r3"] },
    { op: "add", ref: "t6", parent: "t5", kind: "案", text: "若手も面接に入る", evidence: ["r3"] },
  ]);

const changesOf = (ops: Op[], base: MeetingMap = before()): Change[] => diffMaps(base, applyOps(base, ops, known, { round: 1, at: 0 }, new Map()));

describe("diffMaps: 反映の前後のマップと、反映で記録した統合から変わったことを導く", () => {
  it("何も変わらない反映（noop）では記録がない", () => {
    expect(changesOf([{ op: "noop", reason: "雑談" }])).toEqual([]);
    expect(changesOf([])).toEqual([]);
  });

  it("追加: 新しいノードは「追加」だけを、反映後の種別と本文で出す。ルートの記録は出ない", () => {
    const got = changesOf([{ op: "add", ref: "t7", parent: "n1", kind: "課題", text: "求人票が古い", evidence: ["r4"] }]);
    expect(got).toEqual([{ change: "追加", node: "n7", kind: "課題", text: "求人票が古い", parent: "n1" }]);
  });

  it("追加: 新しい論点の下に決定を同時に足しても、決定済み化は出さず追加だけにする", () => {
    const got = changesOf([
      { op: "add", ref: "t7", parent: "root", kind: "論点", text: "予算", evidence: ["r4"] },
      { op: "add", ref: "t8", parent: "t7", kind: "決定", text: "来週決める", evidence: ["r4"] },
    ]);
    expect(got).toEqual([
      { change: "追加", node: "n7", kind: "論点", text: "予算", parent: "root" },
      { change: "追加", node: "n8", kind: "決定", text: "来週決める", parent: "n7" },
    ]);
  });

  it("更新: 本文が変わると「更新」を、変わった後の本文で出す", () => {
    const got = changesOf([{ op: "update", node: "n1", text: "中途採用", evidence: ["r1"] }]);
    expect(got).toEqual([{ change: "更新", node: "n1", kind: "議題", text: "中途採用" }]);
  });

  it("更新: 本文が同じでも、根拠が増えれば「更新」になる", () => {
    const got = changesOf([{ op: "update", node: "n4", evidence: ["r4"] }]);
    expect(got).toEqual([{ change: "更新", node: "n4", kind: "課題", text: "面接官が足りない" }]);
  });

  it("更新: 本文も根拠も増えなければ記録しない", () => {
    expect(changesOf([{ op: "update", node: "n4", text: "面接官が足りない", evidence: ["r2"] }])).toEqual([]);
  });

  describe("更新: TODO の担当者（Issue #1023）", () => {
    const withTodos = (): MeetingMap => step(before(), [
      { op: "add", ref: "a", parent: "n2", kind: "TODO", text: "担当なし", evidence: ["r1"] },
      { op: "add", ref: "b", parent: "n2", kind: "TODO", text: "話者の担当", evidence: ["r1"], assigneeSpeaker: "相手 A" },
    ]);

    it("担当の話者が変わると「更新」になる（本文も根拠も変わらなくても）", () => {
      expect(changesOf([{ op: "update", node: "n7", evidence: ["r1"], assigneeSpeaker: "相手 B" }], withTodos())).toEqual([{ change: "更新", node: "n7", kind: "TODO", text: "担当なし" }]);
      expect(changesOf([{ op: "update", node: "n8", evidence: ["r1"], assigneeSpeaker: "相手 B" }], withTodos())).toEqual([{ change: "更新", node: "n8", kind: "TODO", text: "話者の担当" }]);
    });

    it("担当の名前が分かると「更新」になる（担当の話者が消えるだけでも 1 件）", () => {
      expect(changesOf([{ op: "update", node: "n8", evidence: ["r1"], assignee: "鈴木" }], withTodos())).toEqual([{ change: "更新", node: "n8", kind: "TODO", text: "話者の担当" }]);
    });

    it("担当者が変わらない更新は記録しない", () => {
      expect(changesOf([{ op: "update", node: "n8", evidence: ["r1"], assigneeSpeaker: "相手 A" }], withTodos())).toEqual([]);
    });

    it("完了状態が変わると「更新」になる（本文も根拠も変わらなくても）", () => {
      expect(changesOf([{ op: "update", node: "n7", evidence: ["r1"], todoStatus: "完了" }], withTodos())).toEqual([{ change: "更新", node: "n7", kind: "TODO", text: "担当なし" }]);
    });
  });

  it("更新: 案の出した人だけが違うマップの比較は、変わったことにしない（出した人は更新で変わらない）", () => {
    const withPlan = step(before(), [{ op: "add", ref: "p", parent: "n2", kind: "案", text: "月 1", evidence: ["r2"], proposer: "相手 A" }]);
    expect(changesOf([{ op: "update", node: "n7", evidence: ["r2"] }], withPlan)).toEqual([]);
  });

  it("更新: 本文と根拠が両方変わっても、同じノードの「更新」は 1 件だけ", () => {
    const got = changesOf([{ op: "update", node: "n4", text: "面接官が不足", evidence: ["r4", "r5"] }]);
    expect(got).toEqual([{ change: "更新", node: "n4", kind: "課題", text: "面接官が不足" }]);
  });

  it("決定済み化: 論点の下に決定が増えると、その論点に「決定済み化」を出す（決定自身は追加）", () => {
    const got = changesOf([{ op: "add", ref: "t7", parent: "n2", kind: "決定", text: "2 回にする", evidence: ["r4"] }]);
    expect(got).toEqual([
      { change: "決定済み化", node: "n2", kind: "論点", text: "面接は何回か" },
      { change: "追加", node: "n7", kind: "決定", text: "2 回にする", parent: "n2" },
    ]);
  });

  it("決定済み化: 既存の決定を未決の論点へ移すと、移した先の論点が「決定済み化」、決定は「移動」になる。元の論点には記録がない", () => {
    const base = step(before(), [
      { op: "add", ref: "t7", parent: "root", kind: "論点", text: "予算", evidence: ["r4"] },
      { op: "add", ref: "t8", parent: "n2", kind: "決定", text: "2 回にする", evidence: ["r4"] },
    ]);
    const got = changesOf([{ op: "move", node: "n8", parent: "n7" }], base);
    expect(got).toEqual([
      { change: "決定済み化", node: "n7", kind: "論点", text: "予算" },
      { change: "移動", node: "n8", kind: "決定", text: "2 回にする", parent: "n7" },
    ]);
  });

  it("決定済み化: すでに決定済みの論点に決定が増えても記録しない（未決 → 決定済みの変化ではない）", () => {
    const base = step(before(), [{ op: "add", ref: "t7", parent: "n2", kind: "決定", text: "2 回にする", evidence: ["r4"] }]);
    const got = changesOf([{ op: "add", ref: "t8", parent: "n2", kind: "決定", text: "回数は最大 3 回", evidence: ["r5"] }], base);
    expect(got).toEqual([{ change: "追加", node: "n8", kind: "決定", text: "回数は最大 3 回", parent: "n2" }]);
  });

  it("決定済み化: 決定を削除して未決に戻っても記録しない（削除は記録しない）", () => {
    const base = step(before(), [{ op: "add", ref: "t7", parent: "n2", kind: "決定", text: "2 回にする", evidence: ["r4"] }]);
    expect(changesOf([{ op: "delete", node: "n7" }], base)).toEqual([]);
  });

  it("却下: 案が検討中から却下に変わると「却下」を出す", () => {
    const got = changesOf([{ op: "update", node: "n3", evidence: ["r2"], planStatus: "却下" }]);
    expect(got).toEqual([{ change: "却下", node: "n3", kind: "案", text: "3 回" }]);
  });

  it("却下: 同じ反映で根拠だけが増えたときは、却下だけにして更新を重ねない", () => {
    const got = changesOf([{ op: "update", node: "n3", evidence: ["r4"], planStatus: "却下" }]);
    expect(got).toEqual([{ change: "却下", node: "n3", kind: "案", text: "3 回" }]);
  });

  it("却下: 同じ反映で本文も変われば「更新」と「却下」の両方を、この順で出す", () => {
    const got = changesOf([{ op: "update", node: "n3", text: "3 回にする", evidence: ["r2"], planStatus: "却下" }]);
    expect(got).toEqual([
      { change: "更新", node: "n3", kind: "案", text: "3 回にする" },
      { change: "却下", node: "n3", kind: "案", text: "3 回にする" },
    ]);
  });

  it("却下: すでに却下の案を却下にしても、記録しない。却下 → 検討中も種類にないので、根拠も本文も変わらなければ記録しない", () => {
    const rejected = step(before(), [{ op: "update", node: "n3", evidence: ["r2"], planStatus: "却下" }]);
    expect(changesOf([{ op: "update", node: "n3", evidence: ["r2"], planStatus: "却下" }], rejected)).toEqual([]);
    expect(changesOf([{ op: "update", node: "n3", evidence: ["r2"], planStatus: "検討中" }], rejected)).toEqual([]);
  });

  it("移動: 親が変わったノードにだけ「移動」を出す。子孫には記録がない", () => {
    const got = changesOf([{ op: "move", node: "n2", parent: "root" }]);
    expect(got).toEqual([{ change: "移動", node: "n2", kind: "論点", text: "面接は何回か", parent: "root" }]);
  });

  it("移動: 本文も変われば「更新」と「移動」の両方を、この順で出す", () => {
    const got = changesOf([
      { op: "move", node: "n3", parent: "n1" },
      { op: "update", node: "n3", text: "3 回まで", evidence: ["r2"] },
    ]);
    expect(got).toEqual([
      { change: "更新", node: "n3", kind: "案", text: "3 回まで", parent: "n1" },
      { change: "移動", node: "n3", kind: "案", text: "3 回まで", parent: "n1" },
    ]);
  });

  it("統合: 統合先にだけ「統合」を出す（統合先の種別と本文）。統合元の記録はなく、引き取った子は「移動」にならず、根拠の増加は「更新」にならない", () => {
    const got = changesOf([{ op: "combine", from: "n5", into: "n4" }]);
    expect(got).toEqual([{ change: "統合", node: "n4", kind: "課題", text: "面接官が足りない", from: ["n5"] }]);
  });

  it("統合: 同じ反映で追加したノードが統合先なら「追加」と「統合」の両方を出す", () => {
    const got = changesOf([
      { op: "add", ref: "t7", parent: "n1", kind: "課題", text: "面接の担当が偏る", evidence: ["r4"] },
      { op: "combine", from: "n5", into: "t7" },
    ]);
    expect(got).toEqual([
      { change: "追加", node: "n7", kind: "課題", text: "面接の担当が偏る", parent: "n1" },
      { change: "統合", node: "n7", kind: "課題", text: "面接の担当が偏る", parent: "n1", from: ["n5"] },
    ]);
  });

  it("統合: 統合先の本文も同時に変われば「更新」と「統合」の両方を、この順で出す", () => {
    const got = changesOf([
      { op: "combine", from: "n5", into: "n4" },
      { op: "update", node: "n4", text: "面接官が足りず担当も偏る", evidence: ["r3"] },
    ]);
    expect(got).toEqual([
      { change: "更新", node: "n4", kind: "課題", text: "面接官が足りず担当も偏る" },
      { change: "統合", node: "n4", kind: "課題", text: "面接官が足りず担当も偏る", from: ["n5"] },
    ]);
  });

  it("統合: 子を持たない統合元でも、根拠を統合先が新しく得れば統合先に「統合」を出す", () => {
    const base = step(before(), [{ op: "add", ref: "t7", parent: "root", kind: "課題", text: "採用の窓口がない", evidence: ["r4"] }]);
    const got = changesOf([{ op: "combine", from: "n7", into: "n4" }], base);
    expect(got).toEqual([{ change: "統合", node: "n4", kind: "課題", text: "面接官が足りない", from: ["n7"] }]);
  });

  it("統合: 統合先が統合元の根拠をすでに全部持ち、統合元に子が無くても、統合先に「統合」を出す", () => {
    const base = step(before(), [{ op: "add", ref: "t7", parent: "root", kind: "課題", text: "面接官が少ない", evidence: ["r2"] }]);
    const got = changesOf([{ op: "combine", from: "n7", into: "n4" }], base);
    expect(got).toEqual([{ change: "統合", node: "n4", kind: "課題", text: "面接官が足りない", from: ["n7"] }]);
  });

  it("統合: 同じ反映で削除したノードの根拠を別のノードが得ても、統合ではなく「更新」になる", () => {
    const base = step(before(), [{ op: "add", ref: "t7", parent: "root", kind: "課題", text: "採用の窓口がない", evidence: ["r4"] }]);
    const got = changesOf([{ op: "delete", node: "n7" }, { op: "update", node: "n4", evidence: ["r4"] }], base);
    expect(got).toEqual([{ change: "更新", node: "n4", kind: "課題", text: "面接官が足りない" }]);
  });

  it("統合: 同じ反映で A → B、B → C と続けて統合されても、C の「統合」は 1 件だけで、A と B の両方を統合元に載せる", () => {
    const base = step(before(), [{ op: "add", ref: "t7", parent: "root", kind: "課題", text: "採用の窓口がない", evidence: ["r4"] }]);
    const got = changesOf(
      [
        { op: "combine", from: "n7", into: "n5" },
        { op: "combine", from: "n5", into: "n4" },
      ],
      base,
    );
    expect(got).toEqual([{ change: "統合", node: "n4", kind: "課題", text: "面接官が足りない", from: ["n7", "n5"] }]);
  });

  it("削除: 削除されたノードの記録は出ない（種類にない）", () => {
    expect(changesOf([{ op: "delete", node: "n4" }])).toEqual([]);
    expect(changesOf([{ op: "delete", node: "n6" }])).toEqual([]);
  });

  it("複数のノードが変わると、反映後のマップのノードの並び（作られた順）に出す。同じノードの中は 追加・更新・決定済み化・却下・移動・統合 の順", () => {
    const got = changesOf([
      { op: "update", node: "n3", text: "3 回にする", evidence: ["r2"], planStatus: "却下" },
      { op: "add", ref: "t7", parent: "n2", kind: "決定", text: "2 回にする", evidence: ["r4"] },
      { op: "update", node: "n1", text: "中途採用", evidence: ["r1"] },
    ]);
    expect(got.map((c) => [c.node, c.change])).toEqual([
      ["n1", "更新"],
      ["n2", "決定済み化"],
      ["n3", "更新"],
      ["n3", "却下"],
      ["n7", "追加"],
    ]);
  });

  it("入力のマップと反映の結果を変更しない", () => {
    const b = before();
    const a = applyOps(b, [
      { op: "update", node: "n3", text: "3 回にする", evidence: ["r4"], planStatus: "却下" },
      { op: "combine", from: "n5", into: "n4" },
    ], known, { round: 1, at: 0 }, new Map());
    const bSnapshot = structuredClone(b);
    const aSnapshot = structuredClone(a);
    diffMaps(b, a);
    expect(b).toEqual(bSnapshot);
    expect(a).toEqual(aSnapshot);
  });
});

describe("種別「要点」を applyOps が受け入れる", () => {
  const withPoint = (): MeetingMap =>
    step(emptyMap("共有会"), [
      { op: "add", ref: "t1", parent: "root", kind: "議題", text: "ふりかえり", evidence: ["r1"] },
      { op: "add", ref: "t2", parent: "t1", kind: "要点", text: "毎週 15 分で回す", evidence: ["r2"] },
      { op: "add", ref: "t3", parent: "t2", kind: "要点", text: "司会は持ち回り", evidence: ["r3"] },
    ]);

  it("議題の下に要点を add でき、要点の下にも要点を add できる（要点は子を持てる）", () => {
    const result = applyOps(emptyMap("共有会"), [
      { op: "add", ref: "t1", parent: "root", kind: "議題", text: "ふりかえり", evidence: ["r1"] },
      { op: "add", ref: "t2", parent: "t1", kind: "要点", text: "毎週 15 分で回す", evidence: ["r2"] },
      { op: "add", ref: "t3", parent: "t2", kind: "要点", text: "司会は持ち回り", evidence: ["r3"] },
    ], known, { round: 1, at: 0 }, new Map());

    expect(result.map.order.map((id) => result.map.nodes[id]!.kind)).toEqual(["会議", "議題", "要点", "要点"]);
    expect(result.map.nodes[result.map.order[3]!]!.parent).toBe(result.map.order[2]);
  });

  it("要点の本文を update で置き換えられ、変更の記録は「更新」になる", () => {
    const base = withPoint();
    const id = base.order[2]!;

    expect(changesOf([{ op: "update", node: id, text: "毎週 20 分で回す", evidence: ["r4"] }], base)).toEqual([
      { change: "更新", node: id, kind: "要点", text: "毎週 20 分で回す" },
    ]);
  });
});
