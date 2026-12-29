import { chmod, mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { NodeChildProcessSpawner, NodeFileSystem, NodeHttpClient, NodePath } from "@effect/platform-node";
import { describe, expect, it } from "@effect/vitest";
import { Effect, Exit, Layer, Scope } from "effect";
import { DevinBinary } from "../src/devin.ts";
import { prepareUpdaterLayer } from "../src/diffUpdater.ts";
import { EXPORT_FILE, LOG_FILE, openLoggedSession } from "../src/sessionFiles.ts";
import { unusedApple } from "./fixtures/appleIntelligence.ts";
import { forbiddenManagedDeps } from "./fixtures/forbiddenManagedDeps.ts";

const fakeDevinScript = (markerFile: string) => `#!/usr/bin/env node
import { appendFileSync, readFileSync } from "node:fs";
import { createInterface } from "node:readline";

const args = process.argv.slice(2);
if (args.includes("models")) {
  process.stdout.write(JSON.stringify({ models: [] }) + "\\n");
  process.exit(0);
}

const write = (message) => process.stdout.write(JSON.stringify(message) + "\\n");
const respond = (id, result) => write({ jsonrpc: "2.0", id, result });
const chunk = (sessionId, text) => write({
  jsonrpc: "2.0",
  method: "session/update",
  params: { sessionId, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text } } },
});
const record = (line) => appendFileSync(${JSON.stringify(markerFile)}, line + "\\n");

let turn = 0;
let closed = false;
const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on("line", (line) => {
  if (!line.trim()) return;
  const message = JSON.parse(line);
  if (message.method === "initialize") {
    respond(message.id, { protocolVersion: 1, agentInfo: { name: "devin", version: "fake" } });
    return;
  }
  if (message.method === "session/new") {
    respond(message.id, { sessionId: "devin-heavy-session" });
    return;
  }
  if (message.method === "session/set_mode") {
    record("mode:" + message.params.modeId);
    respond(message.id, {});
    return;
  }
  if (message.method === "session/delete") {
    record("deleted:" + message.params.sessionId);
    respond(message.id, {});
    return;
  }
  if (message.method !== "session/prompt") return;
  turn++;
  const text = message.params.prompt[0].text;
  if (text.includes("data:image")) record("image-in-prompt");
  if (turn === 1) {
    const configPath = args[args.indexOf("--config") + 1];
    const config = JSON.parse(readFileSync(configPath, "utf8"));
    record("tools:" + config.disabled_tools.join(","));
    record("flags:" + JSON.stringify({ subagents: config.subagents_enabled, autoUpdate: config.auto_update, cloud: config.read_config_from.cloud }));
    record("deny:" + config.permissions.deny.join(","));
    record("home:" + process.env.HOME);
    record("data:" + process.env.XDG_DATA_HOME);
    record("env:" + JSON.stringify({
      acpBackend: process.env.ACP_BACKEND ?? "<unset>",
      devinDir: process.env.DEVIN_DIR ?? "<unset>",
      openaiApiBase: process.env.OPENAI_API_BASE ?? "<unset>",
      otelEndpoint: process.env.OTEL_EXPORTER_OTLP_ENDPOINT ?? "<unset>",
    }));
  }
  const payload = turn === 1
    ? { ops: [{ op: "add", ref: "a1", parent: "root", kind: "議題", text: "Devin パイプの議題", evidence: ["r1"] }] }
    : { ops: [{ op: "noop", reason: "相づち" }] };
  chunk(message.params.sessionId, JSON.stringify(payload));
  respond(message.id, { stopReason: "end_turn" });
});
const finish = (reason) => {
  if (closed) return;
  closed = true;
  record(reason);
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

describe("Devin CLI 実プロセス境界（heavy IT）", () => {
  it.live("実パイプで ACP を往復し、画像スキップ・Ask モード・session/delete・Scope 終了時の stdin 閉じを確認する", () => Effect.gen(function* () {
    const root = yield* Effect.acquireRelease(
      Effect.tryPromise(() => mkdtemp(join(tmpdir(), "live-mindmap-devin-heavy-"))),
      (dir) => Effect.promise(() => rm(dir, { recursive: true, force: true })),
    );
    const scriptPath = join(root, "fake-devin.mjs");
    const markerPath = join(root, "events.log");
    const sessionDir = join(root, "session");
    yield* Effect.tryPromise(() => mkdir(sessionDir, { recursive: true }));
    yield* Effect.tryPromise(() => writeFile(scriptPath, fakeDevinScript(markerPath), "utf8"));
    yield* Effect.tryPromise(() => chmod(scriptPath, 0o755));

    const model = {
      name: "devin-swe",
      route: "devin" as const,
      model: "swe",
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

    const previousEnv = {
      ACP_BACKEND: process.env.ACP_BACKEND,
      DEVIN_DIR: process.env.DEVIN_DIR,
      OPENAI_API_BASE: process.env.OPENAI_API_BASE,
      OTEL_EXPORTER_OTLP_ENDPOINT: process.env.OTEL_EXPORTER_OTLP_ENDPOINT,
    };
    process.env.ACP_BACKEND = "openai";
    process.env.DEVIN_DIR = "/unexpected-devin-dir";
    process.env.OPENAI_API_BASE = "https://unexpected.example.test/v1";
    process.env.OTEL_EXPORTER_OTLP_ENDPOINT = "https://unexpected-otel.example.test";
    const restoreEnv = Effect.sync(() => {
      for (const [key, value] of Object.entries(previousEnv)) {
        if (value === undefined) Reflect.deleteProperty(process.env, key);
        else process.env[key] = value;
      }
    });
    const sessionScope = yield* Scope.make();
    const updaterLayer = yield* prepareUpdaterLayer(model).pipe(
      Effect.provide(deps),
      Effect.provideService(DevinBinary, scriptPath),
      Scope.provide(sessionScope),
      Effect.ensuring(restoreEnv),
    );

    const updaterContext = yield* Layer.build(updaterLayer).pipe(Scope.provide(sessionScope));
    const { session } = yield* openLoggedSession({
      dir: sessionDir,
      model,
      title: "Devin 実パイプ確認",
    }).pipe(
      Effect.provide(NodeFileSystem.layer),
      Effect.provide(updaterContext),
      Scope.provide(sessionScope),
    );

    yield* session.pushScreen({ start: 0, image: { id: "s1.jpg", bytes: new Uint8Array([0xff, 0xd8, 0xff]) } }, ["共有画面テキスト"]);
    yield* session.push({ id: "r1", track: "相手", start: 1, end: 5, text: "Devin パイプの議題を話します。" });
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
      model: { name: "devin-swe", route: "devin", local: false },
    });
    expect(lines.some((line) => line.type === "screen-input-skipped")).toBe(true);
    expect(lines.filter((line) => line.type === "diff")).toHaveLength(2);

    const exported = JSON.parse(yield* Effect.tryPromise(() => readFile(join(sessionDir, EXPORT_FILE), "utf8"))) as {
      root: { children: Array<{ text: string }> };
    };
    expect(exported.root.children.map((c) => c.text)).toContain("Devin パイプの議題");

    const marker = yield* Effect.tryPromise(() => readFile(markerPath, "utf8"));
    expect(marker).toContain("mode:ask");
    expect(marker).toContain("tools:read,write,edit,apply_patch,notebook_read,notebook_edit,grep,glob,find_file_by_name,exec,get_output,write_to_process,kill_shell,webfetch,web_search,read_page_content,ask_user_question,todo_write,exit_plan_mode,skill,run_subagent,read_subagent,request_scope,mcp_list_servers,mcp_list_tools,mcp_call_tool,mcp_read_resource,scripted_tools");
    expect(marker).toContain("flags:{\"subagents\":false,\"autoUpdate\":false,\"cloud\":false}");
    expect(marker).toContain("Read(**)");
    expect(marker).toContain("Write(**)");
    expect(marker).toContain("Fetch(http://*)");
    expect(marker).toContain("Fetch(https://*)");
    expect(marker).toContain("deleted:devin-heavy-session");
    expect(marker).toMatch(/home:.*live-mindmap-devin-[^\/\\]*[\/\\]home/);
    expect(marker).toMatch(/data:.*live-mindmap-devin-[^\/\\]*[\/\\]data-home/);
    expect(marker).toContain('env:{"acpBackend":"<unset>","devinDir":"<unset>","openaiApiBase":"<unset>","otelEndpoint":"<unset>"}');
    const isolatedHome = /home:(.*)/.exec(marker)?.[1]?.trim();
    expect(isolatedHome).toBeDefined();
    const workspaceRemoved = yield* Effect.tryPromise(() => stat(dirname(isolatedHome!))).pipe(
      Effect.as(false),
      Effect.orElseSucceed(() => true),
    );
    expect(workspaceRemoved).toBe(true);
    expect(marker).not.toContain("image-in-prompt");
  }));
});
