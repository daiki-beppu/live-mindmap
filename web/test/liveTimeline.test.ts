import { describe, expect, it } from "vitest";
import type { Snapshot } from "../../server/src/core/index.ts";
import { liveTimelineSections } from "../src/liveTimeline.ts";

const node = (id: string, parent: string | null, kind: Exclude<Snapshot["nodes"][number]["kind"], "補足">, text: string, evidence: string[] = []) => ({ id, parent, kind, text, evidence });
const remark = (id: string, start: number, end: number, text: string, track: "相手" | "自分" = "相手", speaker?: string) => ({ id, track, start, end, text, ...(speaker === undefined ? {} : { speaker }) });

const snapshot: Snapshot = {
  nodes: [
    node("root", null, "会議", "定例"),
    node("A", "root", "議題", "採用", ["r1"]),
    node("A1", "A", "論点", "面接は何回か", ["r2"]),
    node("B", "root", "議題", "予算", ["r3"]),
  ],
  round: 2,
  changes: [
    { round: 1, at: 12, change: "追加", node: "A", kind: "議題", text: "採用" },
    { round: 2, at: 24, change: "追加", node: "A1", kind: "論点", text: "面接は何回か" },
    { round: 2, at: 30, change: "追加", node: "B", kind: "議題", text: "予算" },
  ],
  remarks: [remark("r1", 10, 12, "採用の話をします"), remark("r2", 20, 24, "面接は何回にしますか", "相手", "相手 A"), remark("r3", 26, 30, "予算の話に移ります")],
  currentTopic: "B",
  now: 30,
};

describe("liveTimelineSections", () => {
  it("決定済み化には決定の根拠も重複なく付け、反映後の発言を除く", () => {
    const decided: Snapshot = {
      ...snapshot,
      nodes: [...snapshot.nodes, node("D", "A1", "決定", "2 回", ["r2", "answer", "r3"])],
      remarks: [...snapshot.remarks, remark("answer", 24, 26, "2 回です")],
      changes: [{ round: 2, at: 26, change: "決定済み化", node: "A1", kind: "論点", text: "面接は何回か" }],
    };
    expect(liveTimelineSections(decided, {})[0]?.entries[0]?.evidence.map((e) => e.id)).toEqual(["r2", "answer"]);
  });

  it("反映時刻が逆転しても区切りは戻らず、根拠は元の反映時刻で絞る", () => {
    const delayed: Snapshot = {
      ...snapshot,
      changes: [snapshot.changes[2]!, { ...snapshot.changes[1]!, at: 20 }],
    };
    const sections = liveTimelineSections(delayed, {});
    expect(sections[1]?.entries[0]).toMatchObject({ at: 30, evidence: [] });
    expect(sections[0]?.end).toBe(30);
  });

  it("snapshot の changes を議題ごとの区切りにし、根拠の発言と話者名をつける", () => {
    const sections = liveTimelineSections(snapshot, { "相手 A": "山口" });
    expect(sections.map((section) => [section.name, section.start, section.end, section.entries.length])).toEqual([
      ["採用", 0, 30, 2],
      ["予算", 30, 30, 1],
    ]);
    expect(sections[0]?.entries[1]?.evidence[0]).toMatchObject({ id: "r2", speaker: "山口", text: "面接は何回にしますか" });
  });

  it("移動された論点とその子は、移動前の反映では移動先の議題に寄せない", () => {
    const moved: Snapshot = {
      nodes: [
        node("root", null, "会議", "定例"),
        node("A", "root", "議題", "採用"),
        node("B", "root", "議題", "予算"),
        node("P", "B", "論点", "面接は何回か"),
        node("D", "P", "決定", "2 回にする"),
      ],
      round: 4,
      changes: [
        { round: 1, at: 10, change: "追加", node: "A", kind: "議題", text: "採用" },
        { round: 2, at: 20, change: "追加", node: "P", kind: "論点", text: "面接は何回か" },
        { round: 2, at: 25, change: "追加", node: "D", kind: "決定", text: "2 回にする" },
        { round: 3, at: 30, change: "追加", node: "B", kind: "議題", text: "予算" },
        { round: 4, at: 40, change: "移動", node: "P", kind: "論点", text: "面接は何回か" },
      ],
      remarks: [],
      currentTopic: "B",
      now: 40,
    };
    const sections = liveTimelineSections(moved, {});
    expect(sections.map((section) => [section.name, section.entries.map((entry) => `${entry.node}:${entry.change}`)])).toEqual([
      ["採用", ["A:追加", "P:追加", "D:追加"]],
      ["予算", ["B:追加", "P:移動"]],
    ]);
  });

  it("parent つきの snapshot では、議題を戻った反映や移動前の所属を round ごとの親で追う", () => {
    const moved: Snapshot = {
      nodes: [
        node("root", null, "会議", "定例"),
        node("A", "root", "議題", "採用"),
        node("B", "root", "議題", "予算"),
        node("P", "B", "論点", "面接は何回か"),
        node("D", "P", "決定", "2 回にする"),
      ],
      round: 4,
      changes: [
        { round: 1, at: 10, change: "追加", node: "A", kind: "議題", text: "採用", parent: "root" },
        { round: 2, at: 20, change: "追加", node: "B", kind: "議題", text: "予算", parent: "root" },
        { round: 3, at: 30, change: "追加", node: "P", kind: "論点", text: "面接は何回か", parent: "A" },
        { round: 3, at: 30, change: "追加", node: "D", kind: "決定", text: "2 回にする", parent: "P" },
        { round: 4, at: 40, change: "移動", node: "P", kind: "論点", text: "面接は何回か", parent: "B" },
      ],
      remarks: [],
      currentTopic: "B",
      now: 40,
    };
    const sections = liveTimelineSections(moved, {});
    expect(sections.map((section) => [section.name, section.entries.map((entry) => `${entry.node}:${entry.change}`)])).toEqual([
      ["採用", ["A:追加"]],
      ["予算", ["B:追加"]],
      ["採用", ["P:追加", "D:追加"]],
      ["予算", ["P:移動"]],
    ]);
  });

  it("parent つきの snapshot では、統合で移った子の後の反映を統合先の議題で追う", () => {
    const combined: Snapshot = {
      nodes: [
        node("root", null, "会議", "定例"),
        node("A", "root", "議題", "採用"),
        node("B", "root", "議題", "予算"),
        node("P1", "A", "論点", "面接は何回か"),
        node("D", "P1", "決定", "2 回にする"),
      ],
      round: 5,
      changes: [
        { round: 1, at: 10, change: "追加", node: "A", kind: "議題", text: "採用", parent: "root" },
        { round: 1, at: 10, change: "追加", node: "P1", kind: "論点", text: "面接は何回か", parent: "A" },
        { round: 2, at: 20, change: "追加", node: "B", kind: "議題", text: "予算", parent: "root" },
        { round: 2, at: 20, change: "追加", node: "P2", kind: "論点", text: "面接の回数", parent: "B" },
        { round: 2, at: 20, change: "追加", node: "D", kind: "決定", text: "2 回にする", parent: "P2" },
        { round: 3, at: 30, change: "統合", node: "P1", kind: "論点", text: "面接は何回か", from: ["P2"] },
        { round: 4, at: 40, change: "更新", node: "D", kind: "決定", text: "2 回にする" },
      ],
      remarks: [],
      currentTopic: "A",
      now: 40,
    };
    const sections = liveTimelineSections(combined, {});
    expect(sections.map((section) => [section.name, section.entries.map((entry) => `${entry.node}:${entry.change}`)])).toEqual([
      ["採用", ["A:追加", "P1:追加"]],
      ["予算", ["B:追加", "P2:追加", "D:追加"]],
      ["採用", ["P1:統合", "D:更新"]],
    ]);
  });

  it("parent つきの snapshot では、同じ round に追加した統合先へ移った子の後の反映を統合先の議題で追う", () => {
    const combined: Snapshot = {
      nodes: [
        node("root", null, "会議", "定例"),
        node("A", "root", "議題", "採用"),
        node("B", "root", "議題", "予算"),
        node("P1", "A", "論点", "面接は何回か"),
        node("D", "P1", "決定", "2 回にする"),
      ],
      round: 5,
      changes: [
        { round: 1, at: 10, change: "追加", node: "A", kind: "議題", text: "採用", parent: "root" },
        { round: 2, at: 20, change: "追加", node: "B", kind: "議題", text: "予算", parent: "root" },
        { round: 2, at: 20, change: "追加", node: "P2", kind: "論点", text: "面接の回数", parent: "B" },
        { round: 2, at: 20, change: "追加", node: "D", kind: "決定", text: "2 回にする", parent: "P2" },
        { round: 3, at: 30, change: "追加", node: "P1", kind: "論点", text: "面接は何回か", parent: "A" },
        { round: 3, at: 30, change: "統合", node: "P1", kind: "論点", text: "面接は何回か", parent: "A", from: ["P2"] },
        { round: 4, at: 40, change: "更新", node: "D", kind: "決定", text: "2 回にする" },
      ],
      remarks: [],
      currentTopic: "A",
      now: 40,
    };
    const sections = liveTimelineSections(combined, {});
    expect(sections.map((section) => [section.name, section.entries.map((entry) => `${entry.node}:${entry.change}`)])).toEqual([
      ["採用", ["A:追加"]],
      ["予算", ["B:追加", "P2:追加", "D:追加"]],
      ["採用", ["P1:追加", "P1:統合", "D:更新"]],
    ]);
  });

  it("決定済み化の項目には、決定した内容の根拠も付ける", () => {
    const decided: Snapshot = {
      nodes: [
        node("root", null, "会議", "定例"),
        node("A", "root", "議題", "採用"),
        node("P", "A", "論点", "面接は何回か", ["r1"]),
        node("D", "P", "決定", "2 回にする", ["r2"]),
      ],
      round: 2,
      changes: [
        { round: 1, at: 10, change: "追加", node: "A", kind: "議題", text: "採用", parent: "root" },
        { round: 1, at: 10, change: "追加", node: "P", kind: "論点", text: "面接は何回か", parent: "A" },
        { round: 2, at: 20, change: "決定済み化", node: "P", kind: "論点", text: "面接は何回か" },
        { round: 2, at: 20, change: "追加", node: "D", kind: "決定", text: "2 回にする", parent: "P" },
      ],
      remarks: [remark("r1", 8, 10, "面接は何回にしますか"), remark("r2", 18, 20, "2 回にしましょう")],
      currentTopic: "A",
      now: 20,
    };
    const entry = liveTimelineSections(decided, {}).flatMap((section) => section.entries).find((e) => e.change === "決定済み化");
    expect(entry?.evidence.map((evidence) => evidence.id)).toEqual(["r1", "r2"]);
  });

  it("統合前の決定済み化には、統合元の決定の根拠を混ぜない", () => {
    const combined: Snapshot = {
      nodes: [
        node("root", null, "会議", "定例"),
        node("A", "root", "議題", "採用"),
        node("B", "root", "議題", "予算"),
        node("P1", "A", "論点", "面接は何回か", ["q1"]),
        node("D1", "P1", "決定", "2 回にする", ["a1"]),
        node("D2", "P1", "決定", "2 回がよい", ["a2"]),
      ],
      round: 4,
      changes: [
        { round: 1, at: 10, change: "追加", node: "A", kind: "議題", text: "採用", parent: "root" },
        { round: 2, at: 20, change: "追加", node: "B", kind: "議題", text: "予算", parent: "root" },
        { round: 2, at: 20, change: "追加", node: "P2", kind: "論点", text: "面接の回数", parent: "B" },
        { round: 2, at: 20, change: "追加", node: "D2", kind: "決定", text: "2 回がよい", parent: "P2" },
        { round: 3, at: 30, change: "追加", node: "P1", kind: "論点", text: "面接は何回か", parent: "A" },
        { round: 3, at: 30, change: "決定済み化", node: "P1", kind: "論点", text: "面接は何回か" },
        { round: 3, at: 30, change: "追加", node: "D1", kind: "決定", text: "2 回にする", parent: "P1" },
        { round: 4, at: 40, change: "統合", node: "P1", kind: "論点", text: "面接は何回か", from: ["P2"] },
      ],
      remarks: [remark("q1", 25, 29, "面接は何回にしますか"), remark("a1", 29, 30, "2 回にしましょう"), remark("a2", 18, 20, "2 回がよいです")],
      currentTopic: "A",
      now: 40,
    };
    const entry = liveTimelineSections(combined, {}).flatMap((section) => section.entries).find((e) => e.change === "決定済み化" && e.node === "P1");
    expect(entry?.evidence.map((evidence) => evidence.id)).toEqual(["q1", "a1"]);
  });

  it("決定どうしが後で統合されても、統合前の決定済み化には当時の決定の根拠を残す", () => {
    const combined: Snapshot = {
      nodes: [
        node("root", null, "会議", "定例"),
        node("A", "root", "議題", "採用"),
        node("P", "A", "論点", "面接は何回か", ["q"]),
        node("D1", "P", "決定", "2 回にする", ["a1", "a2"]),
      ],
      round: 4,
      changes: [
        { round: 1, at: 10, change: "追加", node: "A", kind: "議題", text: "採用", parent: "root" },
        { round: 1, at: 10, change: "追加", node: "P", kind: "論点", text: "面接は何回か", parent: "A" },
        { round: 2, at: 20, change: "決定済み化", node: "P", kind: "論点", text: "面接は何回か" },
        { round: 2, at: 20, change: "追加", node: "D2", kind: "決定", text: "2 回がよい", parent: "P" },
        { round: 3, at: 30, change: "追加", node: "D1", kind: "決定", text: "2 回にする", parent: "P" },
        { round: 4, at: 40, change: "統合", node: "D1", kind: "決定", text: "2 回にする", from: ["D2"] },
      ],
      remarks: [remark("q", 15, 20, "面接は何回にしますか"), remark("a2", 18, 20, "2 回がよいです"), remark("a1", 25, 30, "2 回にしましょう")],
      currentTopic: "A",
      now: 40,
    };
    const entry = liveTimelineSections(combined, {}).flatMap((section) => section.entries).find((e) => e.change === "決定済み化" && e.node === "P");
    expect(entry?.evidence.map((evidence) => evidence.id)).toEqual(["q", "a2"]);
  });

  it("決定が別の論点へ統合された後の決め直しには、消えた決定の根拠を混ぜない", () => {
    const recombined: Snapshot = {
      nodes: [
        node("root", null, "会議", "定例"),
        node("A", "root", "議題", "採用"),
        node("B", "root", "議題", "予算"),
        node("P1", "A", "論点", "面接は何回か", ["q"]),
        node("P2", "B", "論点", "面接回数"),
        node("Dother", "P2", "決定", "2 回にする", ["aother", "aold"]),
        node("Dnew", "P1", "決定", "やはり 2 回にする", ["anew"]),
      ],
      round: 5,
      changes: [
        { round: 1, at: 10, change: "追加", node: "A", kind: "議題", text: "採用", parent: "root" },
        { round: 1, at: 10, change: "追加", node: "P1", kind: "論点", text: "面接は何回か", parent: "A" },
        { round: 2, at: 20, change: "決定済み化", node: "P1", kind: "論点", text: "面接は何回か" },
        { round: 2, at: 20, change: "追加", node: "Dold", kind: "決定", text: "2 回がよい", parent: "P1" },
        { round: 3, at: 30, change: "追加", node: "B", kind: "議題", text: "予算", parent: "root" },
        { round: 3, at: 30, change: "追加", node: "P2", kind: "論点", text: "面接回数", parent: "B" },
        { round: 3, at: 30, change: "追加", node: "Dother", kind: "決定", text: "2 回にする", parent: "P2" },
        { round: 4, at: 40, change: "統合", node: "Dother", kind: "決定", text: "2 回にする", from: ["Dold"] },
        { round: 5, at: 50, change: "決定済み化", node: "P1", kind: "論点", text: "面接は何回か" },
        { round: 5, at: 50, change: "追加", node: "Dnew", kind: "決定", text: "やはり 2 回にする", parent: "P1" },
      ],
      remarks: [
        remark("q", 8, 10, "面接は何回にしますか"),
        remark("aold", 18, 20, "2 回がよいです"),
        remark("aother", 28, 30, "2 回にしましょう"),
        remark("anew", 48, 50, "やはり 2 回で決めましょう"),
      ],
      currentTopic: "A",
      now: 50,
    };
    const entry = liveTimelineSections(recombined, {}).flatMap((section) => section.entries).filter((e) => e.change === "決定済み化" && e.node === "P1").at(-1);
    expect(entry?.evidence.map((evidence) => evidence.id)).toEqual(["q", "anew"]);
  });

  it("反映時点より後に終わる発言は根拠に出さない", () => {
    const later: Snapshot = {
      ...snapshot,
      nodes: [node("root", null, "会議", "定例"), node("A", "root", "議題", "採用", ["r1", "later"])],
      changes: [{ round: 1, at: 12, change: "追加", node: "A", kind: "議題", text: "採用" }],
      remarks: [remark("r1", 10, 12, "採用の話をします"), remark("later", 12, 20, "あとで足された根拠")],
      currentTopic: "A",
      now: 20,
    };
    expect(liveTimelineSections(later, {})[0]?.entries[0]?.evidence.map((entry) => entry.id)).toEqual(["r1"]);
  });

  it("同じ snapshot と話者名では結果を使い回す", () => {
    const names = {};
    expect(liveTimelineSections(snapshot, names)).toBe(liveTimelineSections(snapshot, names));
  });
});
