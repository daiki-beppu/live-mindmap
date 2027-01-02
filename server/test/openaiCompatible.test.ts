import { unusedApple } from "./fixtures/appleIntelligence.ts";
import { unusedSpawner } from "./fixtures/fakeSpawner.ts";
import { forbiddenManagedDeps } from "./fixtures/forbiddenManagedDeps.ts";
import type { Scope } from "effect";
import { describe, expect, it } from "@effect/vitest";
import { assertStrictJsonSchema } from "./fixtures/strictJsonSchema.ts";
import { ConfigProvider, Context, Effect, FileSystem, Layer, Result } from "effect";
import { HttpClient, HttpClientError, HttpClientResponse, type HttpClientRequest } from "effect/http";
import { applyOps, DiffUpdater, emptyMap, type DiffInput, type Op, type Remark, type Snapshot } from "../src/core/index.ts";
import { prepareUpdaterLayer as prepare } from "../src/diffUpdater.ts";
import type { UpdaterUnavailable } from "../src/updaterUnavailable.ts";

const model = { name: "compatible", route: "openai-compatible" as const, model: "synthetic-model", url: "http://test.invalid/v1", local: false as const };
type CompatibleModel = typeof model & { apiKeyEnv?: string; maxTokens?: number; extraBody?: Record<string, unknown> };
const prepareUpdaterLayer: (selected: CompatibleModel) => Effect.Effect<Layer.Layer<DiffUpdater, UpdaterUnavailable>, UpdaterUnavailable, HttpClient.HttpClient | Scope.Scope> =
  (selected) => prepare(selected).pipe(Effect.provide(forbiddenManagedDeps), Effect.provide(unusedApple), Effect.provide(unusedSpawner), Effect.provideService(FileSystem.FileSystem, FileSystem.makeNoop({})));
const remark = (text: string, id = "r1"): Remark => ({ id, track: "相手", start: 0, end: 10, text });
const input = (text: string): DiffInput => ({ map: emptyMap("定例"), recent: [], fresh: [remark(text)] });
type Classification = { 議題: { id: string; 題: string }; 文: readonly object[]; 済み: string; 名前: readonly object[] };
const classified = (sentences: readonly object[]): Classification => ({ 議題: { id: "新しい議題", 題: "採用" }, 文: sentences, 済み: "なし", 名前: [] });
const none = classified([{ 種類: "なし" }]);
type ExtractItem = { 本文: string; 担当: string; 期限: string; 種類: string; 論点: string; 担当の話者: string; 親?: string };
const item = (overrides: Partial<ExtractItem> & Pick<ExtractItem, "本文" | "種類">): ExtractItem => ({
  担当: "", 期限: "", 論点: "", 担当の話者: "", ...overrides,
});
const extracted = (items: readonly ExtractItem[], extra: Record<string, unknown> = {}) => ({
  議題: { id: "新しい議題", 題: "採用" }, 済み: "なし", 項目: items, ...extra,
});
const verifyOk = (body: Body) => body.response_format.json_schema.schema.properties?.会議で合意済みか !== undefined
  ? { 根拠: "発言で合意している", 会議で合意済みか: true, 種類: "決定" }
  : { 根拠: "会議後の作業を引き受けた", 会議後の宿題か: true, 種類: "TODO" };
const isVerify = (body: Body) => body.response_format.json_schema.schema.properties?.根拠 !== undefined;
type SchemaNode = { enum?: string[]; properties?: Record<string, SchemaNode>; items?: SchemaNode; anyOf?: SchemaNode[]; minItems?: number; maxItems?: number; required?: string[] };
type Body = {
  model: string; max_tokens: number; temperature?: number; chat_template_kwargs?: object;
  messages: { role: string; content: string }[];
  response_format: { type: string; json_schema: { strict: boolean; schema: SchemaNode } };
};
const requestBody = (request: HttpClientRequest.HttpClientRequest): Body => {
  if (request.body._tag === "Uint8Array") return JSON.parse(new TextDecoder().decode(request.body.body));
  if (request.body._tag === "Raw" && typeof request.body.body === "string") return JSON.parse(request.body.body);
  throw new Error("偽HttpClientがJSON bodyを読み取れません");
};

const fakeClient = (answer: (body: Body, call: number) => unknown, status: number | ((call: number) => number) = 200, usage?: unknown) => {
  const requests: { request: HttpClientRequest.HttpClientRequest; body: Body }[] = [];
  const client = HttpClient.make((request) => Effect.sync(() => {
    const body = requestBody(request);
    requests.push({ request, body });
    const response = answer(body, requests.length);
    const code = typeof status === "number" ? status : status(requests.length);
    return HttpClientResponse.fromWeb(request, new Response(JSON.stringify(code >= 400 ? response : {
      choices: [{ message: { role: "assistant", content: JSON.stringify(response) } }],
      ...(usage === undefined ? {} : { usage }),
    }), { status: code, headers: { "content-type": "application/json" } }));
  }));
  return { client, requests };
};
const open = Effect.fnUntraced(function* (selected: CompatibleModel) {
  const layer = yield* prepareUpdaterLayer(selected);
  const context = yield* Effect.provide(Effect.context<DiffUpdater>(), layer);
  return Context.get(context, DiffUpdater);
});

describe("OpenAI互換の要求とv5変換（C02・C03）", () => {
  it.effect.each([false, true])("判断軸の有無=%sでも補足をモデルへ提示し、削除結果を受け取る", (withCriteria) => Effect.gen(function* () {
    const map = applyOps(emptyMap("運用"), [{ op: "add", ref: "t", parent: "root", kind: "議題", text: "SLA", evidence: ["r1"] }], new Set(["r1"]), { round: 1, at: 1 }, new Map()).map;
    map.nodes.n2 = { id: "n2", parent: "n1", kind: "補足", text: "サービス水準の合意", evidence: ["r1"], origin: "会議の外" };
    map.order.push("n2");
    map.nextId = 3;
    const fake = fakeClient((_body, call) => call === 1 ? none : withCriteria
      ? { ops: [{ op: "delete", node: "n2" }], names: null }
      : extracted([], { 議題: { id: "n1", 題: "" }, 補足の削除: ["n2"] }));
    const updater = yield* open(model).pipe(Effect.provideService(HttpClient.HttpClient, fake.client));
    const result = yield* updater.update({ ...input("その説明は違う意味です。"), map, ...(withCriteria ? { criteria: ["運用負荷"] } : {}) });
    expect(result.ops).toEqual([{ op: "delete", node: "n2" }]);
    const body = fake.requests[1]!.body;
    expect(body.messages.find((m) => m.role === "user")!.content).toContain("サービス水準の合意");
    expect(body.messages.find((m) => m.role === "system")!.content).toMatch(/会議[^\n]*誤り[^\n]*だけ/);
  }));

  it.effect("判断軸なしでは発言単位の抽出に合わせて1件、判断軸ありでは複数件を許可する", () => Effect.gen(function* () {
    const updater = yield* open(model).pipe(Effect.provideService(HttpClient.HttpClient, fakeClient(() => none).client));
    expect(typeof updater.freshLimit).toBe("function");
    if (typeof updater.freshLimit === "function") {
      expect(updater.freshLimit(undefined)).toBe(1);
      expect(updater.freshLimit(["運用負荷"])).toBeUndefined();
    }
  }));

  it.effect("入出力が欠けた usage は実測ゼロとして扱わない", () => Effect.gen(function* () {
    const fake = fakeClient((_body, call) => call === 1 ? none : { ops: [], names: null }, 200, { prompt_tokens: 0 });
    const updater = yield* open(model).pipe(Effect.provideService(HttpClient.HttpClient, fake.client));
    const result = yield* updater.update({ ...input("面接官は3人です。"), criteria: ["運用負荷"] });
    expect(result.usage).toBeUndefined();
  }));

  it.effect("completion の usage を uncached input と cacheRead に分けて返す", () => Effect.gen(function* () {
    const usage = { prompt_tokens: 100, completion_tokens: 20, prompt_tokens_details: { cached_tokens: 40 } };
    const fake = fakeClient((_body, call) => call === 1 ? none : { ops: [], names: null }, 200, usage);
    const updater = yield* open(model).pipe(Effect.provideService(HttpClient.HttpClient, fake.client));

    const result = yield* updater.update({ ...input("面接官は3人です。"), criteria: ["運用負荷"] });

    expect(result.usage).toEqual({ input: 60, cacheWrite: 0, cacheRead: 40, output: 20, model: "synthetic-model" });
  }));

  it.effect("判断軸なしでは抽出と検証の usage を合算して返す", () => Effect.gen(function* () {
    const usage = { prompt_tokens: 100, completion_tokens: 20, prompt_tokens_details: { cached_tokens: 40 } };
    const fake = fakeClient((body, call) => call === 1 ? none : isVerify(body) ? verifyOk(body) : extracted([
      item({ 種類: "TODO", 本文: "求人票を直す" }),
    ]), 200, usage);
    const updater = yield* open(model).pipe(Effect.provideService(HttpClient.HttpClient, fake.client));

    const result = yield* updater.update(input("求人票を直します。"));

    expect(fake.requests).toHaveLength(3);
    expect(result.usage).toEqual({ input: 120, cacheWrite: 0, cacheRead: 80, output: 40, model: "synthetic-model" });
  }));

  it.effect("判断軸がある通常モードは追加・更新の差分操作を受け取り、後続入力にも軸を渡す", () => Effect.gen(function* () {
    const criteria = ["採用のしやすさ", "運用負荷"];
    const ops: Op[] = [{ op: "update", node: "n1", evidence: ["r1"], criteria: [criteria[1]!] }];
    const fake = fakeClient((body, call) => {
      if (call === 1) return none;
      assertStrictJsonSchema(body.response_format.json_schema.schema);
      return { ops: ops.map((op) => ({ text: null, planStatus: null, todoStatus: null, assignee: null, assigneeSpeaker: null, digression: null, positions: null, ...op })), names: null };
    });
    const updater = yield* open(model).pipe(Effect.provideService(HttpClient.HttpClient, fake.client));
    const request = { ...input("試験導入を検討します"), criteria };
    for (let i = 0; i < 2; i++) expect((yield* updater.update(request)).ops).toEqual(ops);
    for (const { body } of fake.requests.slice(1)) {
      const prompt = body.messages.find((m) => m.role === "user")!.content;
      expect(prompt.indexOf(criteria[0]!)).toBeGreaterThanOrEqual(0);
      expect(prompt.indexOf(criteria[1]!)).toBeGreaterThan(prompt.indexOf(criteria[0]!));
    }
  }));

  it.effect("設定URL・モデル・認証・出力上限・追加bodyを送り、1発言から複数項目を抽出して操作を生成する", () => Effect.gen(function* () {
    const fake = fakeClient((body, call) => call === 1 ? none : isVerify(body) ? verifyOk(body) : extracted([
      item({ 種類: "要点", 本文: "面接官は3人" }),
      item({ 種類: "TODO", 本文: "求人票を直す", 担当: "佐藤", 期限: "来週" }),
    ]));
    const updater = yield* open({ ...model, apiKeyEnv: "SYNTHETIC_MODEL_KEY", maxTokens: 777,
      extraBody: { temperature: 0.1, chat_template_kwargs: { enable_thinking: false }, model: "wrong", max_tokens: 1, messages: [], response_format: {} },
    }).pipe(Effect.provideService(HttpClient.HttpClient, fake.client), Effect.provide(ConfigProvider.layer(ConfigProvider.fromEnvRecord({ SYNTHETIC_MODEL_KEY: "synthetic-key" }))));
    const result = yield* updater.update(input("面接官は3人です。求人票を直します！"));
    expect(fake.requests).toHaveLength(3);
    const { request, body } = fake.requests[1]!;
    expect([request.method, request.url]).toEqual(["POST", "http://test.invalid/v1/chat/completions"]);
    expect(request.headers.authorization).toBe("Bearer synthetic-key");
    expect(body).toMatchObject({ model: "synthetic-model", max_tokens: 777, temperature: 0.1, chat_template_kwargs: { enable_thinking: false }, response_format: { type: "json_schema", json_schema: { strict: true } } });
    expect(body.messages.map((m) => m.role)).toEqual(["system", "user"]);
    expect(body.response_format.json_schema.schema.properties!.項目).toMatchObject({ maxItems: 3 });
    assertStrictJsonSchema(body.response_format.json_schema.schema);
    expect(body.response_format.json_schema.schema.properties!.項目!.items!.required).toEqual(expect.arrayContaining(["提案の条件", "提案の懸念"]));
    expect(result).toMatchObject({ processedRemarks: 1 });
    const applied = applyOps(emptyMap("定例"), result.ops, new Set(["r1"]), { round: 1, at: 10 }, new Map());
    expect(applied.dropped).toEqual([]);
    expect(Object.values(applied.map.nodes).filter((n) => n.kind !== "会議").map((n) => [n.kind, n.text, n.evidence])).toEqual([
      ["議題", "採用", ["r1"]], ["要点", "面接官は3人", ["r1"]], ["TODO", "求人票を直す", ["r1"]],
    ]);
    expect(Object.values(applied.map.nodes).find((n) => n.kind === "TODO")).toMatchObject({ assignee: "佐藤", due: "来週" });
  }));

  for (const kind of ["要点", "論点", "案", "課題"] as const) {
    it.effect(`${kind}を議題の下に置く`, () => Effect.gen(function* () {
      const fake = fakeClient((_body, call) => call === 1 ? none : extracted([item({ 種類: kind, 本文: "文の要約" })]));
      const updater = yield* open(model).pipe(Effect.provideService(HttpClient.HttpClient, fake.client));
      const result = yield* updater.update(input("分類する文です。"));
      const applied = applyOps(emptyMap("定例"), result.ops, new Set(["r1"]), { round: 1, at: 10 }, new Map());
      expect(applied.dropped).toEqual([]);
      const nodes = Object.values(applied.map.nodes);
      const topic = nodes.find((n) => n.kind === "議題")!;
      expect(nodes.find((n) => n.text === "文の要約")).toMatchObject({ kind, parent: topic.id, evidence: ["r1"] });
    }));
  }

  it.effect("決定は新しい論点の下に置き、空配列はノードを作らない", () => Effect.gen(function* () {
    const fake = fakeClient((body, call) => call === 1 ? none : isVerify(body) ? verifyOk(body) : extracted([
      item({ 種類: "決定", 論点: "面接は何回か", 本文: "2回にする" }),
    ]));
    const updater = yield* open(model).pipe(Effect.provideService(HttpClient.HttpClient, fake.client));
    const result = yield* updater.update(input("はい。2回にしましょう。"));
    const applied = applyOps(emptyMap("定例"), result.ops, new Set(["r1"]), { round: 1, at: 10 }, new Map());
    expect(applied.dropped).toEqual([]);
    const nodes = Object.values(applied.map.nodes);
    expect(nodes.filter((n) => n.kind !== "会議")).toHaveLength(3);
    expect(nodes.find((n) => n.kind === "決定")).toMatchObject({ parent: nodes.find((n) => n.kind === "論点")!.id, text: "2回にする", evidence: ["r1"] });
  }));

  it.effect("通常の抽出は話し中の議題と親候補を送り、脱線の再判断には済みの議題も送り、決定とcloseを変換する", () => Effect.gen(function* () {
    const map = applyOps(emptyMap("定例"), [
      { op: "add", ref: "a", parent: "root", kind: "議題", text: "進行中議題", evidence: ["old"] },
      { op: "add", ref: "b", parent: "a", kind: "論点", text: "進行中論点", evidence: ["old"] },
      { op: "add", ref: "c", parent: "a", kind: "要点", text: "進行中要点", evidence: ["old"] },
      { op: "add", ref: "d", parent: "root", kind: "議題", text: "終了議題", evidence: ["old"] },
      { op: "add", ref: "e", parent: "d", kind: "論点", text: "終了議題の論点", evidence: ["old"] },
      { op: "add", ref: "f", parent: "root", kind: "議題", text: "閉じる議題", evidence: ["old"] },
    ], new Set(["old"]), { round: 1, at: 1 }, new Map()).map;
    map.nodes.n4!.talkStatus = "済み";
    const fake = fakeClient((body, call) => call === 1 ? none : isVerify(body) ? verifyOk(body) : extracted(
      [item({ 種類: "決定", 論点: "n2", 親: "議題直下", 本文: "2回にする" })],
      { 議題: { id: "n1", 題: "" }, 済み: "n6", 脱線: [] },
    ));
    const updater = yield* open(model).pipe(Effect.provideService(HttpClient.HttpClient, fake.client));
    const result = yield* updater.update({ ...input("2回にしましょう。"), map });
    const body = fake.requests[1]!.body;
    const schema = body.response_format.json_schema.schema.properties!;
    expect(schema.議題!.properties!.id!.enum).toEqual(["n1", "n6", "新しい議題"]);
    expect(schema.済み!.enum).toEqual(["なし", "n1", "n2", "n6"]);
    expect(schema.項目!.items!.properties!.親!.enum).toEqual(["議題直下", "n2", "n3"]);
    const prompt = body.messages.find((m) => m.role === "user")!.content;
    expect(prompt).toContain("進行中議題");
    expect(prompt).toContain("進行中論点");
    expect(prompt).not.toContain("終了議題の論点");
    expect(prompt).toContain('"id":"n4","text":"終了議題"');
    expect(schema.脱線!.items!.properties!.id!.enum).toContain("n4");
    expect(result.ops).toEqual(expect.arrayContaining([
      expect.objectContaining({ op: "add", kind: "決定", parent: "n2", evidence: ["r1"] }), { op: "close", node: "n6" },
    ]));
  }));

  it.effect("同じupdaterを続けて使っても履歴messagesを継続しない", () => Effect.gen(function* () {
    const fake = fakeClient((_body, call) => call === 1 ? none : extracted([]));
    const updater = yield* open(model).pipe(Effect.provideService(HttpClient.HttpClient, fake.client));
    const first = yield* updater.update(input("前回だけの入力文。"));
    expect(first.ops).toEqual([]);
    yield* updater.update(input("今回だけの入力文。"));
    expect(fake.requests).toHaveLength(3);
    expect(fake.requests[1]!.body.max_tokens).toBe(600);
    expect(fake.requests[1]!.request.headers.authorization).toBeUndefined();
    expect(fake.requests[1]!.body.messages.map((m) => m.role)).toEqual(["system", "user"]);
    const latest = fake.requests[2]!.body.messages;
    expect(latest.map((m) => m.role)).toEqual(["system", "user"]);
    expect(latest[1]!.content).toContain("今回だけの入力文。");
    expect(latest[1]!.content).not.toContain("前回だけの入力文。");
  }));

  it.effect("複数発言が来ても先頭の1発言だけを抽出し、processedRemarks: 1 を返す", () => Effect.gen(function* () {
    const fake = fakeClient((_body, call) => call === 1 ? none : extracted([]));
    const updater = yield* open(model).pipe(Effect.provideService(HttpClient.HttpClient, fake.client));
    const result = yield* updater.update({ map: emptyMap("定例"), recent: [], fresh: [remark("第一発言。"), remark("第二発言。", "r2"), remark("第三発言。", "r3")] });
    expect(result).toMatchObject({ processedRemarks: 1 });
    expect(fake.requests).toHaveLength(2);
    const body = fake.requests[1]!.body;
    expect(body.messages[1]!.content).toContain("第一発言。");
    expect(body.messages[1]!.content).not.toContain("第二発言。");
  }));

  for (const [name, response] of [
    ["項目件数過剰", extracted([item({ 種類: "要点", 本文: "1" }), item({ 種類: "要点", 本文: "2" }), item({ 種類: "要点", 本文: "3" }), item({ 種類: "要点", 本文: "4" })])],
    ["未知の議題ID", extracted([item({ 種類: "要点", 本文: "要約" })], { 議題: { id: "unknown", 題: "" } })],
    ["未知の種類", extracted([item({ 種類: "自由操作", 本文: "要約" })])],
    ["46字の要約", extracted([item({ 種類: "要点", 本文: "あ".repeat(46) })])],
    ["空の本文", extracted([item({ 種類: "要点", 本文: "" })])],
    ["抽出の外形がnull", null],
  ] as const) {
    it.effect(`不正応答（${name}）は操作として返さず失敗する`, () => Effect.gen(function* () {
      const fake = fakeClient((_body, call) => call === 1 ? none : response);
      const updater = yield* open(model).pipe(Effect.provideService(HttpClient.HttpClient, fake.client));
      const result = yield* Effect.result(updater.update(input("分類する一文。")));
      expect(Result.isFailure(result)).toBe(true);
      expect(fake.requests).toHaveLength(2);
    }));
  }

  it.effect("45字の要約は反映できる", () => Effect.gen(function* () {
    const text = "あ".repeat(45);
    const fake = fakeClient((_body, call) => call === 1 ? none : extracted([item({ 種類: "要点", 本文: text })]));
    const updater = yield* open(model).pipe(Effect.provideService(HttpClient.HttpClient, fake.client));
    const result = yield* updater.update(input("分類する一文。"));
    expect(result.ops).toContainEqual(expect.objectContaining({ op: "add", kind: "要点", text }));
  }));

  it.effect("抽出要求が500で失敗したら操作を返さず再試行しない", () => Effect.gen(function* () {
    const fake = fakeClient((_body, call) => call === 2 ? { error: { message: "synthetic failure" } } : none, (call) => call === 2 ? 500 : 200);
    const updater = yield* open(model).pipe(Effect.provideService(HttpClient.HttpClient, fake.client));
    const result = yield* Effect.result(updater.update(input("第一文。第二文。")));
    expect(Result.isFailure(result)).toBe(true);
    expect(fake.requests).toHaveLength(2);
  }));
});

describe("分類・抽出の失敗の文言", () => {
  const rawClient = (bodyAt: (call: number) => unknown) => {
    let calls = 0;
    return HttpClient.make((request) => Effect.sync(() => HttpClientResponse.fromWeb(request, new Response(JSON.stringify(bodyAt(++calls)), {
      status: 200, headers: { "content-type": "application/json" },
    }))));
  };
  const completion = (content: unknown) => ({ choices: [{ message: { role: "assistant", content: JSON.stringify(content) } }] });
  const badShape = { choices: [] };
  const badClassification = completion(classified([]));

  it.effect("開始時: 外形が不正なら「応答が不正です」、分類の decode 失敗なら「文分類が不正です」", () => Effect.gen(function* () {
    const shape = yield* Effect.flip(prepareUpdaterLayer(model).pipe(Effect.provideService(HttpClient.HttpClient, rawClient(() => badShape))));
    expect(shape).toMatchObject({ message: "互換モデルの応答が不正です" });
    const decode = yield* Effect.flip(prepareUpdaterLayer(model).pipe(Effect.provideService(HttpClient.HttpClient, rawClient(() => badClassification))));
    expect(decode).toMatchObject({ message: "互換モデルの文分類が不正です" });
  }));

  it.effect("会議中: 外形が不正なら「応答が不正です」、抽出の decode 失敗なら「項目抽出が不正です」", () => Effect.gen(function* () {
    const probe = completion(none);
    const shapeUpdater = yield* open(model).pipe(Effect.provideService(HttpClient.HttpClient, rawClient((call) => call === 1 ? probe : badShape)));
    expect(yield* Effect.flip(shapeUpdater.update(input("分類する一文。")))).toMatchObject({ _tag: "CompatibleFailed", message: "互換モデルの応答が不正です" });
    const decodeUpdater = yield* open(model).pipe(Effect.provideService(HttpClient.HttpClient, rawClient((call) => call === 1 ? probe : badClassification)));
    expect(yield* Effect.flip(decodeUpdater.update(input("分類する一文。")))).toMatchObject({ _tag: "CompatibleFailed", message: "互換モデルの項目抽出が不正です" });
  }));
});

describe("OpenAI互換の観点まとめ直し", () => {
  const answer = { title: "派ごとの整理", lines: [{ indent: 0, text: "A 派" }, { indent: 1, text: "利点" }, { indent: 1, text: "欠点" }] };

  it.effect("観点とマップを strict json_schema の 1 回の要求で送り、既存の出力上限でアウトラインを返す", () => Effect.gen(function* () {
    const fake = fakeClient((body, call) => call === 1 ? none : body.response_format.json_schema.schema.properties?.lines !== undefined ? answer : extracted([]));
    const updater = yield* open(model).pipe(Effect.provideService(HttpClient.HttpClient, fake.client));
    const snapshot: Snapshot = {
      nodes: [
        { id: "root", parent: null, kind: "会議", text: "技術選定", evidence: [] },
        { id: "n1", parent: "root", kind: "議題", text: "フロントエンドの技術", evidence: [] },
      ],
      round: 1,
      changes: [],
      remarks: [],
    };

    expect(yield* updater.reframe!({ instruction: "派ごとに、利点と欠点を並べて", snapshot })).toEqual(answer);
    expect(fake.requests).toHaveLength(2);
    const probe = fake.requests[0]!.body;
    const { request, body } = fake.requests[1]!;
    expect([request.method, request.url]).toEqual(["POST", "http://test.invalid/v1/chat/completions"]);
    expect(body).toMatchObject({ model: "synthetic-model", max_tokens: 600, response_format: { type: "json_schema", json_schema: { strict: true } } });
    expect(body.messages.map((m) => m.role)).toEqual(["system", "user"]);
    expect(body.messages[0]!.content).not.toBe(probe.messages[0]!.content);
    expect(body.messages[0]!.content).toContain("元のマップを変更せず");
    expect(body.messages[1]!.content).toContain("派ごとに、利点と欠点を並べて");
    expect(body.messages[1]!.content).toContain("フロントエンドの技術");
    assertStrictJsonSchema(body.response_format.json_schema.schema);
    expect(body.response_format.json_schema.schema.properties!.lines).toBeDefined();
  }));

  it.effect("まとめ直しの decode に失敗したら失敗として返す", () => Effect.gen(function* () {
    const fake = fakeClient((_body, call) => call === 1 ? none : { title: "だけ" });
    const updater = yield* open(model).pipe(Effect.provideService(HttpClient.HttpClient, fake.client));
    const snapshot: Snapshot = { nodes: [{ id: "root", parent: null, kind: "会議", text: "定例", evidence: [] }], round: 1, changes: [], remarks: [] };
    expect(Result.isFailure(yield* Effect.result(updater.reframe!({ instruction: "派ごとに", snapshot })))).toBe(true);
  }));
});

describe("英字の語のカタカナの読み（Issue #642）", () => {
  const readingsAnswer = { readings: [{ word: "Notion", katakana: "ノーション" }, { word: "Figma", katakana: "フィグマ" }] };
  const answerBy = (body: Body, call: number) => (call === 1 ? none : body.response_format.json_schema.schema.properties?.readings !== undefined ? readingsAnswer : extracted([]));

  it.effect("語を 1 回の要求にまとめ、読みの system・schema で送り、語ごとのカタカナを返す。分類の要求とは別の system と schema", () => Effect.gen(function* () {
    const usage = { prompt_tokens: 100, completion_tokens: 20, prompt_tokens_details: { cached_tokens: 40 } };
    const fake = fakeClient(answerBy, 200, usage);
    const updater = yield* open(model).pipe(Effect.provideService(HttpClient.HttpClient, fake.client));
    const answer = yield* updater.katakana!(["Notion", "Figma"]);
    expect([...answer]).toEqual([{ surface: "Notion", katakana: "ノーション" }, { surface: "Figma", katakana: "フィグマ" }]);
    expect(answer.usage).toEqual({ input: 60, cacheWrite: 0, cacheRead: 40, output: 20, model: "synthetic-model" });
    expect(fake.requests).toHaveLength(2);
    const probe = fake.requests[0]!.body;
    const { request, body } = fake.requests[1]!;
    expect([request.method, request.url]).toEqual(["POST", "http://test.invalid/v1/chat/completions"]);
    expect(body).toMatchObject({ model: "synthetic-model", response_format: { type: "json_schema", json_schema: { strict: true } } });
    expect(body.messages.map((m) => m.role)).toEqual(["system", "user"]);
    expect(body.messages[0]!.content).not.toBe(probe.messages[0]!.content);
    expect(body.messages[1]!.content).toContain("Notion");
    expect(body.messages[1]!.content).toContain("Figma");
    expect(body.response_format.json_schema.schema.properties!.readings).toBeDefined();
  }));

  it.effect("読みの要求が失敗（500）したら失敗として返り、その後の update は履歴を引き継がず普通に動く", () => Effect.gen(function* () {
    const fake = fakeClient((_body, call) => call === 1 ? none : call === 2 ? { error: "boom" } : extracted([]), (call) => (call === 2 ? 500 : 200));
    const updater = yield* open(model).pipe(Effect.provideService(HttpClient.HttpClient, fake.client));
    const failure = yield* Effect.flip(updater.katakana!(["Notion"]));
    expect(failure.message).not.toBe("");
    const result = yield* updater.update(input("面接官は3人です。"));
    expect(result).toMatchObject({ processedRemarks: 1 });
    expect(fake.requests.at(-1)!.body.messages.map((m) => m.role)).toEqual(["system", "user"]);
  }));
});

describe("開始前の2行拒否（C06・C07・C08）", () => {
  it.effect("接続不能を理由と次の操作の2行で返す", () => Effect.gen(function* () {
    let attempts = 0;
    const client = HttpClient.make((request) => {
      attempts++;
      return Effect.fail(new HttpClientError.HttpClientError({ reason: new HttpClientError.TransportError({ request, cause: new Error("synthetic connection refused") }) }));
    });
    const failure = yield* Effect.flip(prepareUpdaterLayer(model).pipe(Effect.provideService(HttpClient.HttpClient, client)));
    const lines = failure.message.split("\n");
    expect(lines).toHaveLength(2);
    expect(lines[0]).toContain(model.name);
    expect(lines[0]).toContain(model.url);
    expect(lines[0]).toMatch(/つなが|接続/);
    expect(lines[1]!.trim()).not.toBe("");
    expect(attempts).toBe(1);
  }));

  it.effect("404のモデル不存在を接続不能と区別する", () => Effect.gen(function* () {
    const fake = fakeClient(() => ({ error: { message: "model not found", code: "model_not_found" } }), 404);
    const failure = yield* Effect.flip(prepareUpdaterLayer(model).pipe(Effect.provideService(HttpClient.HttpClient, fake.client)));
    const lines = failure.message.split("\n");
    expect(lines).toHaveLength(2);
    expect(lines[0]).toContain(model.model);
    expect(lines[0]).toMatch(/モデル.*(ありません|存在|見つか)/);
    expect(lines[1]!.trim()).not.toBe("");
    expect(fake.requests).toHaveLength(1);
  }));

  it.effect("500の失敗をモデル不存在に読み替えない", () => Effect.gen(function* () {
    const fake = fakeClient(() => ({ error: { message: "synthetic internal failure" } }), 500);
    const failure = yield* Effect.flip(prepareUpdaterLayer(model).pipe(Effect.provideService(HttpClient.HttpClient, fake.client)));
    expect(failure.message).not.toMatch(/モデル.*(ありません|存在しません|見つかりません)/);
    expect(fake.requests).toHaveLength(1);
  }));

  for (const env of [{}, { SYNTHETIC_MODEL_KEY: "" }]) {
    it.effect(`キー環境変数が${Object.keys(env).length ? "空文字" : "未設定"}なら通信前に拒否する`, () => Effect.gen(function* () {
      const fake = fakeClient(() => none);
      const failure = yield* Effect.flip(prepareUpdaterLayer({ ...model, apiKeyEnv: "SYNTHETIC_MODEL_KEY" }).pipe(
        Effect.provideService(HttpClient.HttpClient, fake.client), Effect.provide(ConfigProvider.layer(ConfigProvider.fromEnvRecord(env))),
      ));
      const lines = failure.message.split("\n");
      expect(lines).toHaveLength(2);
      expect(lines[0]).toContain("SYNTHETIC_MODEL_KEY");
      expect(lines[0]).toMatch(/API.*キー/);
      expect(lines[1]!.trim()).not.toBe("");
      expect(fake.requests).toEqual([]);
    }));
  }
});
