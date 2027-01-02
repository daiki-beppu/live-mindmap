import { describe, expect, it } from "@effect/vitest";
import { Effect, Layer } from "effect";
import { createBlindspotState, embedReviewLog, makeSession, mapOnlyReviewEvents, mapWithAgenda, observeBlindspots, restoreSession, type LogEvent, type Op, type Remark, type Session } from "../src/core/index.ts";
import { collectLog, updaterLayer } from "./fixtures/sessionLayers.ts";

const spoken = (end: number): Remark => ({ id: `r${end}`, track: "相手", start: end - 1, end, text: "合成の発言です。" });

const agenda = {
  purpose: "新サービスの開始時期と料金を決める",
  items: [{ text: "開始時期を決める" }, { text: "料金を決める" }],
};

const proposalRows = (events: readonly LogEvent[]) => events.filter((event) => event.type === "blindspot-proposals");
const rejectedRows = (events: readonly LogEvent[]) => events.filter((event) => event.type === "blindspot-rejected");
const promotedRows = (events: readonly LogEvent[]) => events.filter((event) => event.type === "blindspot-promoted");

const open = Effect.fnUntraced(function* (options: { readonly withAgenda?: boolean } = {}) {
  const events: LogEvent[] = [];
  let nextOps: Op[] = [];
  const layer = Layer.merge(collectLog(events), updaterLayer(() => Effect.succeed({ ops: nextOps })));
  const session = yield* makeSession({ title: "新サービス会議", ...(options.withAgenda === false ? {} : { agenda }) }).pipe(Effect.provide(layer));
  const advance = Effect.fnUntraced(function* (target: Session, end: number, ops: Op[]) {
    nextOps = ops;
    yield* target.push(spoken(end));
    yield* target.idle;
    const diff = events.filter((event) => event.type === "diff").at(-1);
    expect(diff).toMatchObject({ dropped: [] });
    expect(diff).not.toHaveProperty("error");
  });
  return { session, events, advance, layer };
});

describe("議論の死角の AI 提案", () => {
  it.effect("目的つきの議題で未検討の観点を最大3件、AI提案としてライブのマップだけに出す", () => Effect.gen(function* () {
    const { session, events, advance } = yield* open();
    yield* advance(session, 1, []);

    expect(proposalRows(events)).toHaveLength(1);
    expect(proposalRows(events)[0]!.proposals.map((proposal) => proposal.key)).toEqual(["withdrawal", "success", "scope"]);
    const aiNodes = (yield* session.displaySnapshot).nodes.filter((node) => node.aiProposal === true);
    expect(aiNodes).toHaveLength(3);
    expect(aiNodes.map((node) => node.text)).toEqual(["撤退・中止の基準", "成功指標と測り方", "対象範囲と除外条件"]);
    expect(aiNodes.every((node) => node.parent === "root" && node.evidence.length === 0)).toBe(true);

    expect((yield* session.snapshot).nodes.some((node) => node.aiProposal === true)).toBe(false);
    const exported = JSON.stringify(yield* session.exportJson);
    expect(exported).not.toContain("撤退・中止の基準");
    expect(exported).not.toContain("AI提案");

    const reviewRows = yield* mapOnlyReviewEvents(events);
    expect(reviewRows.some((event) => typeof event === "object" && event !== null && "type" in event && String(event.type).startsWith("blindspot-"))).toBe(false);
    expect(embedReviewLog("<html><body></body></html>", events)).not.toContain("blindspot-proposals");
  }));

  it.effect("目的のない会議では提案しない", () => Effect.gen(function* () {
    const { session, events, advance } = yield* open({ withAgenda: false });
    yield* advance(session, 1, []);
    expect(proposalRows(events)).toHaveLength(0);
    expect((yield* session.displaySnapshot).nodes.some((node) => node.aiProposal === true)).toBe(false);
  }));

  it.effect("却下した提案はライブのマップと復元後のマップから消え、同じ観点を出し直さない", () => Effect.gen(function* () {
    const { session, events, advance, layer } = yield* open();
    yield* advance(session, 1, []);
    const first = proposalRows(events)[0]!.proposals[0]!;

    yield* session.rejectBlindspot(first.id);
    expect(rejectedRows(events)).toEqual([{ type: "blindspot-rejected", id: first.id, key: first.key, text: first.text, at: 1 }]);
    expect((yield* session.displaySnapshot).nodes.some((node) => node.id === first.id)).toBe(false);

    yield* advance(session, 2, []);
    const keys = (yield* session.displaySnapshot).nodes.filter((node) => node.aiProposal === true).map((node) => node.text);
    expect(keys).not.toContain(first.text);

    const restoredEvents = events.map((event) => JSON.parse(JSON.stringify(event)));
    const restored = yield* restoreSession(restoredEvents).pipe(Effect.provide(layer));
    expect((yield* restored.displaySnapshot).nodes.filter((node) => node.aiProposal === true).map((node) => node.text)).toEqual(keys);
  }));

  it.effect("根拠つきの通常ノードができた提案は昇格して消え、議事録側には通常ノードだけが残る", () => Effect.gen(function* () {
    const { session, events, advance } = yield* open();
    yield* advance(session, 1, []);
    const withdrawal = proposalRows(events)[0]!.proposals.find((proposal) => proposal.key === "withdrawal")!;

    yield* advance(session, 2, [{ op: "add", ref: "withdrawal", parent: "root", kind: "論点", text: "撤退基準", evidence: ["r2"] }]);

    expect(promotedRows(events)).toEqual([{ type: "blindspot-promoted", id: withdrawal.id, key: withdrawal.key, text: withdrawal.text, node: "n3", at: 2 }]);
    const snapshot = yield* session.displaySnapshot;
    expect(snapshot.nodes.some((node) => node.id === withdrawal.id)).toBe(false);
    expect(snapshot.nodes.find((node) => node.id === "n3")).toMatchObject({ kind: "論点", text: "撤退基準", evidence: ["r2"] });
    expect(snapshot.nodes.find((node) => node.id === "n3")).not.toHaveProperty("aiProposal");

    const exported = JSON.stringify(yield* session.exportJson);
    expect(exported).toContain("撤退基準");
    expect(exported).not.toContain("撤退・中止の基準");
  }));

  it("事前の議題・論点に観点の語があっても、発言の根拠が付くまでは未検討とする", () => {
    const map = mapWithAgenda("定例", { purpose: "方針を決める", items: [{ text: "新サービスの撤退基準", points: ["成功指標"] }] });
    const first = observeBlindspots(createBlindspotState(), map, 1, 1);
    expect([...first.state.active.values()].map((p) => p.key)).toEqual(["withdrawal", "success", "scope"]);

    map.nodes.n2!.evidence.push("r2");
    const second = observeBlindspots(first.state, map, 2, 2);
    expect(second.events.filter((e) => e.type === "blindspot-promoted")).toMatchObject([{ key: "success", node: "n2" }]);
    expect([...second.state.active.values()].some((p) => p.key === "withdrawal")).toBe(true);
  });

  it("事前論点の答えだけが子の決定に記録されたらその決定へ昇格する", () => {
    const map = mapWithAgenda("定例", { purpose: "方針を決める", items: [{ text: "新サービス", points: ["成功指標", "撤退基準"] }] });
    const first = observeBlindspots(createBlindspotState(), map, 1, 1);
    const id = `n${map.nextId++}`;
    map.nodes[id] = { id, parent: "n2", kind: "決定", text: "継続率80%を目標とする", evidence: ["r1"] };
    map.order.push(id);

    const second = observeBlindspots(first.state, map, 2, 2);
    expect(second.events.filter((e) => e.type === "blindspot-promoted")).toMatchObject([{ key: "success", node: id }]);
    expect([...second.state.active.values()].some((p) => p.key === "withdrawal")).toBe(true);
  });

  it("複数観点の事前論点では一部だけの決定で別の観点を昇格させない", () => {
    const map = mapWithAgenda("定例", { purpose: "方針を決める", items: [{ text: "新サービス", points: ["成功指標と撤退基準"] }] });
    const first = observeBlindspots(createBlindspotState(), map, 1, 1);
    const id = `n${map.nextId++}`;
    map.nodes[id] = { id, parent: "n2", kind: "決定", text: "継続率80%を目標とする", evidence: ["r1"] };
    map.order.push(id);

    const second = observeBlindspots(first.state, map, 2, 2);
    expect(second.events.filter((e) => e.type === "blindspot-promoted")).toEqual([]);
    expect([...second.state.active.values()].some((p) => p.key === "success")).toBe(true);
    expect([...second.state.active.values()].some((p) => p.key === "withdrawal")).toBe(true);

    map.nodes[id]!.text = "成功指標は継続率80%を目標とする";
    const third = observeBlindspots(second.state, map, 3, 3);
    expect(third.events.filter((e) => e.type === "blindspot-promoted")).toMatchObject([{ key: "success", node: id }]);
    expect([...third.state.active.values()].some((p) => p.key === "withdrawal")).toBe(true);
  });

  it("複数観点の事前論点でも決定本文に示された観点はそれぞれ昇格する", () => {
    const map = mapWithAgenda("定例", { purpose: "方針を決める", items: [{ text: "新サービス", points: ["成功指標と撤退基準"] }] });
    const first = observeBlindspots(createBlindspotState(), map, 1, 1);
    const id = `n${map.nextId++}`;
    map.nodes[id] = { id, parent: "n2", kind: "決定", text: "KPIは継続率80%、60%未満が2か月続いたら撤退する", evidence: ["r1"] };
    map.order.push(id);

    const second = observeBlindspots(first.state, map, 2, 2);
    const promoted = second.events.filter((e) => e.type === "blindspot-promoted").map((e) => e.key).sort();
    expect(promoted).toEqual(["success", "withdrawal"]);
  });

  it("受付の打ち切りだけでは撤退基準を昇格させない", () => {
    const map = mapWithAgenda("新サービス会議", agenda);
    const first = observeBlindspots(createBlindspotState(), map, 1, 1);
    const id = `n${map.nextId++}`;
    map.nodes[id] = { id, parent: "n1", kind: "決定", text: "アンケートの受付は金曜で打ち切る", evidence: ["r1"] };
    map.order.push(id);

    const second = observeBlindspots(first.state, map, 2, 2);
    expect(second.events.filter((e) => e.type === "blindspot-promoted").some((e) => e.key === "withdrawal")).toBe(false);
    expect([...second.state.active.values()].some((p) => p.key === "withdrawal")).toBe(true);
  });

  it("意味判定された決定はキーワードがなくてもその観点へ昇格する", () => {
    const map = mapWithAgenda("新サービス会議", agenda);
    const first = observeBlindspots(createBlindspotState(), map, 1, 1);
    const id = `n${map.nextId++}`;
    map.nodes[id] = { id, parent: "n1", kind: "決定", text: "継続率60%未満ならサービスを打ち切る", evidence: ["r1"], perspectives: ["withdrawal"] };
    map.order.push(id);

    const second = observeBlindspots(first.state, map, 2, 2);
    expect(second.events.filter((e) => e.type === "blindspot-promoted")).toMatchObject([{ key: "withdrawal", node: id }]);
  });

  it("意味判定で空とされたノードはキーワードがあっても昇格させない", () => {
    const map = mapWithAgenda("新サービス会議", agenda);
    const first = observeBlindspots(createBlindspotState(), map, 1, 1);
    const id = `n${map.nextId++}`;
    map.nodes[id] = { id, parent: "n1", kind: "決定", text: "アンケートの受付は金曜で中止する", evidence: ["r1"], perspectives: [] };
    map.order.push(id);

    const second = observeBlindspots(first.state, map, 2, 2);
    expect(second.events.filter((e) => e.type === "blindspot-promoted").some((e) => e.key === "withdrawal")).toBe(false);
    expect([...second.state.active.values()].some((p) => p.key === "withdrawal")).toBe(true);
  });

  it("複数観点の事前論点では意味判定された観点だけを昇格する", () => {
    const map = mapWithAgenda("定例", { purpose: "方針を決める", items: [{ text: "新サービス", points: ["成功指標と撤退基準"] }] });
    const first = observeBlindspots(createBlindspotState(), map, 1, 1);
    const id = `n${map.nextId++}`;
    map.nodes[id] = { id, parent: "n2", kind: "決定", text: "継続率60%未満なら終了する", evidence: ["r1"], perspectives: ["withdrawal"] };
    map.order.push(id);

    const second = observeBlindspots(first.state, map, 2, 2);
    expect(second.events.filter((e) => e.type === "blindspot-promoted")).toMatchObject([{ key: "withdrawal", node: id }]);
    expect([...second.state.active.values()].some((p) => p.key === "success")).toBe(true);
  });

  it("自動補足に観点の言葉が入っても提案を昇格させない", () => {
    const map = mapWithAgenda("新サービス会議", agenda);
    const first = observeBlindspots(createBlindspotState(), map, 1, 1);
    expect([...first.state.active.values()].some((proposal) => proposal.key === "withdrawal")).toBe(true);

    for (const origin of ["会議の中", "会議の外"] as const) {
      const id = `n${map.nextId++}`;
      map.nodes[id] = { id, parent: "root", kind: "補足", text: "撤退基準の一般的な例", origin, evidence: ["r1"] };
      map.order.push(id);
    }
    const second = observeBlindspots(first.state, map, 2, 2);

    expect(second.events.filter((event) => event.type === "blindspot-promoted")).toEqual([]);
    expect([...second.state.active.values()].some((proposal) => proposal.key === "withdrawal")).toBe(true);
  });
});
