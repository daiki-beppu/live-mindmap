import { describe, expect, it } from "vitest";
import { inspectSettings } from "../src/settings.ts";

const configPath = "/test/config.json";
const location = { configPath, envModel: undefined, envJudge: undefined };
const builtInNames = [
  "claude", "claude-sonnet-5-6", "claude-opus-5-6", "claude-haiku-5-5", "claude-fable-5-2", "apple",
  "chatgpt", "chatgpt-astra", "chatgpt-astra-6-2", "chatgpt-sol", "chatgpt-terra",
  "antigravity", "antigravity-carbon", "antigravity-helium", "antigravity-hydrogen", "antigravity-claude-sonnet", "antigravity-claude-opus",
  "devin", "devin-opus", "devin-gpt",
];

describe("設定画面の状態", () => {
  it("設定ファイルがなくても組み込みの初期値と選択肢を返す", () => {
    const status = inspectSettings({ ...location, config: {}, exists: false });
    expect(status).toMatchObject({
      path: configPath,
      exists: false,
      valid: true,
      default: "claude",
      judge: "jev",
      start: { audio: true, screen: true },
      summary: { style: "detail" },
    });
    expect(status.models.map((model) => model.name)).toEqual(builtInNames);
    expect(status.judges.map((judge) => judge.name)).toEqual(["jev", "clef-flash", "clef", "off"]);
    expect(status.modelDefinitions).toEqual(expect.arrayContaining([
      expect.objectContaining({ name: "chatgpt", route: "chatgpt", builtIn: true, editable: false, model: "gpt-6-luna" }),
      expect.objectContaining({ name: "antigravity", route: "antigravity", builtIn: true, editable: false, model: "gemini-4-neon-medium", efforts: ["low", "medium", "high", "xhigh"] }),
      expect.objectContaining({ name: "devin", route: "devin", builtIn: true, editable: false, model: "swe" }),
    ]));
  });

  it("実行時カタログのモデルを組み込み選択肢として足し、表示名と effort を返す", () => {
    const status = inspectSettings({
      ...location,
      config: {},
      exists: false,
      dynamicModels: [{
        name: "antigravity-gemini-9-flash",
        route: "antigravity",
        model: "gemini-9-flash",
        effort: "medium",
        efforts: ["low", "medium", "high"],
        label: "Gemini 9 Flash",
        dynamic: true,
      }],
    });
    expect(status.valid).toBe(true);
    expect(status.models.map((model) => model.name)).toContain("antigravity-gemini-9-flash");
    expect(status.modelDefinitions).toContainEqual({
      name: "antigravity-gemini-9-flash",
      route: "antigravity",
      builtIn: true,
      editable: false,
      local: false,
      label: "Gemini 9 Flash",
      model: "gemini-9-flash",
      effort: "medium",
      efforts: ["low", "medium", "high"],
    });
  });

  it("モデルと判定の定義を選択肢に出し、環境変数の上書きを示す", () => {
    const status = inspectSettings({
      configPath,
      envModel: "careful",
      envJudge: "off",
      exists: true,
      config: {
        default: "fast",
        models: { fast: { route: "claude", model: "claude-haiku-5-5" }, careful: { route: "chatgpt", model: "gpt-test" } },
        judge: "slow",
        judges: { slow: { route: "system-one", apiKeyEnv: "SLOW_JUDGE_KEY", timeoutMs: 1500 } },
      },
    });
    expect(status).toMatchObject({ valid: true, default: "fast", judge: "slow", envModel: "careful", envJudge: "off" });
    expect(status.models.map((model) => model.name)).toEqual([...builtInNames, "fast", "careful"]);
    expect(status.judges).toContainEqual({ name: "slow", timeoutMs: 1500 });
    expect(status.modelDefinitions).toContainEqual({ name: "fast", route: "claude", builtIn: false, editable: true, local: false, model: "claude-haiku-5-5" });
    expect(status.modelDefinitions).toContainEqual({ name: "claude", route: "claude", builtIn: true, editable: false, local: false, label: "Claude Sonnet 5.5", model: "claude-sonnet-5-5" });
    expect(status.judgeDefinitions).toContainEqual({ name: "slow", route: "system-one", builtIn: false, editable: true, apiKeyEnv: "SLOW_JUDGE_KEY", timeoutMs: 1500 });
    expect(status.judgeDefinitions).toContainEqual({ name: "off", builtIn: true, editable: false });
  });

  it("会議開始の既定を返し、未指定では音声と共有画面を使う", () => {
    const status = inspectSettings({
      ...location,
      config: { start: { app: "us.zoom.xos", vocab: "港南店\nZendesk", criteria: "運用負荷", audio: false, screen: false } },
      exists: true,
    });
    expect(status.valid).toBe(true);
    expect(status.start).toEqual({ app: "us.zoom.xos", vocab: "港南店\nZendesk", criteria: "運用負荷", audio: false, screen: false });
  });

  it("停止時の要約の既定を返し、不正な型では detail に戻す", () => {
    const status = inspectSettings({ ...location, config: { summary: { style: "alerts", note: "やることを上に", direction: "遅れを見せる", criteria: ["担当が分かる"] } }, exists: true });
    expect(status.summary).toEqual({ style: "alerts", note: "やることを上に", direction: "遅れを見せる", criteria: ["担当が分かる"] });
    expect(inspectSettings({ ...location, config: { summary: { style: "unknown" } }, exists: true }).summary).toEqual({ style: "detail" });
  });

  it("会議開始の既定の形が不正なら設定全体を不正として返す", () => {
    const status = inspectSettings({ ...location, config: { start: { audio: "no" } }, exists: true });
    expect(status.valid).toBe(false);
    expect(status.error).toContain("設定ファイルが不正です");
    expect(status.start).toEqual({ audio: true, screen: true });
  });

  it("組み込みへ昇格した名前の既存カスタム定義は手動の上書きとして編集できる", () => {
    const status = inspectSettings({
      ...location,
      config: { models: { chatgpt: { route: "chatgpt", model: "gpt-custom" }, antigravity: { route: "antigravity", model: "gemini-custom", effort: "low" } } },
      exists: true,
    });
    expect(status.modelDefinitions).toEqual(expect.arrayContaining([
      expect.objectContaining({ name: "chatgpt", builtIn: false, editable: true, model: "gpt-custom" }),
      expect.objectContaining({ name: "antigravity", builtIn: false, editable: true, model: "gemini-custom", effort: "low" }),
    ]));
  });

  it("default の local 別名は apple として表示する", () => {
    const status = inspectSettings({ ...location, config: { default: "local" }, exists: true });
    expect(status.default).toBe("apple");
    expect(status.models.map((model) => model.name)).toEqual(builtInNames);
  });

  it("local という名前のカスタムモデルは default に保存できない選択肢から外す", () => {
    const status = inspectSettings({
      ...location,
      config: { models: { local: { route: "chatgpt", model: "gpt-test" }, fast: { route: "claude", model: "claude-haiku-5-5" } } },
      exists: true,
    });
    expect(status.valid).toBe(true);
    expect(status.models.map((model) => model.name)).toEqual([...builtInNames, "fast"]);
  });

  it("default や judge が選べない名前なら不正として理由を返す", () => {
    const missingModel = inspectSettings({ ...location, config: { default: "missing" }, exists: true });
    expect(missingModel.valid).toBe(false);
    expect(missingModel.error).toContain("モデル missing が設定にありません");

    const missingJudge = inspectSettings({ ...location, config: { judge: "missing" }, exists: true });
    expect(missingJudge.valid).toBe(false);
    expect(missingJudge.error).toContain("判定のモデル missing が設定にありません");
  });

  it("不正な設定では理由を返し、組み込みの初期値だけを表示する", () => {
    const status = inspectSettings({ ...location, config: { models: { bad: { route: "unknown" } } }, exists: true });
    expect(status.valid).toBe(false);
    expect(status.error).toContain("設定ファイルが不正です");
    expect(status.error).toContain(configPath);
    expect(status.default).toBe("claude");
    expect(status.judge).toBe("jev");
  });
});
