import { describe, expect, it } from "@effect/vitest";
import { isConservativeNoop } from "../src/core/noopFilter.ts";

describe("isConservativeNoop", () => {
  it("完全一致の相槌と終了挨拶だけを除外する", () => {
    expect(isConservativeNoop("助かります", [])).toBe(true);
    expect(isConservativeNoop("はい、わかりました", [])).toBe(true);
    expect(isConservativeNoop("お疲れさまでした", [])).toBe(true);
    expect(isConservativeNoop("見えてます", [])).toBe(false);
    expect(isConservativeNoop("お願いします", [])).toBe(false);
    expect(isConservativeNoop("それで合ってます", [])).toBe(false);
    expect(isConservativeNoop("それで合ってます？", [])).toBe(false);
  });

  it("直前とほぼ同じ長い言い直しだけを除外し、短い部分一致は残す", () => {
    const previous = ["全体の雰囲気は悪くない感じ"];
    expect(isConservativeNoop("全体の雰囲気は、悪くない感じ。", previous)).toBe(true);
    expect(isConservativeNoop("悪くない感じ", previous)).toBe(false);
  });

  it("曜日や名前だけが変わる訂正は言い直しとして捨てない", () => {
    expect(isConservativeNoop("話題は駅前のビール", ["話題は駅前のビル"])).toBe(false);
    expect(isConservativeNoop("作業は木曜にしよう", ["作業は金曜にしよう"])).toBe(false);
    expect(isConservativeNoop("案内は上でいいですー", ["案内は上でいいですー"])).toBe(false);
  });

  it("決定・数値・質問・画面共有への言及を含む発言は似ていても残す", () => {
    expect(isConservativeNoop("3件に決めます", ["3件に決めます"])).toBe(false);
    expect(isConservativeNoop("画面の数字はどう読みますか", ["画面の数字はどう読みますか"])).toBe(false);
    expect(isConservativeNoop("これでいいの？", ["これでいいの？"])).toBe(false);
  });
});
