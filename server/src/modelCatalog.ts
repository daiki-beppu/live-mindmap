import { NodeChildProcessSpawner, NodeFileSystem, NodeHttpClient, NodePath } from "@effect/platform-node";
import { Clock, Config, Context, Duration, Effect, Layer, Option, Ref, Result, Schema, Semaphore, Stream } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import { accessToken, ChatgptEndpoints } from "./chatgptAuth.ts";
import { authPath } from "./chatgptAuthStore.ts";
import { listDevinModelsJson } from "./devin.ts";
import { ManagedDeps } from "./managedDeps.ts";
import { antigravityBaseModel, type AntigravityEffortValue, type DynamicCatalogModel } from "./modelSelection.ts";

class ModelCatalogProbeFailed extends Schema.TaggedError<ModelCatalogProbeFailed>()("ModelCatalogProbeFailed", { message: Schema.String }) {}
const probeError = (error: unknown) => new ModelCatalogProbeFailed({ message: error instanceof Error ? error.message : String(error) });

const COMMAND_TIMEOUT = Duration.seconds(8);
const CACHE_TTL_MS = 5 * 60 * 1000;

const effortOrder: readonly AntigravityEffortValue[] = ["low", "medium", "high", "xhigh", "max"];
const effortSuffix = /-(low|medium|high|xhigh|max)$/i;

const slug = (text: string): string => text.toLowerCase().replaceAll(/[^a-z0-9]+/g, "-").replaceAll(/(?:^-|-$)/g, "") || "model";
const catalogName = (route: string, model: string): string => `${route}-${slug(model.replace(new RegExp(`^${route}-`, "i"), ""))}`;
const capWords = (text: string): string => text.split(/[-_\s]+/).filter((part) => part !== "").map((part) => part[0]!.toUpperCase() + part.slice(1)).join(" ");

const uniqueNames = (entries: readonly DynamicCatalogModel[]): DynamicCatalogModel[] => {
  const names = new Set<string>();
  const identities = new Set<string>();
  const out: DynamicCatalogModel[] = [];
  for (const entry of entries) {
    const identity = `${entry.route}\0${entry.model}`;
    if (names.has(entry.name) || identities.has(identity)) continue;
    names.add(entry.name);
    identities.add(identity);
    out.push(entry);
  }
  return out;
};

const commandStdout = Effect.fnUntraced(function* (binary: string, args: readonly string[]) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const run = Effect.scoped(Effect.gen(function* () {
    const handle = yield* spawner.spawn(ChildProcess.make(binary, args, {
      stdin: "ignore",
      forceKillAfter: 3_000,
    }));
    const readText = (stream: Stream.Stream<Uint8Array, unknown>) => Stream.mkString(Stream.decodeText(stream));
    const [stdout, , code] = yield* Effect.all([readText(handle.stdout), readText(handle.stderr), handle.exitCode], { concurrency: "unbounded" });
    return { stdout, code };
  }));
  const outcome = yield* run.pipe(Effect.timeoutOption(COMMAND_TIMEOUT), Effect.result);
  if (Result.isFailure(outcome) || Option.isNone(outcome.success)) return undefined;
  const { stdout, code } = outcome.success.value;
  return code === 0 ? stdout : undefined;
});

const fetchJson = Effect.fnUntraced(function* (url: string, headers: Record<string, string>) {
  const response = yield* Effect.tryPromise({
    try: () => fetch(url, {
      headers,
      signal: AbortSignal.timeout(Duration.toMillis(COMMAND_TIMEOUT)),
    }),
    catch: probeError,
  });
  if (!response.ok) return undefined;
  return yield* Effect.tryPromise({ try: () => response.json() as Promise<unknown>, catch: probeError });
});

const OpenAiModelList = Schema.Struct({
  data: Schema.Array(Schema.Struct({
    id: Schema.String,
    shutdown_date: Schema.optionalKey(Schema.NullOr(Schema.String)),
  })),
});

export const chatgptModelLabel = (id: string): string => {
  const match = /^gpt-(\d+(?:\.\d+)*)(?:-(.+))?$/i.exec(id);
  if (match === null) return id;
  const suffix = match[2] === undefined ? "" : ` ${capWords(match[2])}`;
  return `GPT-${match[1]}${suffix}`;
};

const chatgptModels = Effect.gen(function* () {
  const endpoints = yield* ChatgptEndpoints;
  const path = yield* authPath;
  const token = yield* accessToken(path);
  const json = yield* fetchJson(`${endpoints.resource}/models`, { authorization: `Bearer ${token}` });
  if (json === undefined) return [];
  const decoded = Schema.decodeUnknownResult(OpenAiModelList)(json);
  if (Result.isFailure(decoded)) return [];
  const ids = [...new Set(decoded.success.data
    .filter((model) => model.id.startsWith("gpt-") && (model.shutdown_date === null || model.shutdown_date === undefined))
    .map((model) => model.id))];
  return ids.map((id): DynamicCatalogModel => ({
    name: catalogName("chatgpt", id),
    route: "chatgpt",
    model: id,
    label: chatgptModelLabel(id),
    dynamic: true,
  }));
}).pipe(Effect.catchCause(() => Effect.succeed([] as DynamicCatalogModel[])));

const claudeModelLabel = (displayName: string, resolvedModel: string): string => {
  const clean = displayName.replace(/\s*\([^)]*\)\s*/g, " ").trim();
  const parts = resolvedModel.split("-");
  const version = parts.length >= 3 && /^\d+$/.test(parts[2]!) ? parts.slice(2).join(".") : undefined;
  const base = clean.toLowerCase().startsWith("claude") ? clean : `Claude ${clean}`;
  return version !== undefined && !base.includes(version) ? `${base} ${version}` : base;
};

const AnthropicModelList = Schema.Struct({
  data: Schema.Array(Schema.Struct({
    id: Schema.String,
    display_name: Schema.optionalKey(Schema.String),
  })),
});

const anthropicFallbackLabel = (id: string): string => {
  const parts = id.replace(/^claude-/i, "").split("-").filter((part) => part !== "");
  const versionAt = parts.findIndex((part) => /^\d+$/.test(part));
  if (versionAt < 0) return `Claude ${capWords(parts.join("-"))}`;
  const name = capWords(parts.slice(0, versionAt).join("-"));
  const version = parts.slice(versionAt).join(".");
  return `Claude ${name === "" ? "" : `${name} `}${version}`.trim();
};

export const parseAnthropicModels = (json: unknown): readonly DynamicCatalogModel[] => {
  const decoded = Schema.decodeUnknownResult(AnthropicModelList)(json);
  if (Result.isFailure(decoded)) return [];
  return decoded.success.data.map((model): DynamicCatalogModel => ({
    name: catalogName("claude", model.id),
    route: "claude",
    model: model.id,
    label: model.display_name ?? anthropicFallbackLabel(model.id),
    dynamic: true,
  }));
};

const anthropicApiModels = Effect.gen(function* () {
  const key = Option.getOrUndefined(yield* Config.option(Config.String("ANTHROPIC_API_KEY")));
  if (key === undefined || key.trim() === "") return [];
  const json = yield* fetchJson("https://api.anthropic.com/v1/models?limit=1000&lifecycle%5B%5D=active", { "x-api-key": key, "anthropic-version": "2023-06-01" });
  if (json === undefined) return [];
  return parseAnthropicModels(json);
}).pipe(Effect.catchCause(() => Effect.succeed([] as DynamicCatalogModel[])));

const claudeModels = Effect.gen(function* () {
  const sdk = yield* (yield* ManagedDeps).load("claude");
  let finishInput: () => void = () => {};
  const inputFinished = new Promise<void>((resolve) => { finishInput = resolve; });
  const query = yield* Effect.try({
    try: () => sdk.query({
      // 初期化情報だけを取り、入力は開いたままにしてモデル呼び出しを始めない。
      prompt: (async function* () { await inputFinished; })(),
      options: {
        tools: [], settingSources: [], persistSession: false, maxTurns: 1,
        mcpServers: {}, strictMcpConfig: true, plugins: [], skills: [], agents: {},
        env: { ...process.env, CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1" },
      },
    }),
    catch: probeError,
  });
  const models = yield* Effect.tryPromise({
    try: () => query.supportedModels(),
    catch: probeError,
  }).pipe(
    Effect.timeout(COMMAND_TIMEOUT),
    Effect.ensuring(Effect.sync(() => { finishInput(); query.close(); })),
  );
  const resolved = new Set<string>();
  const entries: DynamicCatalogModel[] = [];
  for (const model of models) {
    if (model.value === "default") continue;
    const executable = model.resolvedModel ?? model.value;
    if (resolved.has(executable)) continue;
    resolved.add(executable);
    entries.push({
      name: catalogName("claude", executable),
      route: "claude",
      model: executable,
      label: claudeModelLabel(model.displayName, executable),
      dynamic: true,
    });
  }
  return entries;
}).pipe(Effect.catchCause(() => Effect.succeed([] as DynamicCatalogModel[])));

const AgyModelsEnvelope = Schema.Struct({
  status: Schema.String,
  command: Schema.Struct({
    name: Schema.String,
    data: Schema.Struct({
      models: Schema.Array(Schema.Struct({
        id: Schema.String,
        label: Schema.optionalKey(Schema.String),
      })),
    }),
  }),
});

const antigravityLabel = (base: string, label: string | undefined): string => {
  const cleaned = (label ?? "").replace(/\s*[（(](?:low|medium|high|xhigh|max)(?:\s+effort)?[）)]\s*$/i, "").trim();
  if (cleaned !== "") return cleaned;
  return capWords(base);
};

export const parseAntigravityModels = (json: unknown): readonly DynamicCatalogModel[] => {
  const decoded = Schema.decodeUnknownResult(AgyModelsEnvelope)(json);
  if (Result.isFailure(decoded) || decoded.success.status !== "SUCCESS" || decoded.success.command.name !== "models") return [];
  const groups = new Map<string, { label?: string; efforts: Set<AntigravityEffortValue> }>();
  for (const row of decoded.success.command.data.models) {
    const match = effortSuffix.exec(row.id);
    const base = match === null ? row.id : antigravityBaseModel(row.id);
    const group = groups.get(base) ?? { efforts: new Set<AntigravityEffortValue>() };
    if (match !== null) group.efforts.add(match[1]!.toLowerCase() as AntigravityEffortValue);
    group.label ??= antigravityLabel(base, row.label);
    groups.set(base, group);
  }
  return [...groups.entries()].map(([base, group]): DynamicCatalogModel => {
    const efforts = effortOrder.filter((effort) => group.efforts.has(effort));
    const effort = efforts.includes("medium") ? "medium" : efforts.includes("high") ? "high" : efforts[0];
    return {
      name: catalogName("antigravity", base),
      route: "antigravity",
      model: base,
      ...(effort === undefined ? {} : { effort }),
      ...(efforts.length === 0 ? {} : { efforts }),
      label: group.label ?? capWords(base),
      dynamic: true,
    };
  });
};

const antigravityModels = Effect.gen(function* () {
  const stdout = yield* commandStdout("agy", ["--output-format", "json", "models"]);
  if (stdout === undefined) return [];
  const json = yield* Effect.try({
    try: () => JSON.parse(stdout) as unknown,
    catch: probeError,
  });
  return parseAntigravityModels(json);
}).pipe(Effect.catchCause(() => Effect.succeed([] as DynamicCatalogModel[])));

const DevinFamily = Schema.Struct({
  family_uid: Schema.optionalKey(Schema.String),
  family_label: Schema.optionalKey(Schema.String),
  label: Schema.optionalKey(Schema.String),
  name: Schema.optionalKey(Schema.String),
  aliases: Schema.optionalKey(Schema.Array(Schema.Unknown)),
});
const DevinFamilies = Schema.Struct({ families: Schema.Array(DevinFamily) });
const DevinModels = Schema.Struct({
  models: Schema.Array(Schema.Struct({
    model_uid: Schema.optionalKey(Schema.String),
    uid: Schema.optionalKey(Schema.String),
    id: Schema.optionalKey(Schema.String),
    model: Schema.optionalKey(Schema.String),
    label: Schema.optionalKey(Schema.String),
    name: Schema.optionalKey(Schema.String),
    display_name: Schema.optionalKey(Schema.String),
    allowed: Schema.optionalKey(Schema.Boolean),
  })),
});

const firstText = (...values: readonly (string | undefined)[]): string | undefined => values.find((value) => value !== undefined && value.trim() !== "");
const devinLabel = (label: string): string => /^devin(?:\s|$)/i.test(label) ? label : `Devin ${label}`;

export const parseDevinModels = (json: unknown): readonly DynamicCatalogModel[] => {
  const families = Schema.decodeUnknownResult(DevinFamilies)(json);
  if (Result.isSuccess(families) && families.success.families.length > 0) {
    return families.success.families.flatMap((family): DynamicCatalogModel[] => {
      const alias = family.aliases?.find((value): value is string => typeof value === "string" && value.trim() !== "");
      const id = firstText(family.family_uid, alias);
      if (id === undefined) return [];
      const label = firstText(family.family_label, family.label, family.name, id)!;
      return [{
        name: catalogName("devin", id),
        route: "devin",
        model: id,
        label: devinLabel(label),
        dynamic: true,
      }];
    });
  }
  const models = Schema.decodeUnknownResult(DevinModels)(json);
  if (Result.isFailure(models)) return [];
  return models.success.models.flatMap((model): DynamicCatalogModel[] => {
    if (model.allowed === false) return [];
    const id = firstText(model.model_uid, model.uid, model.id, model.model);
    if (id === undefined) return [];
    const label = firstText(model.label, model.name, model.display_name, id)!;
    return [{
      name: catalogName("devin", id),
      route: "devin",
      model: id,
      label: devinLabel(label),
      dynamic: true,
    }];
  });
};

const devinModels = Effect.gen(function* () {
  const result = yield* listDevinModelsJson();
  if (!result.ok) return [];
  const json = yield* Effect.try({
    try: () => JSON.parse(result.stdout) as unknown,
    catch: probeError,
  });
  return parseDevinModels(json);
}).pipe(Effect.catchCause(() => Effect.succeed([] as DynamicCatalogModel[])));

const probeWithinBudget = <E, R>(effect: Effect.Effect<readonly DynamicCatalogModel[], E, R>) => effect.pipe(
  Effect.timeoutOption(COMMAND_TIMEOUT),
  Effect.map(Option.getOrElse(() => [] as DynamicCatalogModel[])),
  Effect.catchCause(() => Effect.succeed([] as DynamicCatalogModel[])),
);

const fetchAll = Effect.gen(function* () {
  const [claude, anthropicApi, chatgpt, antigravity, devin] = yield* Effect.all([
    probeWithinBudget(claudeModels),
    probeWithinBudget(anthropicApiModels),
    probeWithinBudget(chatgptModels),
    probeWithinBudget(antigravityModels),
    probeWithinBudget(devinModels),
  ], { concurrency: "unbounded" });
  return uniqueNames([...claude, ...anthropicApi, ...chatgpt, ...antigravity, ...devin]);
});

const childProcessLayer = NodeChildProcessSpawner.layer.pipe(Layer.provide(Layer.mergeAll(NodeFileSystem.layer, NodePath.layer)));
const catalogEnvironment = Layer.mergeAll(NodeFileSystem.layer, childProcessLayer, NodeHttpClient.layerUndici);

// Both tabs request settings on launch. Share one probe, including on cache expiry.
export const makeCatalogCache = Effect.fnUntraced(function* <R>(probe: Effect.Effect<readonly DynamicCatalogModel[], never, R>) {
  const lock = yield* Semaphore.make(1);
  const cache = yield* Ref.make<{ readonly expiresAt: number; readonly models: readonly DynamicCatalogModel[] } | undefined>(undefined);
  return lock.withPermit(Effect.gen(function* () {
    const now = yield* Clock.currentTimeMillis;
    const cached = yield* Ref.get(cache);
    if (cached !== undefined && cached.expiresAt > now) return cached.models;
    const models = yield* probe;
    yield* Ref.set(cache, { expiresAt: now + (models.length === 0 ? 30_000 : CACHE_TTL_MS), models });
    return models;
  }));
});

export class DynamicModelCatalog extends Context.Service<DynamicModelCatalog, {
  readonly fetch: Effect.Effect<readonly DynamicCatalogModel[], never, ManagedDeps>;
}>()("live-mindmap/server/DynamicModelCatalog") {
  static readonly empty = Layer.succeed(DynamicModelCatalog, DynamicModelCatalog.of({ fetch: Effect.succeed([]) }));

  static readonly layer = Layer.effect(DynamicModelCatalog, Effect.gen(function* () {
    const fetch = yield* makeCatalogCache(fetchAll.pipe(Effect.provide(catalogEnvironment)));
    return DynamicModelCatalog.of({ fetch });
  }));
}
