import { describe, expect, it } from "vitest";
import { acceptTransferredModel, defaultClaude, listModels, presetModelNames, selectModel, supportsImages, type DynamicCatalogModel } from "../src/modelSelection.ts";

const configPath = "/test/config.json";
const availableMac = { osVersion: "27.0", availability: { status: "available" } };
const models = {
  fast: { route: "claude", model: "claude-haiku-5-5" },
  careful: { route: "claude", model: "claude-opus-5-5" },
  ollama: { route: "openai-compatible", model: "qwen", url: "http://localhost:11434/v1" },
  subscription: { route: "chatgpt", model: "gpt-test" },
};

const select = (flags: { model?: string; local?: boolean }, envModel: string | undefined, config: unknown, dynamicModels?: readonly DynamicCatalogModel[]) =>
  selectModel({ flags, envModel, config, configPath, macState: {}, dynamicModels });

const refused = (result: ReturnType<typeof selectModel>) => {
  expect(result.ok).toBe(false);
  if (result.ok) throw new Error("モデル選択が拒否されませんでした");
  expect(result.lines).toHaveLength(2);
  for (const line of result.lines) {
    expect(line.trim()).not.toBe("");
    expect(line).not.toMatch(/[\r\n]/);
  }
  return result.lines;
};

describe("モデル選択（Issue #663）", () => {
  it.each([
    { flags: { local: true }, config: {} },
    { flags: {}, config: { default: "local" } },
    { flags: { model: "apple" }, config: {} },
  ])("利用不可の Mac ではどのローカル指定も Claude に回さず拒否する ($flags / $config)", ({ flags, config }) => {
    const result = selectModel({ flags, config, configPath, envModel: undefined,
      macState: { osVersion: "27.0", availability: { status: "unavailable", reason: "modelNotReady" } },
    });
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error("利用不可の Mac でセッションが選択されました");
    expect(result.lines.some((line) => line.trim().length > 0)).toBe(true);
  });
  it("一覧は選択と同じ定義・利用可否を使い、apple だけがローカル対象になる", () => {
    const result = listModels({ config: { models }, configPath, macState: availableMac });
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error("有効なモデル定義が拒否されました");
    expect(result.models.filter((model) => model.local).map((model) => model.name)).toEqual(["apple"]);
    expect(result.models.filter((model) => model.reason === undefined).map((model) => model.name).sort()).toEqual(["antigravity", "antigravity-carbon", "antigravity-claude-opus", "antigravity-claude-sonnet", "antigravity-helium", "antigravity-hydrogen", "apple", "careful", "chatgpt", "chatgpt-astra", "chatgpt-astra-6-2", "chatgpt-sol", "chatgpt-terra", "claude", "claude-fable-5-2", "claude-haiku-5-5", "claude-opus-5-6", "claude-sonnet-5-6", "devin", "devin-gpt", "devin-opus", "fast", "ollama", "subscription"]);
    expect(listModels({ config: { models: { apple: models.fast } }, configPath, macState: {} }).ok).toBe(false);
  });

  it("実行時カタログは名前解決に使い、静的プリセットと同じモデルは重複させない", () => {
    const dynamicModels = [
      { name: "chatgpt-gpt-7-cosmos", route: "chatgpt" as const, model: "gpt-7-cosmos", label: "GPT-7 Cosmos", dynamic: true },
      { name: "chatgpt-dynamic-luna", route: "chatgpt" as const, model: "gpt-6-luna", label: "duplicate", dynamic: true },
    ];
    const listed = listModels({ config: {}, configPath, macState: availableMac, dynamicModels });
    expect(listed.ok).toBe(true);
    if (!listed.ok) throw new Error("有効な一覧を取得できません");
    expect(listed.models.filter((model) => "model" in model && model.model === "gpt-7-cosmos")).toHaveLength(1);
    expect(listed.models.filter((model) => "model" in model && model.model === "gpt-6-luna")).toHaveLength(1);
    expect(select({ model: "chatgpt-gpt-7-cosmos" }, undefined, {}, dynamicModels)).toMatchObject({
      ok: true,
      model: { name: "chatgpt-gpt-7-cosmos", route: "chatgpt", model: "gpt-7-cosmos", label: "GPT-7 Cosmos" },
    });
  });

  it("実行時カタログは同じモデルの静的プリセットを名前を保ったまま新しい定義へ更新する", () => {
    const dynamicModels = [{
      name: "antigravity-gemini-4-neon-live",
      route: "antigravity" as const,
      model: "gemini-4-neon",
      effort: "high" as const,
      efforts: ["low", "high"] as const,
      label: "Gemini 4 Neon Live",
      dynamic: true,
    }];
    expect(select({ model: "antigravity" }, undefined, {}, dynamicModels)).toMatchObject({
      ok: true,
      model: {
        name: "antigravity",
        route: "antigravity",
        model: "gemini-4-neon",
        effort: "high",
        efforts: ["low", "high"],
        label: "Gemini 4 Neon Live",
      },
    });
  });

  it("保存済みの動的モデルも同じ実行モデルのまま新しい effort 情報へ追従する", () => {
    const dynamicModels = [{
      name: "antigravity-gemini-9-flash",
      route: "antigravity" as const,
      model: "gemini-9-flash",
      effort: "high" as const,
      efforts: ["low", "high", "xhigh"] as const,
      label: "Gemini 9 Flash Live",
      dynamic: true,
    }];
    const config = { models: {
      "antigravity-gemini-9-flash": { route: "antigravity", model: "gemini-9-flash", effort: "medium", efforts: ["low", "medium"], label: "保存時の表示" },
      "antigravity-gemini-9-flash-high": { route: "antigravity", model: "gemini-9-flash-high" },
    } };
    for (const [name, effort] of [["antigravity-gemini-9-flash", "medium"], ["antigravity-gemini-9-flash-high", undefined]] as const) {
      const result = select({ model: name }, undefined, config, dynamicModels);
      expect(result).toMatchObject({
        ok: true,
        model: {
          name,
          efforts: ["low", "high", "xhigh"],
          label: "Gemini 9 Flash Live",
          dynamic: true,
        },
      });
      expect(result.ok && result.model.route === "antigravity" ? result.model.effort : undefined).toBe(effort);
    }
  });

  it("モデル ID に書いた effort は実行時カタログの既定 effort で置き換えない", () => {
    const dynamicModels = [{
      name: "antigravity-gemini-9-flash",
      route: "antigravity" as const,
      model: "gemini-9-flash",
      effort: "medium" as const,
      efforts: ["low", "medium", "high"] as const,
      label: "Gemini 9 Flash",
      dynamic: true,
    }];
    const config = { models: { pinned: { route: "antigravity", model: "gemini-9-flash-low" } } };
    expect(select({ model: "pinned" }, undefined, config, dynamicModels)).toMatchObject({
      ok: true,
      model: { name: "pinned", model: "gemini-9-flash-low", efforts: ["low", "medium", "high"] },
    });
    const result = select({ model: "pinned" }, undefined, config, dynamicModels);
    expect(result.ok && "effort" in result.model ? result.model.effort : undefined).toBeUndefined();
  });

  it("転送した Claude・互換・ChatGPT モデルは実行できるが、他モデルの local・apple 上書きは拒否する", () => {
    expect(acceptTransferredModel(defaultClaude)).toEqual({ ok: true, model: defaultClaude });
    const compatible = { name: "ollama", ...models.ollama, route: "openai-compatible" as const, local: false };
    expect(acceptTransferredModel(compatible)).toEqual({ ok: true, model: compatible });
    const subscription = { name: "subscription", ...models.subscription, route: "chatgpt" as const, local: false };
    expect(acceptTransferredModel(subscription)).toEqual({ ok: true, model: subscription });
    for (const model of [
      { ...defaultClaude, local: true },
      { ...defaultClaude, name: "apple" },
      { ...compatible, local: true },
      { ...subscription, local: true },
    ]) expect(acceptTransferredModel(model).ok).toBe(false);
  });

  it.each([false, true])("転送した組み込み apple はローカルの推論先として受理する（local=%s）", (local) => {
    expect(acceptTransferredModel({ name: "apple", route: "apple", local })).toEqual({
      ok: true, model: { name: "apple", route: "apple", local: true },
    });
  });

  it.each([null, [], { models: [] }, { default: 42 }])("設定の外形が不正なら既定 Claude に回さず拒否する (%j)", (config) => {
    const result = select({}, undefined, config);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.lines).toHaveLength(1);
  });

  it("C9: 設定に judges・judge があっても差分更新のモデルの選択は断られない", () => {
    const config = { default: "fast", models, judge: "off", judges: { custom: { route: "system-one", apiKeyEnv: "CUSTOM_KEY" } } };
    expect(select({}, undefined, config)).toMatchObject({ ok: true, model: { name: "fast", route: "claude", model: models.fast.model }, local: false });
    expect(listModels({ config, configPath, macState: availableMac }).ok).toBe(true);
    expect(selectModel({ flags: { local: true }, envModel: undefined, config, configPath, macState: availableMac })).toMatchObject({ ok: true, local: true });
  });

  it.each([{ unknownKey: true }, { judges: { off: 1 }, extra: 1 }])("C9: judges・judge 以外の知らないトップレベルのキーは今までどおり 1 行で断る (%j)", (config) => {
    const result = select({}, undefined, config);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.lines).toHaveLength(1);
  });

  it("invDefaultClaude: 設定も指定もなければ従来の Claude", () => {
    expect(select({}, undefined, {})).toMatchObject({
      ok: true, model: { name: "claude", route: "claude", model: "claude-sonnet-5-5" }, local: false,
    });
  });

  it.each([
    { flags: { model: "fast" }, env: "careful", config: { default: "claude", models }, name: "fast", model: models.fast.model },
    { flags: {}, env: "careful", config: { default: "fast", models }, name: "careful", model: models.careful.model },
    { flags: {}, env: undefined, config: { default: "fast", models }, name: "fast", model: models.fast.model },
    { flags: { model: "fast" }, env: undefined, config: { default: "local", models }, name: "fast", model: models.fast.model },
    { flags: {}, env: "fast", config: { default: "local", models }, name: "fast", model: models.fast.model },
  ])("selectionPriority: $flags / $env / $config.default → $name", ({ flags, env, config, name, model }) => {
    expect(select(flags, env, config)).toMatchObject({ ok: true, model: { name, route: "claude", model }, local: false });
  });

  it("組み込み claude の定義を上書きできる", () => {
    expect(select({}, undefined, { models: { claude: models.fast } })).toMatchObject({
      ok: true, model: { name: "claude", ...models.fast }, local: false,
    });
  });

  it.each([
    { flags: { local: true }, env: "careful", config: { default: "fast", models } },
    { flags: {}, env: undefined, config: { default: "local", models } },
    { flags: { model: "apple" }, env: undefined, config: {} },
    { flags: { model: "apple", local: true }, env: undefined, config: {} },
  ])("使える Mac では Apple / local を選び、--local が無くてもローカルになる ($flags)", ({ flags, env, config }) => {
    expect(selectModel({ flags, envModel: env, config, configPath, macState: availableMac })).toEqual({
      ok: true, model: { name: "apple", route: "apple", local: true }, local: true,
    });
  });

  it.each([
    { macState: { osVersion: "27.0", availability: { status: "unavailable", reason: "appleIntelligenceNotEnabled" } }, reason: /オフ/, action: /システム設定/ },
    { macState: { osVersion: "27.0", availability: { status: "unavailable", reason: "deviceNotEligible" } }, reason: /機種/, action: /対応/ },
    { macState: { osVersion: "26.4", availability: { status: "available" } }, reason: /macOS 27.*26\.4/, action: /更新|アップデート/ },
    { macState: { osVersion: "27.0", availability: { status: "unavailable", reason: "modelNotReady" } }, reason: /準備中/, action: /待|しばらく/ },
    { macState: { osVersion: "27.0", availability: { status: "unavailable", reason: "futureReason" } }, reason: /futureReason/, action: /確認|確かめ|やり直|再試行/ },
  ])("使えない Mac の apple は理由と次の行動を二行で示し、一覧にも同じ理由を映す ($macState)", ({ macState, reason, action }) => {
    const lines = refused(selectModel({ flags: { model: "apple" }, envModel: "claude", config: {}, configPath, macState }));
    expect(lines[0]).toMatch(reason);
    expect(lines[1]).toMatch(action);
    const listed = listModels({ config: {}, configPath, macState });
    expect(listed.ok).toBe(true);
    if (!listed.ok) throw new Error("有効な一覧を取得できません");
    expect(listed.models.find((model) => model.name === "apple")).toMatchObject({ local: true, reason: lines[0] });
    expect(selectModel({ flags: { model: "claude" }, envModel: undefined, config: {}, configPath, macState })).toMatchObject({ ok: true, model: defaultClaude });
  });

  it.each(["claude", "fast", "ollama", "subscription"])("invLocalWithOtherRefused: --local と %s の併用は拒む", (name) => {
    const lines = refused(select({ local: true, model: name }, undefined, { models }));
    expect(lines[0]).toContain(`ローカルモードでは ${name} を選べません`);
    expect(lines[1]).toContain("apple");
  });

  it.each([
    { flags: { model: "subscription" }, env: "fast", default: "careful" },
    { flags: {}, env: "subscription", default: "fast" },
    { flags: {}, env: undefined, default: "subscription" },
  ])("C04: 設定名で ChatGPT を選べる ($flags / $env / $default)", ({ flags, env, default: defaultName }) => {
    expect(select(flags, env, { default: defaultName, models })).toEqual({
      ok: true, model: { name: "subscription", ...models.subscription, local: false }, local: false,
    });
  });

  it.each([
    { route: "chatgpt" },
    { route: "chatgpt", model: "" },
    { ...models.subscription, url: "https://test.invalid/v1" },
    { ...models.subscription, apiKeyEnv: "SYNTHETIC_KEY" },
  ])("C04: ChatGPT は model 必須、url・apiKeyEnv 禁止 (%j)", (definition) => {
    const result = select({ model: "subscription" }, undefined, { models: { subscription: definition } });
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error("契約外の ChatGPT 設定が受理されました");
    expect(result.lines).toHaveLength(1);
  });

  it("C04: supportsImages は chatgpt を常に false にする", () => {
    expect(supportsImages({ name: "subscription", route: "chatgpt", model: "gpt-test", local: false })).toBe(false);
    expect(supportsImages({ name: "subscription", route: "chatgpt", model: "gpt-test", local: false, images: true })).toBe(false);
    expect(supportsImages(defaultClaude)).toBe(true);
    expect(supportsImages({ ...defaultClaude, images: false })).toBe(false);
  });

  it("Antigravity は model 必須・effort 任意で、images・maxTokens・extraBody・url・apiKeyEnv を拒む", () => {
    const valid = {
      models: {
        neon: { route: "antigravity", model: "gemini-4-neon-medium" },
        carbon: { route: "antigravity", model: "gemini-4-carbon", effort: "low" },
      },
    };
    expect(select({ model: "neon" }, undefined, valid)).toEqual({
      ok: true,
      model: { name: "neon", route: "antigravity", model: "gemini-4-neon-medium", local: false },
      local: false,
    });
    expect(select({ model: "carbon" }, undefined, valid)).toEqual({
      ok: true,
      model: { name: "carbon", route: "antigravity", model: "gemini-4-carbon", effort: "low", local: false },
      local: false,
    });
    expect(select({ local: true, model: "neon" }, undefined, valid).ok).toBe(false);
    for (const bad of [
      { route: "antigravity" },
      { route: "antigravity", model: "" },
      { route: "antigravity", model: "gemini-4-carbon", effort: "ultra" },
      { route: "antigravity", model: "gemini-4-carbon", images: true },
      { route: "antigravity", model: "gemini-4-carbon", maxTokens: 1024 },
      { route: "antigravity", model: "gemini-4-carbon", extraBody: { a: 1 } },
      { route: "antigravity", model: "gemini-4-carbon", url: "https://test.invalid/v1" },
      { route: "antigravity", model: "gemini-4-carbon", apiKeyEnv: "KEY" },
    ]) {
      const result = select({ model: "bad" }, undefined, { models: { bad } });
      expect(result.ok).toBe(false);
    }
  });

  it("Devin は model 必須で、stateless を受け、images・maxTokens・extraBody・url・apiKeyEnv・effort を拒む", () => {
    const valid = { models: { devin: { route: "devin", model: "swe" } } };
    expect(select({ model: "devin" }, undefined, valid)).toEqual({
      ok: true,
      model: { name: "devin", route: "devin", model: "swe", local: false },
      local: false,
    });
    expect(select({ model: "devin-stateless" }, undefined, { models: { "devin-stateless": { route: "devin", model: "swe", stateless: true } } })).toMatchObject({
      ok: true,
      model: { name: "devin-stateless", route: "devin", model: "swe", stateless: true, local: false },
    });
    expect(select({ local: true, model: "devin" }, undefined, valid).ok).toBe(false);
    expect(supportsImages({ name: "devin", route: "devin", model: "swe", local: false })).toBe(false);
    for (const bad of [
      { route: "devin" },
      { route: "devin", model: "" },
      { route: "devin", model: "swe", images: true },
      { route: "devin", model: "swe", maxTokens: 1024 },
      { route: "devin", model: "swe", extraBody: { a: 1 } },
      { route: "devin", model: "swe", url: "https://test.invalid/v1" },
      { route: "devin", model: "swe", apiKeyEnv: "KEY" },
      { route: "devin", model: "swe", effort: "low" },
    ]) {
      expect(select({ model: "bad" }, undefined, { models: { bad } }).ok).toBe(false);
    }
  });

  it("7 項目を持つ OpenAI 互換の定義は設定エラーにならない", () => {
    const config = { models: { compatible: {
      route: "openai-compatible", model: "qwen", url: "http://localhost:11434/v1",
      apiKeyEnv: "TEST_MODEL_KEY", images: false, maxTokens: 4096, extraBody: { temperature: 0 },
    } } };
    expect(select({ model: "claude" }, undefined, config)).toMatchObject({ ok: true });
    expect(select({ model: "compatible" }, undefined, config)).toEqual({ ok: true, model: { name: "compatible", ...config.models.compatible, local: false }, local: false });
  });

  it.each([
    { flags: { model: "ollama" }, env: "fast", default: "careful" },
    { flags: {}, env: "ollama", default: "fast" },
    { flags: {}, env: undefined, default: "ollama" },
  ])("C01: 互換経路も選択優先順位を保ちlocalhostをlocal扱いしない ($flags / $env / $default)", ({ flags, env, default: defaultName }) => {
    expect(select(flags, env, { default: defaultName, models })).toEqual({
      ok: true, model: { name: "ollama", ...models.ollama, local: false }, local: false,
    });
  });

  it("unknownModelDiagnostic: missing は候補と設定パスを含む 2 行", () => {
    const lines = refused(select({ model: "missing" }, undefined, { models }));
    expect(lines[0]).toContain("missing");
    expect(lines[0]).toContain("設定にありません");
    for (const candidate of [...presetModelNames, "apple", ...Object.keys(models)]) expect(lines[1]).toContain(candidate);
    expect(lines[1]).toContain(configPath);
  });

  it.each([
    { name: "claude-sonnet-5-6", route: "claude", model: "claude-sonnet-5-6" },
    { name: "claude-opus-5-6", route: "claude", model: "claude-opus-5-6" },
    { name: "claude-haiku-5-5", route: "claude", model: "claude-haiku-5-5" },
    { name: "claude-fable-5-2", route: "claude", model: "claude-fable-5-2" },
    { name: "chatgpt", route: "chatgpt", model: "gpt-6-luna" },
    { name: "chatgpt-astra", route: "chatgpt", model: "gpt-6.3-astra" },
    { name: "chatgpt-astra-6-2", route: "chatgpt", model: "gpt-6.2-astra" },
    { name: "chatgpt-sol", route: "chatgpt", model: "gpt-6.2-sol" },
    { name: "chatgpt-terra", route: "chatgpt", model: "gpt-6.1-terra" },
    { name: "antigravity", route: "antigravity", model: "gemini-4-neon-medium" },
    { name: "antigravity-carbon", route: "antigravity", model: "gemini-4-carbon-medium" },
    { name: "antigravity-helium", route: "antigravity", model: "gemini-helium-high" },
    { name: "antigravity-hydrogen", route: "antigravity", model: "gemini-4-hydrogen-medium" },
    { name: "antigravity-claude-sonnet", route: "antigravity", model: "claude-sonnet-5-5-medium" },
    { name: "antigravity-claude-opus", route: "antigravity", model: "claude-opus-5-5-medium" },
    { name: "devin", route: "devin", model: "swe" },
    { name: "devin-opus", route: "devin", model: "opus" },
    { name: "devin-gpt", route: "devin", model: "gpt" },
  ])("組み込みの $name は設定なしで正式名を選べる", ({ name, route, model }) => {
    expect(select({ model: name }, undefined, {})).toMatchObject({
      ok: true,
      model: { name, route, model, local: false },
      local: false,
    });
  });

  it.each([
    { name: "apple", definition: { route: "claude", model: "override" }, field: "apple" },
    { name: "bad", definition: { route: "openai-compatible", model: "qwen" }, field: "url" },
    { name: "bad", definition: { route: "invalid", model: "qwen" }, field: "route" },
    { name: "bad", definition: { route: "claude", model: 123 }, field: "model" },
    { name: "bad", definition: { route: "claude", model: "qwen", images: "false" }, field: "images" },
    { name: "bad", definition: { route: "claude", model: "qwen", maxTokens: "4096" }, field: "maxTokens" },
    { name: "bad", definition: { route: "openai-compatible", model: "qwen", url: "http://localhost", apiKeyEnv: 1 }, field: "apiKeyEnv" },
    { name: "bad", definition: { route: "claude", model: "qwen", extraBody: [] }, field: "extraBody" },
  ])("configDiagnostic: models.$name の $field の誤りは 1 行で拒む", ({ name, definition, field }) => {
    const result = select({ model: "claude" }, undefined, { models: { [name]: definition } });
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error("不正な設定が受理されました");
    expect(result.lines).toHaveLength(1);
    expect(result.lines[0]).toMatch(/^設定ファイルが不正です: .+（.+: .+）$/);
    expect(result.lines[0]).toContain(configPath);
    expect(result.lines[0]).toContain(`models.${name}`);
    if (name !== "apple") expect(result.lines[0]).toContain(field);
    expect(result.lines[0]).not.toMatch(/[\r\n]/);
  });
});
