import { describe, expect, it } from "@effect/vitest";
import { resolve } from "node:path";
import { ConfigProvider, Effect, FileSystem, Layer } from "effect";
import { configuredModels, modelConfigLocation, resolveModelCandidate } from "../src/modelConfig.ts";
import { availableApple, unusedApple } from "./fixtures/appleIntelligence.ts";
import { fakeSpawner } from "./fixtures/fakeSpawner.ts";

describe("modelConfigLocation", () => {
  it.effect("相対の LIVE_MINDMAP_CONFIG は実行ディレクトリ基準の絶対パスへ解決する", () => Effect.gen(function* () {
    const location = yield* modelConfigLocation.pipe(
      Effect.provide(ConfigProvider.layer(ConfigProvider.fromEnvRecord({ HOME: "/synthetic", LIVE_MINDMAP_CONFIG: "relative-config.json" }))),
    );
    expect(location.configPath).toBe(resolve("relative-config.json"));
  }));
});

describe("check のモデル候補解決", () => {
  it.effect.each([
    { env: undefined, route: "apple" },
    { env: "remote", route: "claude" },
  ] as const)("環境モデル $env と設定 default から $route を選び、Apple を起動しない", ({ env, route }) => Effect.gen(function* () {
    const fs = FileSystem.makeNoop({ readFileString: () => Effect.succeed(JSON.stringify({ default: "apple", models: { remote: { route: "claude", model: "synthetic-model" } } })) });
    const selected = yield* resolveModelCandidate({}).pipe(
      Effect.provideService(FileSystem.FileSystem, fs),
      Effect.provide(Layer.mergeAll(unusedApple, ConfigProvider.layer(ConfigProvider.fromEnvRecord({ HOME: "/synthetic", ...(env === undefined ? {} : { LIVE_MINDMAP_MODEL: env }) })))),
    );
    expect(selected.route).toBe(route);
  }));

  it.effect("不明なモデルの候補解決は失敗する", () => Effect.gen(function* () {
    const result = yield* Effect.result(resolveModelCandidate({ model: "absent" }).pipe(
      Effect.provideService(FileSystem.FileSystem, FileSystem.makeNoop({ readFileString: () => Effect.succeed("{}") })),
      Effect.provide(ConfigProvider.layer(ConfigProvider.fromEnvRecord({ HOME: "/synthetic" }))),
    ));
    expect(result).toMatchObject({ _tag: "Failure", failure: { _tag: "ModelRefused" } });
  }));
});

describe("check のモデル候補解決と判定の設定", () => {
  it.effect("設定に judges・judge があっても check のモデル候補解決は断られない", () => Effect.gen(function* () {
    const fs = FileSystem.makeNoop({ readFileString: () => Effect.succeed(JSON.stringify({ judge: "off", judges: { x: { route: "system-one", apiKeyEnv: "X" } } })) });
    const selected = yield* resolveModelCandidate({}).pipe(
      Effect.provideService(FileSystem.FileSystem, fs),
      Effect.provide(Layer.mergeAll(unusedApple, ConfigProvider.layer(ConfigProvider.fromEnvRecord({ HOME: "/synthetic" })))),
    );
    expect(selected.route).toBe("claude");
  }));
});


describe("models の Devin 利用可否", () => {
  it.effect("Devin CLI が認証済みなら理由なし、未認証なら対処方法付きの理由を一覧へ出す", () => Effect.gen(function* () {
    const config = JSON.stringify({ models: { devin: { route: "devin", model: "swe" } } });
    const fs = FileSystem.makeNoop({ readFileString: () => Effect.succeed(config) });
    const env = ConfigProvider.layer(ConfigProvider.fromEnvRecord({ HOME: "/synthetic" }));

    const ready = fakeSpawner({ code: 0, stdout: "{\"models\":[]}" });
    const okEntries = yield* configuredModels().pipe(
      Effect.provideService(FileSystem.FileSystem, fs),
      Effect.provide(Layer.mergeAll(availableApple, ready.layer, env)),
    );
    expect(okEntries.find((model) => model.name === "devin")).toMatchObject({ route: "devin", reason: undefined });

    const unauthenticated = fakeSpawner({ code: 1, stderr: "Error: Not logged in. Run `devin auth login` to authenticate." });
    const ngEntries = yield* configuredModels().pipe(
      Effect.provideService(FileSystem.FileSystem, fs),
      Effect.provide(Layer.mergeAll(availableApple, unauthenticated.layer, env)),
    );
    expect(ngEntries.find((model) => model.name === "devin")?.reason).toContain("devin auth login");
  }));
});
