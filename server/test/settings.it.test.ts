import { chmod, mkdtemp, readFile, readlink, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { describe, expect, it } from "@effect/vitest";
import { NodeFileSystem } from "@effect/platform-node";
import { Cause, ConfigProvider, Deferred, Effect, FileSystem, Layer, Queue, Result, Stream } from "effect";
import { Helpers, type HelperExitInfo, type HelperLaunchOptions } from "../src/helpers.ts";
import { SessionSinks } from "../src/sessionSinks.ts";
import { readSettings, saveSettings } from "../src/settings.ts";
import { StartupChecks } from "../src/startupChecks.ts";
import { fakeExportServices } from "./fixtures/exportServices.ts";
import { readyManagedDeps } from "./fixtures/readyManagedDeps.ts";
import { updaterLayer } from "./fixtures/sessionLayers.ts";
import { startedServer } from "./fixtures/startedServer.ts";
import { MODEL_TRANSFER_HEADER, modelTransferTokenPath } from "../src/modelTransferToken.ts";
import { helperChecks } from "./fixtures/helperCheck.ts";
import { DynamicModelCatalog } from "../src/modelCatalog.ts";

const layerFor = (configPath: string, env: Readonly<Record<string, string>> = {}) =>
  Layer.mergeAll(
    NodeFileSystem.layer,
    ConfigProvider.layer(ConfigProvider.fromEnvRecord({ HOME: join(configPath, "unused-home"), LIVE_MINDMAP_CONFIG: configPath, ...env })),
  );

const withTempDir = <A, E, R>(use: (dir: string) => Effect.Effect<A, E, R>) =>
  Effect.acquireRelease(
    Effect.tryPromise(() => mkdtemp(join(tmpdir(), "live-mindmap-settings-"))),
    (dir) => Effect.promise(() => rm(dir, { recursive: true, force: true })),
  ).pipe(Effect.flatMap(use), Effect.scoped);

const unusedHelpers = Layer.succeed(Helpers)(Helpers.of({
  check: () => Effect.die("設定のテストでは helper を使わない"),
  installSpeechJa: Stream.die("設定のテストでは helper を使わない"),
  creationDate: () => Effect.die("設定のテストでは helper を使わない"),
  apps: Effect.succeed([]),
  launch: () => Effect.die("設定のテストでは helper を使わない"),
}));

const serverLayers = () => ({
  helpers: unusedHelpers,
  startupChecks: StartupChecks.layer({ prepareUpdater: () => Effect.succeed({ layer: updaterLayer(() => Effect.succeed({ ops: [] })) }) }).pipe(Layer.provide(fakeExportServices())),
  sessionSinks: SessionSinks.layer.pipe(Layer.provide(fakeExportServices())),
  managedDeps: readyManagedDeps,
});

describe("設定ファイルの読み書き", () => {
  it.live("設定ファイルがなくても初期値を返し、保存後は再読込で残る", () => withTempDir((dir) => Effect.gen(function* () {
    const configPath = join(dir, "custom-config.json");
    const layer = layerFor(configPath);
    const initial = yield* readSettings().pipe(Effect.provide(layer));
    expect(initial).toMatchObject({ path: configPath, exists: false, valid: true, default: "claude", judge: "jev" });

    const saved = yield* saveSettings({ default: "apple", judge: "off" }).pipe(Effect.provide(layer));
    expect(saved).toMatchObject({ exists: true, valid: true, default: "apple", judge: "off" });

    const reloaded = yield* readSettings().pipe(Effect.provide(layer));
    expect(reloaded).toMatchObject({ exists: true, valid: true, default: "apple", judge: "off" });
    expect(JSON.parse(yield* Effect.tryPromise(() => readFile(configPath, "utf8")))).toEqual({ default: "apple", judge: "off" });
  })));

  it.live("組み込みの初期値は設定ファイルへ書かず、判定の振り分けとローカル開始を妨げない", () => withTempDir((dir) => Effect.gen(function* () {
    const configPath = join(dir, "config.json");
    const layer = layerFor(configPath);

    yield* saveSettings({ default: "claude", judge: "clef" }).pipe(Effect.provide(layer));
    expect(JSON.parse(yield* Effect.tryPromise(() => readFile(configPath, "utf8")))).toEqual({ judge: "clef" });

    yield* saveSettings({ default: "apple", judge: "jev" }).pipe(Effect.provide(layer));
    expect(JSON.parse(yield* Effect.tryPromise(() => readFile(configPath, "utf8")))).toEqual({ default: "apple" });

    yield* saveSettings({ default: "claude", judge: "jev" }).pipe(Effect.provide(layer));
    expect(JSON.parse(yield* Effect.tryPromise(() => readFile(configPath, "utf8")))).toEqual({});
  })));

  it.live("組み込み名と衝突して候補から外れた実行時モデルは既定の保存で復活させない", () => withTempDir((dir) => Effect.gen(function* () {
    const configPath = join(dir, "config.json");
    const collision = { name: "devin-gpt", route: "devin", model: "devin-gpt", dynamic: true } as const;
    const saved = yield* saveSettings({ default: "devin-gpt", judge: "jev" }, [collision]).pipe(Effect.provide(layerFor(configPath)));
    expect(saved.modelDefinitions.find((model) => model.name === "devin-gpt")).toMatchObject({ model: "gpt", builtIn: true });
    expect(JSON.parse(yield* Effect.tryPromise(() => readFile(configPath, "utf8")))).toEqual({ default: "devin-gpt" });
  })));

  it.live("実行時カタログのモデルを既定に保存するときは実行定義も設定ファイルへ残す", () => withTempDir((dir) => Effect.gen(function* () {
    const configPath = join(dir, "config.json");
    const dynamicModel = {
      name: "antigravity-gemini-9-flash",
      route: "antigravity" as const,
      model: "gemini-9-flash",
      effort: "medium" as const,
      efforts: ["low", "medium", "high"] as const,
      label: "Gemini 9 Flash",
      dynamic: true,
    };
    yield* saveSettings({ default: dynamicModel.name, judge: "off" }, [dynamicModel]).pipe(Effect.provide(layerFor(configPath)));
    expect(JSON.parse(yield* Effect.tryPromise(() => readFile(configPath, "utf8")))).toEqual({
      default: dynamicModel.name,
      judge: "off",
      models: {
        [dynamicModel.name]: { route: "antigravity", model: "gemini-9-flash", effort: "medium", efforts: ["low", "medium", "high"], label: "Gemini 9 Flash" },
      },
    });
    const offline = yield* readSettings().pipe(Effect.provide(layerFor(configPath)));
    expect(offline).toMatchObject({ valid: true, default: dynamicModel.name, judge: "off" });

    const rejected = yield* Effect.result(saveSettings({ models: { remove: [dynamicModel.name] } }, [dynamicModel]).pipe(Effect.provide(layerFor(configPath))));
    expect(Result.isFailure(rejected)).toBe(true);
    if (Result.isFailure(rejected)) expect(rejected.failure).toMatchObject({ _tag: "SettingsSelectionInvalid" });

    yield* saveSettings({ default: "claude", judge: "off", models: { remove: [dynamicModel.name] } }, [dynamicModel]).pipe(Effect.provide(layerFor(configPath)));
    expect(JSON.parse(yield* Effect.tryPromise(() => readFile(configPath, "utf8")))).toEqual({
      judge: "off",
    });
  })));

  it.live("会議開始の既定を保存し、組み込み値はファイルに書かない", () => withTempDir((dir) => Effect.gen(function* () {
    const configPath = join(dir, "config.json");
    const layer = layerFor(configPath);

    const saved = yield* saveSettings({
      default: "apple",
      judge: "off",
      start: { app: "us.zoom.xos", vocab: "港南店\nZendesk\tゼンデスク", criteria: "運用負荷\n品質", audio: false, screen: false },
    }).pipe(Effect.provide(layer));
    expect(saved.start).toEqual({ app: "us.zoom.xos", vocab: "港南店\nZendesk\tゼンデスク", criteria: "運用負荷\n品質", audio: false, screen: false });
    expect(JSON.parse(yield* Effect.tryPromise(() => readFile(configPath, "utf8")))).toEqual({
      default: "apple",
      judge: "off",
      start: { app: "us.zoom.xos", vocab: "港南店\nZendesk\tゼンデスク", criteria: "運用負荷\n品質", audio: false, screen: false },
    });

    yield* saveSettings({ default: "claude", judge: "jev", start: { app: "us.zoom.xos", vocab: "", criteria: "", audio: true, screen: true } }).pipe(Effect.provide(layer));
    expect(JSON.parse(yield* Effect.tryPromise(() => readFile(configPath, "utf8")))).toEqual({ start: { app: "us.zoom.xos" } });

    yield* saveSettings({ default: "claude", judge: "jev", start: { app: "", vocab: "", criteria: "", audio: true, screen: true } }).pipe(Effect.provide(layer));
    expect(JSON.parse(yield* Effect.tryPromise(() => readFile(configPath, "utf8")))).toEqual({});
  })));

  it.live("停止時の要約の既定を保存し、組み込み値はファイルに書かない", () => withTempDir((dir) => Effect.gen(function* () {
    const configPath = join(dir, "config.json");
    const layer = layerFor(configPath);

    const saved = yield* saveSettings({ summary: { style: "alerts", note: "やることを上に", direction: "遅れを見せる", criteria: ["担当が分かる"] } }).pipe(Effect.provide(layer));
    expect(saved.summary).toEqual({ style: "alerts", note: "やることを上に", direction: "遅れを見せる", criteria: ["担当が分かる"] });
    expect(JSON.parse(yield* Effect.tryPromise(() => readFile(configPath, "utf8")))).toEqual({ summary: { style: "alerts", note: "やることを上に", direction: "遅れを見せる", criteria: ["担当が分かる"] } });

    yield* saveSettings({ summary: { style: "detail", note: "", direction: "", criteria: [] } }).pipe(Effect.provide(layer));
    expect(JSON.parse(yield* Effect.tryPromise(() => readFile(configPath, "utf8")))).toEqual({});
  })));

  it.live("summary を送らないクライアントの保存は停止時の要約の既定を保持する", () => withTempDir((dir) => Effect.gen(function* () {
    const configPath = join(dir, "config.json");
    yield* Effect.tryPromise(() => writeFile(configPath, JSON.stringify({ summary: { style: "off", note: "残す注文" } })));
    const layer = layerFor(configPath);

    yield* saveSettings({ default: "apple", judge: "off" }).pipe(Effect.provide(layer));
    expect(JSON.parse(yield* Effect.tryPromise(() => readFile(configPath, "utf8")))).toEqual({ default: "apple", judge: "off", summary: { style: "off", note: "残す注文" } });
  })));

  it.live("start を送らない古いクライアントの保存は会議開始の既定を保持する", () => withTempDir((dir) => Effect.gen(function* () {
    const configPath = join(dir, "config.json");
    yield* Effect.tryPromise(() => writeFile(configPath, JSON.stringify({ start: { app: "us.zoom.xos", audio: false } })));
    const layer = layerFor(configPath);

    yield* saveSettings({ default: "apple", judge: "off" }).pipe(Effect.provide(layer));
    expect(JSON.parse(yield* Effect.tryPromise(() => readFile(configPath, "utf8")))).toEqual({ default: "apple", judge: "off", start: { app: "us.zoom.xos", audio: false } });
  })));

  it.live("会議開始の既定は送った項目だけを変え、空文字で本文を外す", () => withTempDir((dir) => Effect.gen(function* () {
    const configPath = join(dir, "config.json");
    yield* Effect.tryPromise(() => writeFile(configPath, JSON.stringify({
      start: { app: "keep.app", vocab: "残す語", criteria: "残す軸", audio: false, screen: false },
    })));
    const layer = layerFor(configPath);

    const saved = yield* saveSettings({ default: "claude", judge: "jev", start: { app: "", audio: true } }).pipe(Effect.provide(layer));
    expect(saved.start).toEqual({ vocab: "残す語", criteria: "残す軸", audio: true, screen: false });
    expect(JSON.parse(yield* Effect.tryPromise(() => readFile(configPath, "utf8")))).toEqual({
      start: { vocab: "残す語", criteria: "残す軸", screen: false },
    });
  })));

  it.live("default と judge は画面に見える値を対で正規化する", () => withTempDir((dir) => Effect.gen(function* () {
    const configPath = join(dir, "config.json");
    const layer = layerFor(configPath);

    yield* Effect.tryPromise(() => writeFile(configPath, JSON.stringify({ judge: "jev" })));
    yield* saveSettings({ default: "apple", judge: "jev" }).pipe(Effect.provide(layer));
    expect(JSON.parse(yield* Effect.tryPromise(() => readFile(configPath, "utf8")))).toEqual({ default: "apple" });

    yield* Effect.tryPromise(() => writeFile(configPath, JSON.stringify({ default: "claude" })));
    yield* saveSettings({ default: "claude", judge: "clef" }).pipe(Effect.provide(layer));
    expect(JSON.parse(yield* Effect.tryPromise(() => readFile(configPath, "utf8")))).toEqual({ judge: "clef" });
  })));

  it.live("会議開始の既定だけの保存は default・judge の明示を保持する", () => withTempDir((dir) => Effect.gen(function* () {
    const configPath = join(dir, "config.json");
    yield* Effect.tryPromise(() => writeFile(configPath, JSON.stringify({ default: "claude", judge: "jev" })));
    const layer = layerFor(configPath);

    yield* saveSettings({ start: { audio: false } }).pipe(Effect.provide(layer));
    expect(JSON.parse(yield* Effect.tryPromise(() => readFile(configPath, "utf8")))).toEqual({
      default: "claude",
      judge: "jev",
      start: { audio: false },
    });
  })));

  it.live("apple と明示的なクラウド判定の組み合わせは保存前に断る", () => withTempDir((dir) => Effect.gen(function* () {
    const configPath = join(dir, "config.json");
    const original = JSON.stringify({ judge: "clef" });
    yield* Effect.tryPromise(() => writeFile(configPath, original));
    const saved = yield* Effect.result(saveSettings({ default: "apple", judge: "clef", start: { audio: false } }).pipe(Effect.provide(layerFor(configPath))));
    expect(saved._tag).toBe("Failure");
    if (saved._tag === "Failure") expect(saved.failure._tag).toBe("SettingsSelectionInvalid");
    expect(yield* Effect.tryPromise(() => readFile(configPath, "utf8"))).toBe(original);
  })));

  it.live("default・judge の片方だけの更新は断る", () => withTempDir((dir) => Effect.gen(function* () {
    const configPath = join(dir, "config.json");
    const saved = yield* Effect.result(saveSettings({ default: "apple" }).pipe(Effect.provide(layerFor(configPath))));
    expect(saved._tag).toBe("Failure");
    if (saved._tag === "Failure") {
      expect(saved.failure._tag).toBe("SettingsSelectionInvalid");
      if (saved.failure._tag === "SettingsSelectionInvalid") expect(saved.failure.message).toContain("一緒に送って");
    }
  })));

  it.live("編集対象外の models・judges を保持し、環境変数の上書きを返す", () => withTempDir((dir) => Effect.gen(function* () {
    const configPath = join(dir, "config.json");
    const models = {
      fast: { route: "claude", model: "claude-haiku-5-5" },
      careful: { route: "chatgpt", model: "gpt-test" },
    };
    const judges = { slow: { route: "system-one", apiKeyEnv: "SLOW_JUDGE_KEY", timeoutMs: 1500 } };
    yield* Effect.tryPromise(() => writeFile(configPath, JSON.stringify({ default: "fast", models, judge: "slow", judges })));
    const layer = layerFor(configPath, { LIVE_MINDMAP_MODEL: "careful", LIVE_MINDMAP_JUDGE: "off" });

    const saved = yield* saveSettings({ default: "careful", judge: "off" }).pipe(Effect.provide(layer));
    expect(saved).toMatchObject({ default: "careful", judge: "off", envModel: "careful", envJudge: "off" });
    expect(JSON.parse(yield* Effect.tryPromise(() => readFile(configPath, "utf8")))).toEqual({ default: "careful", models, judge: "off", judges });
  })));

  it.live("カスタムモデルの定義を追加・変更・削除し、extraBody は同じ経路の変更で保持する", () => withTempDir((dir) => Effect.gen(function* () {
    const configPath = join(dir, "config.json");
    const layer = layerFor(configPath);

    const added = yield* saveSettings({ models: { upsert: [{ name: "my-runtime", route: "openai-compatible", model: "qwen", url: "http://127.0.0.1:11434/v1", apiKeyEnv: "MY_RUNTIME_KEY", images: false, maxTokens: 900 }] } }).pipe(Effect.provide(layer));
    expect(added.modelDefinitions).toContainEqual({ name: "my-runtime", route: "openai-compatible", builtIn: false, editable: true, local: false, model: "qwen", url: "http://127.0.0.1:11434/v1", apiKeyEnv: "MY_RUNTIME_KEY", images: false, maxTokens: 900 });
    expect(JSON.parse(yield* Effect.tryPromise(() => readFile(configPath, "utf8")))).toEqual({
      models: { "my-runtime": { route: "openai-compatible", model: "qwen", url: "http://127.0.0.1:11434/v1", apiKeyEnv: "MY_RUNTIME_KEY", images: false, maxTokens: 900 } },
    });

    yield* Effect.tryPromise(() => writeFile(configPath, JSON.stringify({ models: { "my-runtime": { route: "openai-compatible", model: "qwen", url: "http://127.0.0.1:11434/v1", images: true, extraBody: { seed: 17 } } } })));
    yield* saveSettings({ models: { upsert: [{ name: "my-runtime", route: "openai-compatible", model: "qwen2", url: "http://127.0.0.1:11434/v1" }] } }).pipe(Effect.provide(layer));
    expect(JSON.parse(yield* Effect.tryPromise(() => readFile(configPath, "utf8")))).toEqual({
      models: { "my-runtime": { route: "openai-compatible", model: "qwen2", url: "http://127.0.0.1:11434/v1", images: true, extraBody: { seed: 17 } } },
    });

    yield* Effect.tryPromise(() => writeFile(configPath, JSON.stringify({ models: { "my-devin": { route: "devin", model: "swe", stateless: true } } })));
    yield* saveSettings({ models: { upsert: [{ name: "my-devin", route: "devin", model: "swe" }] } }).pipe(Effect.provide(layer));
    expect(JSON.parse(yield* Effect.tryPromise(() => readFile(configPath, "utf8")))).toEqual({
      models: { "my-devin": { route: "devin", model: "swe", stateless: true } },
    });

    const removed = yield* saveSettings({ models: { remove: ["my-runtime", "my-devin"] } }).pipe(Effect.provide(layer));
    expect(removed.modelDefinitions.map((definition) => definition.name)).toEqual(["claude", "claude-sonnet-5-6", "claude-opus-5-6", "claude-haiku-5-5", "claude-fable-5-2", "apple", "chatgpt", "chatgpt-astra", "chatgpt-astra-6-2", "chatgpt-sol", "chatgpt-terra", "antigravity", "antigravity-carbon", "antigravity-helium", "antigravity-hydrogen", "antigravity-claude-sonnet", "antigravity-claude-opus", "devin", "devin-opus", "devin-gpt"]);
    expect(JSON.parse(yield* Effect.tryPromise(() => readFile(configPath, "utf8")))).toEqual({});
  })));

  it.live("既定に選んだ組み込みモデルの上書きは削除すると組み込みへ戻す", () => withTempDir((dir) => Effect.gen(function* () {
    const configPath = join(dir, "config.json");
    yield* Effect.tryPromise(() => writeFile(configPath, JSON.stringify({
      default: "chatgpt",
      models: { chatgpt: { route: "chatgpt", model: "gpt-custom" } },
    })));

    const saved = yield* saveSettings({ models: { remove: ["chatgpt"] } }).pipe(Effect.provide(layerFor(configPath)));
    expect(saved).toMatchObject({ valid: true, default: "chatgpt" });
    expect(saved.modelDefinitions.find((definition) => definition.name === "chatgpt")).toMatchObject({ builtIn: true, editable: false, model: "gpt-6-luna" });
    expect(JSON.parse(yield* Effect.tryPromise(() => readFile(configPath, "utf8")))).toEqual({ default: "chatgpt" });
  })));

  it.live("保存済みの実行時モデルを編集しても同じモデルの表示名と effort 候補は残す", () => withTempDir((dir) => Effect.gen(function* () {
    const configPath = join(dir, "config.json");
    yield* Effect.tryPromise(() => writeFile(configPath, JSON.stringify({
      models: {
        "agy-future": { route: "antigravity", model: "gemini-9-flash", effort: "medium", efforts: ["low", "medium", "high"], label: "Gemini 9 Flash" },
      },
    })));
    yield* saveSettings({ models: { upsert: [{ name: "agy-future", route: "antigravity", model: "gemini-9-flash", effort: "high" }] } }).pipe(Effect.provide(layerFor(configPath)));
    const expected = {
      models: {
        "agy-future": { route: "antigravity", model: "gemini-9-flash", effort: "high", efforts: ["low", "medium", "high"], label: "Gemini 9 Flash" },
      },
    };
    expect(JSON.parse(yield* Effect.tryPromise(() => readFile(configPath, "utf8")))).toEqual(expected);

    const rejected = yield* Effect.result(saveSettings({ models: { upsert: [{ name: "agy-future", route: "antigravity", model: "gemini-9-flash", effort: "max" }] } }).pipe(Effect.provide(layerFor(configPath))));
    expect(Result.isFailure(rejected)).toBe(true);
    if (Result.isFailure(rejected)) expect(rejected.failure).toMatchObject({ _tag: "SettingsSelectionInvalid" });
    expect(JSON.parse(yield* Effect.tryPromise(() => readFile(configPath, "utf8")))).toEqual(expected);
  })));

  it.live("組み込みへ昇格した名前の既存カスタムモデルは変更・削除でき、新規作成は断る", () => withTempDir((dir) => Effect.gen(function* () {
    const configPath = join(dir, "config.json");
    yield* Effect.tryPromise(() => writeFile(configPath, JSON.stringify({ models: { chatgpt: { route: "chatgpt", model: "gpt-custom" } } })));
    const layer = layerFor(configPath);

    const changed = yield* saveSettings({ models: { upsert: [{ name: "chatgpt", route: "chatgpt", model: "gpt-custom-2" }] } }).pipe(Effect.provide(layer));
    expect(changed.modelDefinitions).toContainEqual(expect.objectContaining({ name: "chatgpt", builtIn: false, editable: true, model: "gpt-custom-2" }));

    const removed = yield* saveSettings({ models: { remove: ["chatgpt"] } }).pipe(Effect.provide(layer));
    expect(removed.modelDefinitions).toContainEqual(expect.objectContaining({ name: "chatgpt", builtIn: true, editable: false, model: "gpt-6-luna" }));

    const created = yield* Effect.result(saveSettings({ models: { upsert: [{ name: "chatgpt", route: "chatgpt", model: "gpt-custom-3" }] } }).pipe(Effect.provide(layer)));
    expect(Result.isFailure(created)).toBe(true);
    if (Result.isFailure(created)) expect(created.failure).toMatchObject({ _tag: "SettingsSelectionInvalid" });
    expect(JSON.parse(yield* Effect.tryPromise(() => readFile(configPath, "utf8")))).toEqual({});
  })));

  it.live("組み込みモデルと不正なモデル定義の保存は元のファイルを残して断る", () => withTempDir((dir) => Effect.gen(function* () {
    const configPath = join(dir, "config.json");
    const original = JSON.stringify({ models: { custom: { route: "chatgpt", model: "gpt-test" } } });
    yield* Effect.tryPromise(() => writeFile(configPath, original));
    const layer = layerFor(configPath);

    for (const body of [
      { models: { remove: ["apple"] } },
      { models: { upsert: [{ name: "claude", route: "claude", model: "claude-haiku-5-5" }] } },
      { models: { upsert: [{ name: "chatgpt", route: "chatgpt", model: "gpt-new" }] } },
      { models: { upsert: [{ name: "broken", route: "openai-compatible", model: "qwen" }] } },
      { models: { upsert: [{ name: " broken", route: "chatgpt", model: "gpt-test" }] } },
      { models: { upsert: [{ name: "broken", route: "devin", model: "swe", images: false }] } },
      { models: { upsert: [{ name: "broken", route: "antigravity", model: "gemini-4-carbon-medium", effort: "xhigh" }] } },
    ] as const) {
      const saved = yield* Effect.result(saveSettings(body).pipe(Effect.provide(layer)));
      expect(Result.isFailure(saved)).toBe(true);
      if (Result.isFailure(saved)) expect(saved.failure).toMatchObject({ _tag: "SettingsSelectionInvalid" });
    }
    expect(yield* Effect.tryPromise(() => readFile(configPath, "utf8"))).toBe(original);
  })));

  it.live("apiKeyEnv に環境変数名以外を保存せず、エラーにも入力値を含めない", () => withTempDir((dir) => Effect.gen(function* () {
    const configPath = join(dir, "config.json");
    const layer = layerFor(configPath);
    yield* Effect.tryPromise(() => writeFile(configPath, "{}"));
    for (const apiKeyEnv of ["sk-example-key", "KEY=value", "1KEY", "MY KEY"]) {
      for (const body of [
        { models: { upsert: [{ name: "custom", route: "openai-compatible", model: "test", url: "https://example.com", apiKeyEnv }] } },
        { judges: { upsert: [{ name: "custom", apiKeyEnv }] } },
      ] as const) {
        const saved = yield* Effect.result(saveSettings(body).pipe(Effect.provide(layer)));
        expect(Result.isFailure(saved)).toBe(true);
        if (Result.isFailure(saved)) {
          expect(saved.failure).toMatchObject({ _tag: "SettingsSelectionInvalid" });
          expect(saved.failure.message).not.toContain(apiKeyEnv);
        }
      }
    }
    expect(yield* Effect.tryPromise(() => readFile(configPath, "utf8"))).toBe("{}");
  })));

  it.live("カスタム判定の定義を追加・変更・削除し、組み込みは守る", () => withTempDir((dir) => Effect.gen(function* () {
    const configPath = join(dir, "config.json");
    const layer = layerFor(configPath);

    const added = yield* saveSettings({ judges: { upsert: [{ name: "my-judge", apiKeyEnv: "MY_JUDGE_KEY", url: "https://judge.example.com/v1/systemone", timeoutMs: 1500 }] } }).pipe(Effect.provide(layer));
    expect(added.judgeDefinitions).toContainEqual({ name: "my-judge", route: "system-one", builtIn: false, editable: true, apiKeyEnv: "MY_JUDGE_KEY", url: "https://judge.example.com/v1/systemone", timeoutMs: 1500 });
    expect(JSON.parse(yield* Effect.tryPromise(() => readFile(configPath, "utf8")))).toEqual({
      judges: { "my-judge": { route: "system-one", apiKeyEnv: "MY_JUDGE_KEY", url: "https://judge.example.com/v1/systemone", timeoutMs: 1500 } },
    });

    yield* saveSettings({ judges: { upsert: [{ name: "my-judge", apiKeyEnv: "OTHER_JUDGE_KEY", model: "judge-v2" }] } }).pipe(Effect.provide(layer));
    expect(JSON.parse(yield* Effect.tryPromise(() => readFile(configPath, "utf8")))).toEqual({
      judges: { "my-judge": { route: "system-one", apiKeyEnv: "OTHER_JUDGE_KEY", model: "judge-v2" } },
    });

    const protectedSave = yield* Effect.result(saveSettings({ judges: { remove: ["jev"] } }).pipe(Effect.provide(layer)));
    expect(Result.isFailure(protectedSave)).toBe(true);
    if (Result.isFailure(protectedSave)) expect(protectedSave.failure).toMatchObject({ _tag: "SettingsSelectionInvalid" });

    yield* saveSettings({ judges: { remove: ["my-judge"] } }).pipe(Effect.provide(layer));
    expect(JSON.parse(yield* Effect.tryPromise(() => readFile(configPath, "utf8")))).toEqual({});
  })));

  it.live("選択中のカスタム定義の削除は保存後の設定が壊れるため断る", () => withTempDir((dir) => Effect.gen(function* () {
    const configPath = join(dir, "config.json");
    const original = JSON.stringify({ default: "fast", models: { fast: { route: "claude", model: "claude-haiku-5-5" } }, judge: "slow", judges: { slow: { route: "system-one", apiKeyEnv: "SLOW_KEY" } } });
    yield* Effect.tryPromise(() => writeFile(configPath, original));
    const layer = layerFor(configPath);

    for (const body of [
      { models: { remove: ["fast"] } },
      { judges: { remove: ["slow"] } },
    ] as const) {
      const saved = yield* Effect.result(saveSettings(body).pipe(Effect.provide(layer)));
      expect(Result.isFailure(saved)).toBe(true);
      if (Result.isFailure(saved)) expect(saved.failure).toMatchObject({ _tag: "SettingsSelectionInvalid" });
    }
    expect(yield* Effect.tryPromise(() => readFile(configPath, "utf8"))).toBe(original);
  })));

  it.live("local という名前のカスタムモデルは default への保存を断る", () => withTempDir((dir) => Effect.gen(function* () {
    const configPath = join(dir, "config.json");
    const original = { models: { local: { route: "chatgpt", model: "gpt-test" } } };
    yield* Effect.tryPromise(() => writeFile(configPath, JSON.stringify(original)));
    const layer = layerFor(configPath);

    const saved = yield* Effect.result(saveSettings({ default: "local", judge: "off" }).pipe(Effect.provide(layer)));
    expect(Result.isFailure(saved)).toBe(true);
    if (Result.isFailure(saved)) expect(saved.failure).toMatchObject({ _tag: "SettingsSelectionInvalid" });
    expect(JSON.parse(yield* Effect.tryPromise(() => readFile(configPath, "utf8")))).toEqual(original);
  })));

  it.live("不正な JSON を上書きせず、理由を返して元のファイルを残す", () => withTempDir((dir) => Effect.gen(function* () {
    const configPath = join(dir, "config.json");
    const broken = "{ broken\n";
    yield* Effect.tryPromise(() => writeFile(configPath, broken));
    const layer = layerFor(configPath);

    const read = yield* readSettings().pipe(Effect.provide(layer));
    expect(read.valid).toBe(false);
    expect(read.error).toContain("JSON として読めません");

    const saved = yield* Effect.result(saveSettings({ default: "claude", judge: "off" }).pipe(Effect.provide(layer)));
    expect(Result.isFailure(saved)).toBe(true);
    if (Result.isFailure(saved)) expect(saved.failure).toMatchObject({ _tag: "SettingsRefused" });
    expect(yield* Effect.tryPromise(() => readFile(configPath, "utf8"))).toBe(broken);
  })));

  it.live("選べない名前は書かずに断る", () => withTempDir((dir) => Effect.gen(function* () {
    const configPath = join(dir, "config.json");
    yield* Effect.tryPromise(() => writeFile(configPath, JSON.stringify({ default: "claude", judge: "jev" })));
    const layer = layerFor(configPath);

    const saved = yield* Effect.result(saveSettings({ default: "missing", judge: "off" }).pipe(Effect.provide(layer)));
    expect(Result.isFailure(saved)).toBe(true);
    if (Result.isFailure(saved)) expect(saved.failure).toMatchObject({ _tag: "SettingsSelectionInvalid" });
    expect(JSON.parse(yield* Effect.tryPromise(() => readFile(configPath, "utf8")))).toEqual({ default: "claude", judge: "jev" });
  })));

  it.live("保存に失敗しても元のファイルを壊さず原因を返す", () => withTempDir((dir) => Effect.gen(function* () {
    const configPath = join(dir, "config.json");
    const original = JSON.stringify({ default: "claude", judge: "jev" });
    yield* Effect.tryPromise(() => writeFile(configPath, original));
    yield* Effect.tryPromise(() => chmod(dir, 0o500));
    const layer = layerFor(configPath);

    const saved = yield* Effect.result(saveSettings({ default: "apple", judge: "off" }).pipe(Effect.provide(layer)));
    yield* Effect.tryPromise(() => chmod(dir, 0o700));
    expect(Result.isFailure(saved)).toBe(true);
    if (Result.isFailure(saved)) {
      expect(saved.failure).toMatchObject({ _tag: "SettingsWriteFailed" });
      expect(saved.failure.message).toContain(configPath);
    }
    expect(yield* Effect.tryPromise(() => readFile(configPath, "utf8"))).toBe(original);
  })));

  it.live("設定ファイルが symlink でもリンクを残してリンク先を更新する", () => withTempDir((dir) => Effect.gen(function* () {
    const configPath = join(dir, "config.json");
    const targetPath = join(dir, "target.json");
    yield* Effect.tryPromise(() => writeFile(targetPath, JSON.stringify({ default: "claude", judge: "off" })));
    yield* Effect.tryPromise(() => symlink(targetPath, configPath));
    const layer = layerFor(configPath);

    const saved = yield* saveSettings({ default: "apple", judge: "off" }).pipe(Effect.provide(layer));
    expect(saved).toMatchObject({ default: "apple", judge: "off" });
    expect(yield* Effect.tryPromise(() => readlink(configPath))).toBe(targetPath);
    expect(JSON.parse(yield* Effect.tryPromise(() => readFile(targetPath, "utf8")))).toEqual({ default: "apple", judge: "off" });
  })));

  it.live("読み込み後に symlink が切り替わっても読んだリンク先へ保存する", () => withTempDir((dir) => Effect.gen(function* () {
    const configPath = join(dir, "config.json");
    const firstTarget = join(dir, "first.json");
    const secondTarget = join(dir, "second.json");
    const secondOriginal = { judge: "off" };
    yield* Effect.tryPromise(() => writeFile(firstTarget, JSON.stringify({ judge: "off" })));
    yield* Effect.tryPromise(() => writeFile(secondTarget, JSON.stringify(secondOriginal)));
    yield* Effect.tryPromise(() => symlink(firstTarget, configPath));
    let switched = false;
    const files = Layer.effect(FileSystem.FileSystem, Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      return {
        ...fs,
        readFileString: (path, options) => Effect.gen(function* () {
          const text = yield* fs.readFileString(path, options);
          if (!switched && (path === configPath || path === firstTarget)) {
            switched = true;
            yield* Effect.promise(async () => {
              await rm(configPath, { force: true });
              await symlink(secondTarget, configPath);
            });
          }
          return text;
        }),
      } satisfies FileSystem.FileSystem;
    })).pipe(Layer.provide(NodeFileSystem.layer));
    const layer = Layer.merge(files, ConfigProvider.layer(ConfigProvider.fromEnvRecord({ HOME: join(dir, "home"), LIVE_MINDMAP_CONFIG: configPath })));

    yield* saveSettings({ default: "apple", judge: "off" }).pipe(Effect.provide(layer));
    expect(JSON.parse(yield* Effect.tryPromise(() => readFile(firstTarget, "utf8")))).toEqual({ default: "apple", judge: "off" });
    expect(JSON.parse(yield* Effect.tryPromise(() => readFile(secondTarget, "utf8")))).toEqual(secondOriginal);
  })));

  it.live("壊れた symlink は置き換えずに保存失敗を返す", () => withTempDir((dir) => Effect.gen(function* () {
    const configPath = join(dir, "config.json");
    const missingTarget = join(dir, "missing.json");
    yield* Effect.tryPromise(() => symlink(missingTarget, configPath));
    const layer = layerFor(configPath);

    const saved = yield* Effect.result(saveSettings({ default: "apple", judge: "off" }).pipe(Effect.provide(layer)));
    expect(Result.isFailure(saved)).toBe(true);
    if (Result.isFailure(saved)) expect(saved.failure).toMatchObject({ _tag: "SettingsWriteFailed" });
    expect(yield* Effect.tryPromise(() => readlink(configPath))).toBe(missingTarget);
  })));

  it.live("HTTP の設定口は LIVE_MINDMAP_CONFIG を読み書きし、外部 Origin を断る", () => withTempDir((dir) => Effect.gen(function* () {
    const configPath = join(dir, "config.json");
    const absoluteSessionsDir = join(dir, "sessions");
    const server = yield* startedServer({ port: 0, sessionsDir: relative(process.cwd(), absoluteSessionsDir) }, serverLayers()).pipe(
      Effect.provide(ConfigProvider.layer(ConfigProvider.fromEnvRecord({ HOME: join(dir, "home"), LIVE_MINDMAP_CONFIG: configPath }))),
    );
    const url = `http://127.0.0.1:${server.port}/settings/config`;
    const expectedTokenPath = modelTransferTokenPath(absoluteSessionsDir, server.port);
    const token = yield* Effect.tryPromise(() => readFile(expectedTokenPath, "utf8"));
    const writeHeaders = { "content-type": "application/json", [MODEL_TRANSFER_HEADER]: token };

    const initial = yield* Effect.tryPromise(async () => {
      const response = await fetch(url);
      return { status: response.status, body: await response.json() };
    });
    expect(initial.status).toBe(200);
    expect(initial.body).toMatchObject({ path: configPath, exists: false, valid: true, default: "claude", judge: "jev", modelTransferTokenPath: expectedTokenPath });

    const unauthenticated = yield* Effect.tryPromise(() => fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ default: "apple", judge: "off" }) }));
    expect(unauthenticated.status).toBe(403);

    const saved = yield* Effect.tryPromise(async () => {
      const response = await fetch(url, { method: "POST", headers: writeHeaders, body: JSON.stringify({ default: "apple", judge: "off" }) });
      return { status: response.status, body: await response.json() };
    });
    expect(saved.status).toBe(200);
    expect(saved.body).toMatchObject({ exists: true, valid: true, default: "apple", judge: "off", modelTransferTokenPath: expectedTokenPath });
    expect(JSON.parse(yield* Effect.tryPromise(() => readFile(configPath, "utf8")))).toEqual({ default: "apple", judge: "off" });

    const forbidden = yield* Effect.tryPromise(() => fetch(url, { headers: { origin: "https://evil.example" } }));
    expect(forbidden.status).toBe(403);
  })));

  it.live("開始前確認は app を省いた本文でもほかの欄を検査し、未指定は日本語で返す", () => withTempDir((dir) => Effect.gen(function* () {
    const server = yield* startedServer({ port: 0, sessionsDir: join(dir, "sessions") }, serverLayers()).pipe(
      Effect.provide(ConfigProvider.layer(ConfigProvider.fromEnvRecord({ HOME: join(dir, "home"), LIVE_MINDMAP_CONFIG: join(dir, "config.json") }))),
    );
    const check = (body: unknown) => Effect.tryPromise(async () => {
      const response = await fetch(`http://127.0.0.1:${server.port}/session/start-configured/check`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      return { status: response.status, body: await response.json() };
    });

    const missingApp = yield* check({});
    expect(missingApp.status).toBe(400);
    expect(missingApp.body.error).toContain("会議アプリの bundle id がありません");

    const badAgenda = yield* check({ agenda: "議題だけ" });
    expect(badAgenda.status).toBe(400);
    expect(badAgenda.body.error).toContain("議題: 1 行目は `目的:");
  })));

  it.live("HTTP の設定口と開始前確認は実行時カタログのモデルを使う", () => withTempDir((dir) => Effect.gen(function* () {
    const configPath = join(dir, "config.json");
    const sessionsDir = join(dir, "sessions");
    const dynamicModel = {
      name: "antigravity-gemini-9-flash",
      route: "antigravity" as const,
      model: "gemini-9-flash",
      effort: "medium" as const,
      efforts: ["low", "medium", "high"] as const,
      label: "Gemini 9 Flash",
      dynamic: true,
    };
    const modelCatalog = Layer.succeed(DynamicModelCatalog)(DynamicModelCatalog.of({ fetch: Effect.succeed([dynamicModel]) }));
    const server = yield* startedServer({ port: 0, sessionsDir }, { ...serverLayers(), modelCatalog }).pipe(
      Effect.provide(ConfigProvider.layer(ConfigProvider.fromEnvRecord({ HOME: join(dir, "home"), LIVE_MINDMAP_CONFIG: configPath }))),
    );
    const settings = yield* Effect.tryPromise(async () => {
      const response = await fetch(`http://127.0.0.1:${server.port}/settings/config`);
      return { status: response.status, body: await response.json() };
    });
    expect(settings.status).toBe(200);
    expect(settings.body.models).toContainEqual(expect.objectContaining({ name: dynamicModel.name, route: "antigravity" }));
    expect(settings.body.modelDefinitions).toContainEqual(expect.objectContaining({
      name: dynamicModel.name,
      label: "Gemini 9 Flash",
      model: "gemini-9-flash",
      builtIn: true,
      editable: false,
      effort: "medium",
      efforts: ["low", "medium", "high"],
    }));

    const checked = yield* Effect.tryPromise(() => fetch(`http://127.0.0.1:${server.port}/session/start-configured/check`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ app: "us.zoom.xos", model: dynamicModel.name, judge: "off", effort: "high" }),
    }));
    expect(checked.status).toBe(200);

    const invalidEffort = yield* Effect.tryPromise(() => fetch(`http://127.0.0.1:${server.port}/session/start-configured/check`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ app: "us.zoom.xos", model: dynamicModel.name, judge: "off", effort: "max" }),
    }));
    expect(invalidEffort.status).toBe(400);
    expect((yield* Effect.tryPromise(() => invalidEffort.json())).error).toContain("gemini-9-flash の effort は low・medium・high から選んでください");
  })));

  it.live("HTTP の名前解決開始は設定と今回の本文を使い、組めない選択と議題は開始前に断る", () => withTempDir((dir) => Effect.gen(function* () {
    const configPath = join(dir, "config.json");
    yield* Effect.tryPromise(() => writeFile(configPath, JSON.stringify({
      default: "remote",
      models: { remote: { route: "openai-compatible", model: "synthetic", url: "http://127.0.0.1:1/v1" } },
      judge: "off",
      start: { app: "us.zoom.xos", vocab: "港南店\nZendesk", criteria: "運用負荷\n品質", audio: false, screen: false },
    })));
    const launches: HelperLaunchOptions[] = [];
    const helpers = Layer.succeed(Helpers, Helpers.of({
      ...helperChecks(),
      apps: Effect.succeed([]),
      launch: (args) => Effect.gen(function* () {
        launches.push(args);
        const queue = yield* Queue.make<string, Cause.Done>();
        Queue.offerUnsafe(queue, JSON.stringify({ type: "speaker-off", start: 0, reason: "モデルなし" }));
        const exited = yield* Deferred.make<HelperExitInfo>();
        const stop = Effect.asVoid(Effect.andThen(Queue.end(queue), Deferred.succeed(exited, { code: null, signal: "SIGTERM" })));
        yield* Effect.addFinalizer(() => stop);
        return { events: Stream.fromQueue(queue) as Stream.Stream<string>, stop, exit: Deferred.await(exited), stderrTail: Effect.succeed([]), send: () => Effect.void };
      }),
    }));
    const sessionsDir = join(dir, "sessions");
    const server = yield* startedServer({ port: 0, sessionsDir }, { ...serverLayers(), helpers }).pipe(
      Effect.provide(ConfigProvider.layer(ConfigProvider.fromEnvRecord({ HOME: join(dir, "home"), LIVE_MINDMAP_CONFIG: configPath }))),
    );
    const url = `http://127.0.0.1:${server.port}/session/start-configured`;
    const token = yield* Effect.tryPromise(() => readFile(modelTransferTokenPath(sessionsDir, server.port), "utf8"));

    const badCombination = yield* Effect.tryPromise(() => fetch(url, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ app: "us.zoom.xos", model: "apple", judge: "clef" }),
    }));
    expect(badCombination.status).toBe(400);
    expect((yield* Effect.tryPromise(() => badCombination.json())).error).toContain("ローカルモードでは判定のモデル clef を選べません");
    expect(launches).toEqual([]);

    const badCheck = yield* Effect.tryPromise(() => fetch(`${url}/check`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ app: "us.zoom.xos", model: "apple", judge: "clef" }),
    }));
    expect(badCheck.status).toBe(400);
    expect((yield* Effect.tryPromise(() => badCheck.json())).error).toContain("ローカルモードでは判定のモデル clef を選べません");

    yield* Effect.tryPromise(() => writeFile(configPath, JSON.stringify({ default: "apple", start: { app: "us.zoom.xos" } })));
    const appleDefaultCheck = yield* Effect.tryPromise(() => fetch(`${url}/check`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({}),
    }));
    expect(appleDefaultCheck.status).toBe(200);
    yield* Effect.tryPromise(() => writeFile(configPath, JSON.stringify({
      default: "remote",
      models: { remote: { route: "openai-compatible", model: "synthetic", url: "http://127.0.0.1:1/v1" } },
      judge: "off",
      start: { app: "us.zoom.xos", vocab: "港南店\nZendesk", criteria: "運用負荷\n品質", audio: false, screen: false },
    })));

    const validCheck = yield* Effect.tryPromise(() => fetch(`${url}/check`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({}),
    }));
    expect(validCheck.status).toBe(200);
    expect(yield* Effect.tryPromise(() => validCheck.json())).toEqual({ valid: true });
    expect(launches).toEqual([]);

    const badEffort = yield* Effect.tryPromise(() => fetch(`${url}/check`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ effort: "low" }),
    }));
    expect(badEffort.status).toBe(400);
    expect((yield* Effect.tryPromise(() => badEffort.json())).error).toContain("effort は Antigravity");

    yield* Effect.tryPromise(() => writeFile(configPath, JSON.stringify({
      default: "remote",
      models: {
        remote: { route: "openai-compatible", model: "synthetic", url: "http://127.0.0.1:1/v1" },
        agy: { route: "antigravity", model: "gemini-4-neon-medium", effort: "max" },
      },
      judge: "off",
      start: { app: "us.zoom.xos" },
    })));
    const invalidSavedEffort = yield* Effect.tryPromise(() => fetch(`${url}/check`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: "agy" }),
    }));
    expect(invalidSavedEffort.status).toBe(400);
    expect((yield* Effect.tryPromise(() => invalidSavedEffort.json())).error).toContain("gemini-4-neon-medium の effort");
    const effortCheck = yield* Effect.tryPromise(() => fetch(`${url}/check`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: "agy", effort: "high" }),
    }));
    expect(effortCheck.status).toBe(200);
    yield* Effect.tryPromise(() => writeFile(configPath, JSON.stringify({
      default: "remote",
      models: { remote: { route: "openai-compatible", model: "synthetic", url: "http://127.0.0.1:1/v1" } },
      judge: "off",
      start: { app: "us.zoom.xos", vocab: "港南店\nZendesk", criteria: "運用負荷\n品質", audio: false, screen: false },
    })));

    const badAgenda = yield* Effect.tryPromise(() => fetch(url, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ agenda: "議題だけ" }),
    }));
    expect(badAgenda.status).toBe(400);
    expect((yield* Effect.tryPromise(() => badAgenda.json())).error).toContain("1 行目は `目的:");
    expect(launches).toEqual([]);

    const unauthenticated = yield* Effect.tryPromise(() => fetch(url, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ title: "週次" }),
    }));
    expect(unauthenticated.status).toBe(403);
    expect(launches).toEqual([]);

    const started = yield* Effect.tryPromise(() => fetch(url, {
      method: "POST", headers: { "content-type": "application/json", [MODEL_TRANSFER_HEADER]: token },
      body: JSON.stringify({ title: "週次", agenda: "目的: 進行を決める\n1. 現状 (5分)\n  論点: 何が遅れているか", screen: true, screenPicker: true }),
    }));
    expect(started.status).toBe(200);
    const body = yield* Effect.tryPromise(() => started.json());
    expect(body.dir).toContain(join(dir, "sessions"));
    expect(launches).toHaveLength(1);
    expect(launches[0]).toMatchObject({ kind: "run", app: "us.zoom.xos", screen: true, screenPicker: true });
    const rows = (yield* Effect.tryPromise(() => readFile(join(body.dir, "log.jsonl"), "utf8"))).split("\n").filter(Boolean).map((line) => JSON.parse(line));
    expect(rows.find((row) => row.type === "start")).toMatchObject({
      criteria: ["運用負荷", "品質"],
      agenda: { purpose: "進行を決める", items: [{ text: "現状", plannedMinutes: 5, points: ["何が遅れているか"] }] },
    });

    const stopped = yield* Effect.tryPromise(() => fetch(`http://127.0.0.1:${server.port}/session/stop`, { method: "POST" }));
    expect(stopped.status).toBe(200);
    yield* server.close;
  })));
});
