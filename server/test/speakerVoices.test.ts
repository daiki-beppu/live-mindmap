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

  it("近い保存済みの声を新しい名前と centroid で更新し、遠い声は別に足す", () => {
    const first = upsertSpeakerVoice(emptySpeakerVoiceStore, entry("a", "田中", [1, 0]));
    const renamed = upsertSpeakerVoice(first, entry("b", "鈴木", [0.99, 0.01]));
    expect(renamed.speakers).toHaveLength(1);
    expect(renamed.speakers[0]).toMatchObject({ id: "a", name: "鈴木", centroid: [0.99, 0.01] });

    const added = upsertSpeakerVoice(renamed, entry("c", "佐藤", [0, 1]));
    expect(added.speakers.map((voice) => voice.name)).toEqual(["鈴木", "佐藤"]);
  });

  it("引き継ぎに使った id を指定した更新は、centroid が照合範囲から外れていても同じ登録を直す", () => {
    const first = upsertSpeakerVoice(emptySpeakerVoiceStore, entry("a", "田中", [1, 0]));
    const corrected = upsertSpeakerVoice(first, entry("b", "鈴木", [0, 1]), "a");

    expect(corrected.speakers).toHaveLength(1);
    expect(corrected.speakers[0]).toMatchObject({ id: "a", name: "鈴木", centroid: [0, 1] });
  });

  it("指定した id の登録が消えているときは、別の登録として復活させない", () => {
    const corrected = upsertSpeakerVoice(emptySpeakerVoiceStore, entry("b", "鈴木", [0, 1]), "missing");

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
