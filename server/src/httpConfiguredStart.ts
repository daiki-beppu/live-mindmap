import { NodeFileSystem } from "@effect/platform-node";
import { Effect, Schema } from "effect";
import { HttpRouter } from "effect/http";
import { parseAgendaText } from "./core/agenda.ts";
import { bodyOf, InvalidBody, jsonOf } from "./httpCodec.ts";
import { loadModelConfig, ModelRefused, reject } from "./modelConfig.ts";
import { ServerRoutes } from "./serverProtocol.ts";
import { Sessions } from "./sessions.ts";
import { startDefaultsFrom } from "./startConfig.ts";
import { applyPlanEffort, needsTransferToken, resolvePlanNamesFrom } from "./updatePlan.ts";
import { requireModelTransfer } from "./httpModelTransfer.ts";
import { DynamicModelCatalog } from "./modelCatalog.ts";

const lineList = (text: string) => text.split(/\r?\n/).map((line) => line.trim()).filter((line) => line !== "");
const optionalLines = (text: string | undefined) => text === undefined ? [] : lineList(text);
const orElse = <A>(value: A | undefined, fallback: A) => value === undefined ? fallback : value;

type AgendaInput = { readonly agenda: ReturnType<typeof parseAgendaText> extends { readonly ok: true; readonly agenda: infer A } ? A : never } | { readonly error: string } | {};

const agendaInput = (text: string | undefined): AgendaInput => {
  const normalized = text?.trim() === "" ? undefined : text;
  if (normalized === undefined) return {};
  const parsed = parseAgendaText(normalized);
  return parsed.ok ? { agenda: parsed.agenda } : { error: parsed.reason };
};

// 開始画面は名前だけを送り、CLI と同じ優先順位・組み合わせの解決はここで一度だけ行う。
const configuredStartInput = Effect.fnUntraced(function* () {
  const body = yield* bodyOf(ServerRoutes.sessionConfiguredStart.body, { onExcessProperty: "error" });
  const loaded = yield* loadModelConfig().pipe(
    Effect.mapError((error) => Schema.is(ModelRefused)(error) ? error : new ModelRefused({ message: error.message })),
    Effect.provide(NodeFileSystem.layer),
  );
  const dynamicModels = yield* (yield* DynamicModelCatalog).fetch;
  const resolved = resolvePlanNamesFrom({ ...loaded, dynamicModels }, {
    ...(body.model === undefined ? {} : { model: body.model }),
    ...(body.judge === undefined ? {} : { judge: body.judge }),
  });
  if (!resolved.ok) return yield* reject(resolved.lines);
  const withEffort = applyPlanEffort(resolved.plan, body.effort);
  if (!withEffort.ok) return yield* reject(withEffort.lines);
  const defaults = startDefaultsFrom(loaded.config);
  const agenda = agendaInput(body.agenda);
  if ("error" in agenda) return yield* new InvalidBody({ detail: `議題: ${agenda.error}` });
  const app = orElse(body.app, defaults.app);
  if (app === undefined) return yield* new InvalidBody({ detail: "会議アプリの bundle id がありません\n開始画面で指定するか、設定ファイルの start.app に書いてください" });
  const criteria = optionalLines(orElse(body.criteria, defaults.criteria));
  const screen = orElse(body.screen, defaults.screen);
  return {
    app,
    screen,
    screenPicker: screen && (body.screenPicker ?? false),
    title: body.title,
    audio: orElse(body.audio, defaults.audio),
    vocab: optionalLines(orElse(body.vocab, defaults.vocab)),
    ...(criteria.length > 0 ? { criteria } : {}),
    ...agenda,
    plan: withEffort.plan,
  };
});

export const ConfiguredSessionRoutes = HttpRouter.addAll([
  HttpRouter.route(ServerRoutes.sessionConfiguredStart.method, ServerRoutes.sessionConfiguredStart.path, Effect.gen(function* () {
    const input = yield* configuredStartInput();
    if (needsTransferToken(input.plan)) yield* requireModelTransfer();
    const sessions = yield* Sessions;
    return yield* jsonOf(ServerRoutes.sessionConfiguredStart.response)(yield* sessions.start(input));
  })),
  HttpRouter.route(ServerRoutes.sessionConfiguredStartCheck.method, ServerRoutes.sessionConfiguredStartCheck.path, Effect.gen(function* () {
    yield* configuredStartInput();
    return yield* jsonOf(ServerRoutes.sessionConfiguredStartCheck.response)({ valid: true as const });
  })),
]);
