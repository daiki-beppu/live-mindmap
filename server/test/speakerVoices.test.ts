import { describe, expect, it } from "@effect/vitest";
import { emptySpeakerVoiceStore, formatSpeakerVoiceTable, forgetSpeakerVoice, uniqueSpeakerVoiceMatch, upsertSpeakerVoice } from "../src/core/index.ts";

const entry = (id: string, name: string, centroid: readonly number[]) => ({ id, name, centroid, updatedAt: "2026-12-15T00:00:00.000Z" });

describe("話者の声の特徴の表", () => {
  it("十分に近い声が 1 人だけなら返し、同じ名前の重複は近いほうを返す", () => {
    const store = {
      version: 1 as const,
      speakers: [
        entry("a", "田中", [1, 0]),
        entry("b", "田中", [0.99, 0.01]),
        entry("c", "鈴木", [0, 1]),
      ],
    };

    expect(uniqueSpeakerVoiceMatch(store, [1, 0])?.voice.id).toBe("a");
    expect(uniqueSpeakerVoiceMatch(store, [0, 1])?.voice.id).toBe("c");
  });

  it("十分に近い別名の声が複数あるときは誤って付けない", () => {
    const store = {
      version: 1 as const,
      speakers: [entry("a", "田中", [1, 0]), entry("b", "鈴木", [1, 0])],
    };

    expect(uniqueSpeakerVoiceMatch(store, [1, 0])).toBeUndefined();
  });

  it("近い保存済みの声は同じ名前なら centroid を更新し、別名なら上書きせず別に足す", () => {
    const first = upsertSpeakerVoice(emptySpeakerVoiceStore, entry("a", "田中", [1, 0]));
    const updated = upsertSpeakerVoice(first, entry("b", "田中", [0.99, 0.01]));
    expect(updated.speakers).toHaveLength(1);
    expect(updated.speakers[0]).toMatchObject({ id: "a", name: "田中", centroid: [0.99, 0.01] });

    const added = upsertSpeakerVoice(updated, entry("c", "鈴木", [0.995, 0.005]));
    expect(added.speakers).toHaveLength(2);
    expect(added.speakers[0]).toMatchObject({ id: "a", name: "田中", centroid: [0.99, 0.01] });
    expect(added.speakers[1]).toMatchObject({ id: "c", name: "鈴木" });
  });

  it("近い別名があっても、同じ名前の登録は重ねずに更新する", () => {
    const store = {
      version: 1 as const,
      speakers: [
        entry("alice", "Alice", [0.9659258262890683, 0.25881904510252074]),
        entry("bob", "Bob", [0.9659258262890683, -0.25881904510252074]),
        entry("carol", "Carol", [1, 0]),
      ],
    };

    const updated = upsertSpeakerVoice(store, entry("new", "Carol", [0.995, 0.005]));

    expect(updated.speakers).toHaveLength(3);
    expect(updated.speakers[2]).toMatchObject({ id: "carol", name: "Carol", centroid: [0.995, 0.005] });
  });

  it("除外した引き継ぎ元の代わりに、同じ名前の既存の登録を更新する", () => {
    const store = {
      version: 1 as const,
      speakers: [entry("tanaka", "田中", [1, 0]), entry("suzuki", "鈴木", [0.99, 0.01])],
    };

    const updated = upsertSpeakerVoice(store, entry("new", "鈴木", [0.995, 0.005]), { updateId: "tanaka", excludedIds: new Set(["tanaka"]) });

    expect(updated.speakers).toHaveLength(2);
    expect(updated.speakers[0]).toMatchObject({ id: "tanaka", name: "田中", centroid: [1, 0] });
    expect(updated.speakers[1]).toMatchObject({ id: "suzuki", name: "鈴木", centroid: [0.995, 0.005] });
  });

  it("引き継ぎに使った id を指定した更新は、centroid が照合範囲から外れていても同じ登録を直す", () => {
    const first = upsertSpeakerVoice(emptySpeakerVoiceStore, entry("a", "田中", [1, 0]));
    const corrected = upsertSpeakerVoice(first, entry("b", "鈴木", [0, 1]), { updateId: "a" });

    expect(corrected.speakers).toHaveLength(1);
    expect(corrected.speakers[0]).toMatchObject({ id: "a", name: "鈴木", centroid: [0, 1] });
  });

  it("指定した id の登録が消えているときは、別の登録として復活させない", () => {
    const corrected = upsertSpeakerVoice(emptySpeakerVoiceStore, entry("b", "鈴木", [0, 1]), { updateId: "missing" });

    expect(corrected.speakers).toEqual([]);
  });

  it("forget は id が一致した声だけを消し、一覧には centroid を出さない", () => {
    const store = upsertSpeakerVoice(emptySpeakerVoiceStore, entry("abcdef", "田中", [1, 0]));
    expect(forgetSpeakerVoice(store, "abcdef")?.speakers).toEqual([]);
    expect(forgetSpeakerVoice(store, "missing")).toBeUndefined();
    expect(formatSpeakerVoiceTable(store)).toContain("田中");
    expect(formatSpeakerVoiceTable(store)).not.toContain("1,0");
  });

  it("一覧の id は、頭 8 文字がぶつかるときだけ一意になるまで伸ばす", () => {
    const table = formatSpeakerVoiceTable({
      version: 1,
      speakers: [entry("aaaaaaaa-1111", "田中", [1, 0]), entry("aaaaaaaa-2222", "鈴木", [0, 1]), entry("bbbbbbbb-1111", "佐藤", [1, 1])],
    });

    expect(table).toContain("aaaaaaaa-");
    expect(table).toContain("| bbbbbbbb |");
  });
});
