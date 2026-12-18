import { describe, expect, it } from "vitest";
import { reframeSnapshot } from "../src/app/meeting/reframeMap.ts";

describe("reframeSnapshot", () => {
  it("まとめ直しの行を、インデントに沿った中央表示用の木にする", () => {
    const snapshot = reframeSnapshot({
      title: "派ごとの整理",
      lines: [
        { indent: 0, text: "A 派" },
        { indent: 1, text: "利点" },
        { indent: 2, text: "[案] 速い" },
        { indent: 1, text: "欠点" },
        { indent: 0, text: "B 派" },
      ],
    });

    expect(snapshot.nodes.map((node) => [node.id, node.parent, node.kind, node.text])).toEqual([
      ["reframe-root", null, "会議", "派ごとの整理"],
      ["reframe-1", "reframe-root", "議題", "A 派"],
      ["reframe-2", "reframe-1", "要点", "利点"],
      ["reframe-3", "reframe-2", "案", "速い"],
      ["reframe-4", "reframe-1", "要点", "欠点"],
      ["reframe-5", "reframe-root", "議題", "B 派"],
    ]);
    expect(snapshot.remarks).toEqual([]);
    expect(snapshot.changes).toEqual([]);
  });

  it("案の proposer と TODO の担当・期限をノードに移し、対象の種別でない行の人の欄は無視する", () => {
    const snapshot = reframeSnapshot({
      title: "整理",
      lines: [
        { indent: 0, text: "分類" },
        { indent: 1, text: "[案] 週 1", proposer: "相手 A", assigneeSpeaker: "相手 B" },
        { indent: 1, text: "[TODO] 資料を送る", assigneeSpeaker: "相手 B", due: "10/15", proposer: "相手 A" },
        { indent: 1, text: "[TODO] 会場を押さえる", assignee: "高橋" },
        { indent: 1, text: "[TODO] 連絡する", assignee: "相手 D" },
      ],
    });

    expect(snapshot.nodes.find((node) => node.id === "reframe-2")).toMatchObject({ kind: "案", text: "週 1", proposer: "相手 A" });
    expect(snapshot.nodes.find((node) => node.id === "reframe-2")).not.toHaveProperty("assigneeSpeaker");
    expect(snapshot.nodes.find((node) => node.id === "reframe-3")).toMatchObject({ kind: "TODO", text: "資料を送る", assigneeSpeaker: "相手 B", due: "10/15" });
    expect(snapshot.nodes.find((node) => node.id === "reframe-3")).not.toHaveProperty("proposer");
    expect(snapshot.nodes.find((node) => node.id === "reframe-4")).toMatchObject({ kind: "TODO", text: "会場を押さえる", assignee: "高橋" });
    expect(snapshot.nodes.find((node) => node.id === "reframe-5")).toMatchObject({ kind: "TODO", text: "連絡する", assigneeSpeaker: "相手 D" });
    expect(snapshot.nodes.find((node) => node.id === "reframe-5")).not.toHaveProperty("assignee");
  });

  it("まとめ直しの行が入力の人の欄の表記を残していても、本文から外してノードの欄に移す", () => {
    const snapshot = reframeSnapshot({
      title: "整理",
      lines: [
        { indent: 0, text: "分類" },
        { indent: 1, text: "[案] 週 1（出した人: 相手 A）" },
        { indent: 1, text: "[TODO] 資料を送る（担当の話者: 相手 B/期限: 10/15）" },
        { indent: 1, text: "[TODO] 会場を押さえる（担当: 相手 C）" },
      ],
    });

    expect(snapshot.nodes.find((node) => node.id === "reframe-2")).toMatchObject({ text: "週 1", proposer: "相手 A" });
    expect(snapshot.nodes.find((node) => node.id === "reframe-3")).toMatchObject({ text: "資料を送る", assigneeSpeaker: "相手 B", due: "10/15" });
    expect(snapshot.nodes.find((node) => node.id === "reframe-4")).toMatchObject({ text: "会場を押さえる", assigneeSpeaker: "相手 C" });
  });

  it("種別のない行では人の欄から種別を補い、根拠や別種別の注記は本文に残す", () => {
    const { nodes } = reframeSnapshot({
      title: "整理",
      lines: [
        { indent: 0, text: "分類" },
        { indent: 1, text: "週 1", proposer: "相手 A" },
        { indent: 1, text: "送付（担当: 相手 B / 期限: 10/15 / 根拠: 2）" },
        { indent: 1, text: "[決定] 継続（担当: 佐藤）" },
      ],
    });

    expect(nodes[2]).toMatchObject({ kind: "案", proposer: "相手 A" });
    expect(nodes[3]).toMatchObject({ kind: "TODO", text: "送付（根拠: 2）", assigneeSpeaker: "相手 B", due: "10/15" });
    expect(nodes[4]).toMatchObject({ kind: "決定", text: "継続（担当: 佐藤）" });
  });
});
