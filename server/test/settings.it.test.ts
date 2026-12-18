import { chmod, mkdtemp, readFile, readlink, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "@effect/vitest";
import { NodeFileSystem } from "@effect/platform-node";
import { ConfigProvider, Effect, FileSystem, Layer, Result, Stream } from "effect";
import { Helpers } from "../src/helpers.ts";
import { SessionSinks } from "../src/sessionSinks.ts";
import { readSettings, saveSettings } from "../src/settings.ts";
import { StartupChecks } from "../src/startupChecks.ts";
import { fakeExportServices } from "./fixtures/exportServices.ts";
import { readyManagedDeps } from "./fixtures/readyManagedDeps.ts";
import { updaterLayer } from "./fixtures/sessionLayers.ts";
import { startedServer } from "./fixtures/startedServer.ts";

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
    const server = yield* startedServer({ port: 0, sessionsDir: join(dir, "sessions") }, serverLayers()).pipe(
      Effect.provide(ConfigProvider.layer(ConfigProvider.fromEnvRecord({ HOME: join(dir, "home"), LIVE_MINDMAP_CONFIG: configPath }))),
    );
    const url = `http://127.0.0.1:${server.port}/settings/config`;

    const initial = yield* Effect.tryPromise(async () => {
      const response = await fetch(url);
      return { status: response.status, body: await response.json() };
    });
    expect(initial.status).toBe(200);
    expect(initial.body).toMatchObject({ path: configPath, exists: false, valid: true, default: "claude", judge: "jev" });

    const saved = yield* Effect.tryPromise(async () => {
      const response = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ default: "apple", judge: "off" }) });
      return { status: response.status, body: await response.json() };
    });
    expect(saved.status).toBe(200);
    expect(saved.body).toMatchObject({ exists: true, valid: true, default: "apple", judge: "off" });
    expect(JSON.parse(yield* Effect.tryPromise(() => readFile(configPath, "utf8")))).toEqual({ default: "apple", judge: "off" });

    const forbidden = yield* Effect.tryPromise(() => fetch(url, { headers: { origin: "https://evil.example" } }));
    expect(forbidden.status).toBe(403);
  })));
});
