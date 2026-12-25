import { describe, expect, it } from "@effect/vitest";
import { emptySpeakerVoiceStore, formatSpeakerVoiceTable, forgetSpeakerVoice, mergeSpeakerVoiceDuplicates, uniqueSpeakerVoiceMatch, upsertSpeakerVoice } from "../src/core/index.ts";

const entry = (id: string, name: string, centroid: readonly number[]) => ({ id, name, centroid, updatedAt: "2026-12-15T00:00:00.000Z" });
const unit = (degrees: number) => {
  const radians = degrees * Math.PI / 180;
  return [Math.cos(radians), Math.sin(radians)];
};
// evidenceA・evidenceB は cos 0.82、evidenceQuery はどちらとも cos 0.88。
const evidenceA = [1, 0, 0, 0];
const evidenceB = [0.82, 0.5723635208501675, 0, 0];
const evidenceQuery = [0.88, 0.2767471968945865, 0.38601941532905953, 0];
const competingEvidence = (similarity: number) => [...evidenceQuery.slice(0, 3).map((x) => x * similarity), Math.sqrt(1 - similarity ** 2)];

describe("話者の声の特徴の表", () => {
  it("離れた同名の別登録を弱い一致の裏付けに使わない", () => {
    const speakers = [entry("a", "田中", unit(-30)), entry("b", "田中", unit(30))];
    expect(uniqueSpeakerVoiceMatch(mergeSpeakerVoiceDuplicates({ version: 1, speakers }), unit(0))).toBeUndefined();
  });

  it("最新の登録が先頭でも古い見本で置き換えない", () => {
    const newest = { ...entry("a", "田中", unit(0)), updatedAt: "2026-12-16T00:00:00.000Z" };
    const merged = mergeSpeakerVoiceDuplicates({ version: 1, speakers: [newest, entry("b", "田中", unit(20))] });
    expect(merged.speakers[0]?.centroids).toEqual([newest.centroid]);
  });

  it("近い見本の入れ替えで橋が消える前に同名の登録をまとめる", () => {
    const speakers = [entry("a", "田中", unit(0)), entry("b", "田中", unit(-20)), entry("c", "田中", unit(35))];
    expect(mergeSpeakerVoiceDuplicates({ version: 1, speakers }).speakers).toHaveLength(1);
  });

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

  it("0.85 以上 0.9 未満の声は、独立した同名の見本が複数支え、別名の候補と十分離れているときだけ返す", () => {
    const target = { ...entry("target", "田中", evidenceA), centroids: [evidenceA, evidenceB] };
    const single = entry("single", "田中", evidenceA);
    const sameSample = entry("same-sample", "田中", evidenceA);
    const nearOther = entry("near", "鈴木", competingEvidence(0.84));
    const farOther = entry("far", "鈴木", competingEvidence(0.78));

    expect(uniqueSpeakerVoiceMatch({ version: 1, speakers: [single, farOther] }, evidenceQuery)).toBeUndefined();
    expect(uniqueSpeakerVoiceMatch({ version: 1, speakers: [single, sameSample, farOther] }, evidenceQuery)).toBeUndefined();
    expect(uniqueSpeakerVoiceMatch({ version: 1, speakers: [target, nearOther] }, evidenceQuery)).toBeUndefined();
    expect(uniqueSpeakerVoiceMatch({ version: 1, speakers: [target, farOther] }, evidenceQuery)?.voice.id).toBe("target");
  });

  it("弱い一致の首位に裏付けがなくても、次に近い同名の登録が裏付け済みなら返す", () => {
    const residual86 = Math.sqrt(1 - 0.86 ** 2);
    const residual88 = Math.sqrt(1 - 0.88 ** 2);
    const unsupported = entry("unsupported", "田中", [0.88, 0, residual88]);
    const supportedSamples = [[0.86, residual86, 0], [0.86, -residual86, 0]];
    const supported = { ...entry("supported", "田中", supportedSamples[0]!), centroids: supportedSamples };

    expect(uniqueSpeakerVoiceMatch({ version: 1, speakers: [unsupported, supported] }, [1, 0, 0])?.voice.id).toBe("supported");
  });

  it("0.9 以上の強い一致では、従来どおり 0.9 未満の別名を曖昧な候補にしない", () => {
    const store = {
      version: 1 as const,
      speakers: [entry("target", "田中", [1, 0]), entry("other", "鈴木", unit(28))],
    };

    expect(uniqueSpeakerVoiceMatch(store, [1, 0])?.voice.id).toBe("target");
  });

  it("同じ登録に残した複数の見本のどれかに近ければ返す", () => {
    const voice = { ...entry("a", "田中", [1, 0]), centroids: [[1, 0], unit(35)] };
    const store = { version: 1 as const, speakers: [voice] };

    expect(uniqueSpeakerVoiceMatch(store, unit(34))?.voice.id).toBe("a");
  });

  it("近い同名の重複登録は複数見本の 1 件へまとめ、遠い同名は残す", () => {
    const older = { ...entry("a", "田中", evidenceA), updatedAt: "2026-12-15T00:00:00.000Z" };
    const newer = { ...entry("b", "田中", evidenceB), updatedAt: "2026-12-16T00:00:00.000Z" };
    const distant = entry("c", "田中", [0, 0, 0, 1]);

    const merged = mergeSpeakerVoiceDuplicates({ version: 1, speakers: [older, newer, distant] });

    expect(merged.speakers).toHaveLength(2);
    expect(merged.speakers[0]).toMatchObject({ id: "a", name: "田中", centroid: evidenceB, updatedAt: newer.updatedAt });
    expect(merged.speakers[0]?.centroids).toHaveLength(2);
    expect(merged.speakers[1]).toMatchObject({ id: "c", name: "田中" });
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

  it("同じ名前で 0.8 以上に近い声は登録を増やさず、ずれた見本を同じ登録へ足す", () => {
    const first = upsertSpeakerVoice(emptySpeakerVoiceStore, entry("a", "田中", [1, 0]));
    const updated = upsertSpeakerVoice(first, entry("b", "田中", unit(35)));

    expect(updated.speakers).toHaveLength(1);
    expect(updated.speakers[0]).toMatchObject({ id: "a", name: "田中", centroid: unit(35) });
    expect(updated.speakers[0]?.centroids).toHaveLength(2);
    expect(updated.speakers[0]?.centroids?.[1]).toEqual(unit(35));

    const refined = upsertSpeakerVoice(updated, entry("c", "田中", unit(34)));
    expect(refined.speakers).toHaveLength(1);
    expect(refined.speakers[0]?.centroids).toHaveLength(2);
    expect(refined.speakers[0]?.centroids?.[1]).toEqual(unit(34));
  });

  it("途中の見本が橋になる同名の重複も一度でまとめる", () => {
    const merged = mergeSpeakerVoiceDuplicates({
      version: 1,
      speakers: [entry("a", "田中", unit(-35)), entry("b", "田中", unit(35)), entry("bridge", "田中", unit(0))],
    });

    expect(merged.speakers).toHaveLength(1);
    expect(merged.speakers[0]?.centroids).toHaveLength(3);
  });

  it("近い見本を入れ替えても新しい見本を最後へ残す", () => {
    const first = { ...entry("a", "田中", [1, 0]), centroids: [[1, 0], [0, 1]] };

    const updated = upsertSpeakerVoice({ version: 1, speakers: [first] }, entry("b", "田中", [0.99, 0.01]));

    expect(updated.speakers[0]?.centroids).toEqual([[0, 1], [0.99, 0.01]]);
  });

  it("同じ名前でも 0.8 に届かない声は別人かもしれないので別に足す", () => {
    const first = upsertSpeakerVoice(emptySpeakerVoiceStore, entry("a", "田中", [1, 0]));
    const added = upsertSpeakerVoice(first, entry("b", "田中", unit(40)));

    expect(added.speakers).toHaveLength(2);
    expect(added.speakers[1]).toMatchObject({ id: "b", name: "田中", centroid: unit(40) });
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
