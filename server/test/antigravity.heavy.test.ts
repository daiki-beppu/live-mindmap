import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NodeChildProcessSpawner, NodeFileSystem, NodeHttpClient, NodePath } from "@effect/platform-node";
import { describe, expect, it } from "@effect/vitest";
import { Effect, Exit, Layer, Scope } from "effect";
import { AntigravityBinary } from "../src/antigravity.ts";
import { prepareUpdaterLayer } from "../src/diffUpdater.ts";
import { EXPORT_FILE, LOG_FILE, openLoggedSession } from "../src/sessionFiles.ts";
import { unusedApple } from "./fixtures/appleIntelligence.ts";
import { forbiddenManagedDeps } from "./fixtures/forbiddenManagedDeps.ts";

const fakeAgyScript = (markerFile: string) => `#!/usr/bin/env node
import { appendFileSync } from "node:fs";
import { createInterface } from "node:readline";

const args = process.argv.slice(2);
const modelIndex = args.indexOf("--model");
const model = modelIndex >= 0 ? args[modelIndex + 1] : "unknown";
const effortIndex = args.indexOf("--effort");
const effort = effortIndex >= 0 ? args[effortIndex + 1] : undefined;
const resolvedModel = effort === undefined ? model : model.replace(/-(?:low|medium|high|xhigh|max)$/, "") + "-" + effort;

process.stdout.write(JSON.stringify({ event: "init", conversation_id: "real-pipe-1", init: { model: resolvedModel } }) + "\\n");

let turn = 0;
const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on("line", (line) => {
  if (!line.trim()) return;
  turn++;
  const payload = turn === 1
    ? {
        ops: [{ op: "add", ref: "a1", parent: "root", kind: "議題", text: "パイプ経由の議題", evidence: ["r1"] }],
      }
    : {
        ops: [{ op: "noop", reason: "相づち" }],
      };
  const usage = turn === 1
    ? { input_tokens: 1000, cache_read_tokens: 200, output_tokens: 150, thinking_tokens: 40, total_tokens: 1150 }
    : { input_tokens: 1400, cache_read_tokens: 300, output_tokens: 200, thinking_tokens: 60, total_tokens: 1600 };
  process.stdout.write(JSON.stringify({
    event: "result",
    result: { status: "SUCCESS", response: JSON.stringify(payload), usage },
  }) + "\\n");
});
let recorded = false;
const finish = (reason) => {
  if (recorded) return;
  recorded = true;
  appendFileSync(${JSON.stringify(markerFile)}, reason + "\\n");
  process.exit(0);
};
rl.on("close", () => finish("stopped"));
process.on("SIGTERM", () => finish("stopped"));
`;

const waitForFile = Effect.fnUntraced(function* (path: string, expected: string, timeoutMs = 5_000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const content = yield* Effect.tryPromise(() => readFile(path, "utf8")).pipe(Effect.orElseSucceed(() => ""));
    if (content.includes(expected)) return;
    if (Date.now() >= deadline) throw new Error(`待機がタイムアウトしました: ${path} に ${expected} が書かれない`);
    yield* Effect.sleep(25);
  }
});

describe("Antigravity CLI 実プロセス境界（heavy IT）", () => {
  it.live("実パイプで stream-json を往復し、ログ・画像スキップ・usage 差分・Scope 終了時の stdin 閉じを確認する", () => Effect.gen(function* () {
    const root = yield* Effect.acquireRelease(
      Effect.tryPromise(() => mkdtemp(join(tmpdir(), "live-mindmap-antigravity-heavy-"))),
      (dir) => Effect.promise(() => rm(dir, { recursive: true, force: true })),
    );
    const scriptPath = join(root, "fake-agy.mjs");
    const markerPath = join(root, "eof.log");
    const sessionDir = join(root, "session");
    yield* Effect.tryPromise(() => mkdir(sessionDir, { recursive: true }));
    yield* Effect.tryPromise(() => writeFile(scriptPath, fakeAgyScript(markerPath), "utf8"));
    yield* Effect.tryPromise(() => chmod(scriptPath, 0o755));

    const model = {
      name: "agy-neon",
      route: "antigravity" as const,
      model: "gemini-4-neon-medium",
      effort: "low" as const,
      local: false as const,
    };

    const spawnerLayer = NodeChildProcessSpawner.layer.pipe(
      Layer.provide(Layer.mergeAll(NodeFileSystem.layer, NodePath.layer)),
    );
    const deps = Layer.mergeAll(
      NodeFileSystem.layer,
      NodeHttpClient.layerUndici,
      spawnerLayer,
      unusedApple,
      forbiddenManagedDeps,
    );

    const sessionScope = yield* Scope.make();
    const updaterLayer = yield* prepareUpdaterLayer(model).pipe(
      Effect.provide(deps),
      Effect.provideService(AntigravityBinary, scriptPath),
      Scope.provide(sessionScope),
    );

    const updaterContext = yield* Layer.build(updaterLayer).pipe(Scope.provide(sessionScope));
    const { session } = yield* openLoggedSession({
      dir: sessionDir,
      model,
      title: "Antigravity 実パイプ確認",
    }).pipe(
      Effect.provide(NodeFileSystem.layer),
      Effect.provide(updaterContext),
      Scope.provide(sessionScope),
    );

    yield* session.pushScreen({ start: 0, image: { id: "s1.jpg", bytes: new Uint8Array([0xff, 0xd8, 0xff]) } }, ["共有画面テキスト"]);
    yield* session.push({ id: "r1", track: "相手", start: 1, end: 5, text: "パイプ経由の議題を話します。" });
    yield* session.idle;
    yield* session.push({ id: "r2", track: "自分", start: 6, end: 8, text: "次の確認へ進めます。" });
    yield* session.flush;

    yield* Scope.close(sessionScope, Exit.void);
    yield* waitForFile(markerPath, "stopped");

    const lines = (yield* Effect.tryPromise(() => readFile(join(sessionDir, LOG_FILE), "utf8")))
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as Record<string, unknown>);

    expect(lines[0]).toMatchObject({
      type: "start",
      model: { name: "agy-neon", route: "antigravity", local: false },
    });
    expect(lines.some((line) => line.type === "screen-input-skipped")).toBe(true);

    const diffs = lines.filter((line) => line.type === "diff");
    expect(diffs).toHaveLength(2);
    expect(diffs[0]!.usage).toEqual({
      input: 1000,
      cacheWrite: 0,
      cacheRead: 200,
      output: 150,
      model: "gemini-4-neon-low",
    });
    expect(diffs[1]!.usage).toEqual({
      input: 400,
      cacheWrite: 0,
      cacheRead: 100,
      output: 50,
      model: "gemini-4-neon-low",
    });

    const exported = JSON.parse(yield* Effect.tryPromise(() => readFile(join(sessionDir, EXPORT_FILE), "utf8"))) as {
      root: { children: Array<{ text: string }> };
    };
    expect(exported.root.children.map((c) => c.text)).toContain("パイプ経由の議題");
  }));
});
