import { StartupChecks } from "../src/startupChecks.ts";
import { createServer, type Server } from "node:http";
import { helperChecks } from "./fixtures/helperCheck.ts";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { NodeHttpClient, NodeServices } from "@effect/platform-node";
import { describe, expect, it } from "@effect/vitest";
import { ConfigProvider, Console, Deferred, Effect, Layer, Queue, Schema, Stream, type Cause } from "effect";
import { vi } from "vitest";
import { AppleIntelligence } from "../src/appleIntelligence.ts";
import { runCli } from "../src/cli.ts";
import { JsonExport } from "../src/core/index.ts";
import { planLayer } from "../src/updatePlan.ts";
import { UpdaterUnavailable } from "../src/updaterUnavailable.ts";
import { readyManagedDeps } from "./fixtures/readyManagedDeps.ts";
import { Helpers, type HelperLaunchOptions, type HelperExitInfo } from "../src/helpers.ts";
import { SessionSinks } from "../src/sessionSinks.ts";
import { EXPORT_FILE, LOG_FILE } from "../src/sessionFiles.ts";
import { fakeExportServices } from "./fixtures/exportServices.ts";
import { unusedSpawner } from "./fixtures/fakeSpawner.ts";
import { fakeScreenJpeg } from "./fixtures/screenJpeg.ts";
import { startedServer } from "./fixtures/startedServer.ts";
import { fakeListener } from "./fakeListener.ts";

const listener = fakeListener();

vi.mock("../src/http.ts", async (original) => {
  return { ...await original<typeof import("../src/http.ts")>(), openListener: (port: number) => listener.open(port) };
});

const temporaryDirectory = Effect.acquireRelease(
  Effect.tryPromise(() => mkdtemp(join(tmpdir(), "live-mindmap-apple-"))),
  (dir) => Effect.promise(() => rm(dir, { recursive: true, force: true })),
);
const environment = (root: string, port: number) => ConfigProvider.layer(ConfigProvider.fromEnvRecord({
  HOME: join(root, "home"), LIVE_MINDMAP_CONFIG: join(root, "config.json"), LIVE_MINDMAP_JUDGE: "off",
  LIVE_MINDMAP_SESSIONS: join(root, "sessions"), LIVE_MINDMAP_PORT: String(port),
}));
const appleProcess = Effect.fnUntraced(function* () {
  const state = { opened: 0, closed: 0, available: true };
  const requests: { url: string; alive: boolean }[] = [];
  const server: Server = createServer((req, res) => {
    let text = "";
    req.setEncoding("utf8");
    req.on("data", (chunk: string) => { text += chunk; });
    req.on("end", () => {
      requests.push({ url: req.url!, alive: state.opened > state.closed });
      const body = JSON.parse(text) as { response_format: { json_schema: { schema: { properties: { 文?: { maxItems: number }; 項目?: { maxItems: number }; headline?: unknown } } } } };
      const properties = body.response_format.json_schema.schema.properties;
      const content = properties.headline !== undefined
        ? { headline: null, topics: [], omitted: null }
        : properties.項目 !== undefined
          ? { 議題: { id: "新しい議題", 題: "採用" }, 済み: "なし", 項目: [{ 本文: "面接官は3人", 担当: "", 期限: "", 種類: "要点", 論点: "", 担当の話者: "" }] }
          : {
            議題: { id: "新しい議題", 題: "採用" },
            文: Array.from({ length: properties.文!.maxItems }, () => ({ 種類: "説明", text: "面接官は3人" })),
            済み: "なし", 名前: [],
          };
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ choices: [{ message: { role: "assistant", content: JSON.stringify(content) } }] }));
    });
  });
  yield* Effect.acquireRelease(
    Effect.tryPromise(() => new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", () => { server.off("error", reject); resolve(); });
    })),
    () => Effect.promise(() => new Promise<void>((resolve) => { server.close(() => resolve()); server.closeAllConnections(); })),
  );
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("ループバックのポートを取得できません");
  const url = `http://127.0.0.1:${address.port}/v1`;
  const layer = Layer.succeed(AppleIntelligence, AppleIntelligence.of({
    availability: Effect.sync(() => ({ osVersion: "27.0", availability: state.available
      ? { status: "available" as const }
      : { status: "unavailable" as const, reason: "modelNotReady" },
    })),
    launch: Effect.gen(function* () {
      if (!state.available) return yield* new UpdaterUnavailable({ message: "Apple Intelligence のモデルを準備中です\nしばらく待ってからやり直してください" });
      return yield* Effect.acquireRelease(
        Effect.sync(() => { state.opened++; return { url, pid: 4242, exited: Effect.never }; }),
        () => Effect.sync(() => { state.closed++; }),
      );
    }),
  }));
  return { state, requests, layer };
});
const audioHelper = () => {
  const launches: HelperLaunchOptions[] = [];
  const layer = Layer.succeed(Helpers, Helpers.of({ ...helperChecks(), apps: Effect.succeed([]), launch: (args) => Effect.gen(function* () {
    launches.push(args);
    const queue = yield* Queue.make<string, Cause.Done>();
    Queue.offerUnsafe(queue, JSON.stringify({ type: "speaker-off", start: 0, reason: "モデルなし" }));
    Queue.offerUnsafe(queue, JSON.stringify({ type: "remark", track: "相手", start: 0, end: 1, text: "面接官は3人です。" }));
    const ended = yield* Deferred.make<HelperExitInfo>();
    const stop = Effect.asVoid(Effect.andThen(Queue.end(queue), Deferred.succeed(ended, { code: null, signal: "SIGTERM" })));
    yield* Effect.addFinalizer(() => stop);
    return { events: Stream.fromQueue(queue) as Stream.Stream<string>, stop, exit: Deferred.await(ended), stderrTail: Effect.succeed([]), send: () => Effect.void };
  }) }));
  return { layer, launches };
};
const verifyMap = (dir: string) => {
  const events = readFileSync(join(dir, LOG_FILE), "utf8").trim().split("\n").map((line) => JSON.parse(line));
  expect(events[0]).toMatchObject({ type: "start", model: { name: "apple", route: "apple", local: true } });
  const map = Schema.decodeUnknownSync(JsonExport)(JSON.parse(readFileSync(join(dir, EXPORT_FILE), "utf8")));
  expect(map.root.children.length).toBeGreaterThan(0);
  expect(readFileSync(join(dir, "map.md"), "utf8")).toContain("面接官は3人");
};

describe("apple を使う開始・再生の配線", () => {
  it.live("play --model apple は内蔵の推論先で複数回更新し、Apple の開始ログとマップを書き出して子を閉じる", () => Effect.gen(function* () {
    const root = yield* temporaryDirectory;
    const stderr: string[] = [];
    const process = yield* appleProcess();
    const stdout: string[] = [];
    listener.modes.length = 0;
    const layer = Layer.mergeAll(readyManagedDeps, NodeServices.layer, NodeHttpClient.layerUndici, process.layer, fakeExportServices(), fakeScreenJpeg().layer,
      environment(root, 0), Layer.succeed(Console.Console, { ...console, log: (...args: unknown[]) => { stdout.push(args.map(String).join(" ")); }, error: (...args: unknown[]) => { stderr.push(args.map(String).join(" ") + "\n"); } }));
    yield* runCli(["play", join(import.meta.dirname, "fixtures/short.transcript.json"), "--model", "apple"]).pipe(Effect.provide(layer));
    expect(stderr.flatMap((line) => line.trimEnd().split("\n")).filter((line) => line.includes("補足"))).toEqual(["補足なしで始めます"]);
    verifyMap(dirname(stdout.join("\n").trim().split("\n")[0]!));
    expect(process.state).toMatchObject({ opened: 1, closed: 1 });
    expect(process.requests.length).toBeGreaterThan(1);
    expect(process.requests.every((request) => request.url === "/v1/chat/completions" && request.alive)).toBe(true);
    expect(listener.modes).toEqual([{ type: "session-mode", local: true, session: expect.any(String) }, { type: "session-mode", local: false, session: null }]);
  }));

  it.live("HTTP の Apple 開始は現在の利用可否を確かめ、拒否後の正常開始では終了の更新まで子を保つ", () => Effect.gen(function* () {
    const root = yield* temporaryDirectory;
    const process = yield* appleProcess();
    const helper = audioHelper();
    const startupChecks = StartupChecks.layer({ prepareUpdater: planLayer }).pipe(
      Layer.provide(Layer.mergeAll(readyManagedDeps, fakeExportServices(), NodeHttpClient.layerUndici, process.layer, unusedSpawner)),
    );
    const sinks = SessionSinks.layer.pipe(
      Layer.provide(Layer.mergeAll(readyManagedDeps, fakeExportServices(), NodeHttpClient.layerUndici, process.layer)),
    );
    const server = yield* startedServer({ port: 0, sessionsDir: join(root, "sessions") }, { helpers: helper.layer, startupChecks, sessionSinks: sinks, managedDeps: readyManagedDeps });
    const start = () => Effect.tryPromise(() => fetch(`http://127.0.0.1:${server.port}/session/start`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ app: "us.zoom.xos", audio: false, screen: false, model: { name: "apple", route: "apple", local: true } }),
    }));
    process.state.available = false;
    const denied = yield* start();
    expect(denied.status).toBe(503);
    const refusal = (yield* Effect.tryPromise(() => denied.json())) as { error: string };
    expect(refusal.error.split("\n")).toHaveLength(2);
    expect(refusal.error).toContain("準備中");
    expect(helper.launches).toEqual([]);
    expect(existsSync(join(root, "sessions"))).toBe(false);
    expect(process.requests).toEqual([]);
    process.state.available = true;
    const stdout: string[] = [];
    yield* runCli(["start", "--app", "us.zoom.xos", "--no-audio", "--model", "apple"]).pipe(Effect.provide(
      Layer.mergeAll(readyManagedDeps, NodeServices.layer, NodeHttpClient.layerUndici, process.layer, fakeExportServices(), fakeScreenJpeg().layer, environment(root, server.port),
        Layer.succeed(Console.Console, { ...console, log: (...args: unknown[]) => { stdout.push(args.map(String).join(" ")); } })),
    ));
    expect(helper.launches).toHaveLength(1);
    expect(process.state).toMatchObject({ opened: 1, closed: 0 });
    const stop = yield* Effect.tryPromise(() => fetch(`http://127.0.0.1:${server.port}/session/stop`, { method: "POST" }));
    expect(stop.status).toBe(200);
    const directories = readdirSync(join(root, "sessions"), { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name);
    expect(directories).toHaveLength(1);
    expect(stdout.join("\n").trim()).toBe(join(root, "sessions", directories[0]!));
    verifyMap(join(root, "sessions", directories[0]!));
    expect(process.requests.length).toBeGreaterThan(1);
    expect(process.requests.every((request) => request.alive)).toBe(true);
    expect(process.state).toMatchObject({ opened: 1, closed: 1 });
  }));

  it.live.each([
    ["play", ["play", join(import.meta.dirname, "fixtures/short.transcript.json")]],
    ["start", ["start", "--app", "us.zoom.xos", "--no-audio"]],
  ] as const)("Issue #983: %s --model apple で --judge jev を明示するとローカルモードの拒否になり、開始の副作用がない", ([, args]) => Effect.gen(function* () {
    const root = yield* temporaryDirectory;
    const process = yield* appleProcess();
    const helper = audioHelper();
    const stderr: string[] = [];
    const layer = Layer.mergeAll(readyManagedDeps, NodeServices.layer, NodeHttpClient.layerUndici, process.layer, helper.layer, fakeExportServices(), fakeScreenJpeg().layer,
      environment(root, 0), Layer.succeed(Console.Console, { ...console, error: (...a: unknown[]) => { stderr.push(a.map(String).join(" ")); } }));
    const result = yield* Effect.result(runCli([...args, "--model", "apple", "--judge", "jev"]).pipe(Effect.provide(layer)));
    expect(result._tag).toBe("Failure");
    expect(JSON.stringify(result)).toContain("ローカルモードでは判定のモデル jev を選べません");
    expect(helper.launches).toEqual([]);
    expect(process.state).toMatchObject({ opened: 0, closed: 0 });
    expect(existsSync(join(root, "sessions"))).toBe(false);
  }));

  it.live("eval --model apple は再生の Scope で子を所有し、最後の更新と書き出しの後に閉じる", () => Effect.gen(function* () {
    const root = yield* temporaryDirectory;
    const process = yield* appleProcess();
    const stdout: string[] = [];
    const layer = Layer.mergeAll(readyManagedDeps, NodeServices.layer, NodeHttpClient.layerUndici, process.layer, fakeExportServices(), fakeScreenJpeg().layer,
      environment(root, 0), Layer.succeed(Console.Console, { ...console, log: (...args: unknown[]) => { stdout.push(args.map(String).join(" ")); } }));
    yield* runCli(["play", join(import.meta.dirname, "fixtures/short.transcript.json"), "--model", "apple"]).pipe(Effect.provide(layer));
    const source = dirname(stdout.join("\n").trim().split("\n")[0]!);
    expect(process.state).toMatchObject({ opened: 1, closed: 1 });
    const previousRequests = process.requests.length;
    stdout.length = 0;
    yield* runCli(["eval", source, "--model", "apple"]).pipe(Effect.provide(layer));
    expect(stdout.join("\n")).toContain("| ラン | 会議 |");
    expect(process.state).toMatchObject({ opened: 2, closed: 2 });
    expect(process.requests.length).toBeGreaterThan(previousRequests);
    expect(process.requests.slice(previousRequests).every((request) => request.alive)).toBe(true);
    const replayed = readdirSync(join(root, "sessions")).map((dir) => join(root, "sessions", dir)).filter((dir) => dir !== source);
    expect(replayed).toHaveLength(1);
    verifyMap(replayed[0]!);
  }));
});
