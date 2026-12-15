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
});
