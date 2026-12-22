import { describe, expect, it } from "@effect/vitest";
import { Effect } from "effect";
import { makeCatalogCache, chatgptModelLabel, parseAnthropicModels, parseAntigravityModels, parseDevinModels } from "../src/modelCatalog.ts";

describe("実行時モデルカタログの解釈", () => {
  it.effect("両タブの同時取得でもカタログの問い合わせは一度だけ行う", () => Effect.gen(function* () {
    let calls = 0;
    const fetch = yield* makeCatalogCache(Effect.gen(function* () {
      calls++;
      yield* Effect.yieldNow;
      return [];
    }));
    yield* Effect.all([fetch, fetch], { concurrency: "unbounded" });
    expect(calls).toBe(1);
  }));

  it("Antigravity の effort 付きモデルを base model へまとめ、選べる effort を保持する", () => {
    const entries = parseAntigravityModels({
      status: "SUCCESS",
      command: {
        name: "models",
        data: {
          models: [
            { id: "gemini-9-flash-low", label: "Gemini 9 Flash (Low)" },
            { id: "gemini-9-flash-medium", label: "Gemini 9 Flash (Medium)" },
            { id: "gemini-9-flash-high", label: "Gemini 9 Flash (High)" },
            { id: "claude-next-max", label: "Claude Next (Max)" },
          ],
        },
      },
    });
    expect(entries).toEqual([
      {
        name: "antigravity-gemini-9-flash",
        route: "antigravity",
        model: "gemini-9-flash",
        effort: "medium",
        efforts: ["low", "medium", "high"],
        label: "Gemini 9 Flash",
        dynamic: true,
      },
      {
        name: "antigravity-claude-next",
        route: "antigravity",
        model: "claude-next",
        effort: "max",
        efforts: ["max"],
        label: "Claude Next",
        dynamic: true,
      },
    ]);
  });

  it("Anthropic API の一覧を Claude の実行候補にする", () => {
    expect(parseAnthropicModels({
      data: [
        { id: "claude-opus-5-6", display_name: "Claude Opus 5.6" },
        { id: "claude-next-7-1" },
      ],
    })).toEqual([
      { name: "claude-opus-5-6", route: "claude", model: "claude-opus-5-6", label: "Claude Opus 5.6", dynamic: true },
      { name: "claude-next-7-1", route: "claude", model: "claude-next-7-1", label: "Claude Next 7.1", dynamic: true },
    ]);
  });

  it("Devin の family 一覧から family id と表示名を取る", () => {
    expect(parseDevinModels({
      families: [
        { family_uid: "swe", family_label: "SWE", aliases: ["swe"] },
        { family_uid: "future", family_label: "Future", aliases: ["future"] },
      ],
    })).toEqual([
      { name: "devin-swe", route: "devin", model: "swe", label: "Devin SWE", dynamic: true },
      { name: "devin-future", route: "devin", model: "future", label: "Devin Future", dynamic: true },
    ]);
  });

  it("Devin の平坦なモデル一覧も読み、利用不可は落とす", () => {
    expect(parseDevinModels({
      models: [
        { uid: "new-model", name: "New Model", allowed: true },
        { uid: "blocked", name: "Blocked", allowed: false },
      ],
    })).toEqual([
      { name: "devin-new-model", route: "devin", model: "new-model", label: "Devin New Model", dynamic: true },
    ]);
  });

  it("ChatGPT のモデル id を短い公式名にする", () => {
    expect(chatgptModelLabel("gpt-7.1-cosmos")).toBe("GPT-7.1 Cosmos");
    expect(chatgptModelLabel("gpt-7")).toBe("GPT-7");
  });
});
