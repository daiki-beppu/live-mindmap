import { Config, Effect, Option } from "effect";
import { prepareRoutedLayer, prepareUpdaterLayer } from "./diffUpdater.ts";
import { judgeCandidate, judgeEnvs, missingKeyNotice, type JudgeFlags, type JudgeModel } from "./judgeSelection.ts";
import { loadModelConfig, reject, resolveModelFrom, type LoadedModelConfig } from "./modelConfig.ts";
import { acceptTransferredModel, antigravityEfforts, defaultClaude, modelCandidate, type DynamicCatalogModel, type ExecutableModel, type ModelFlags, type TransferredModel } from "./modelSelection.ts";

export type UpdatePlan =
  | { readonly kind: "single"; readonly model: ExecutableModel }
  | { readonly kind: "routed"; readonly judge: JudgeModel };

const single = (model: ExecutableModel): UpdatePlan => ({ kind: "single", model });
const routed = (judge: JudgeModel): UpdatePlan => ({ kind: "routed", judge });

export const planModel = (plan: UpdatePlan): ExecutableModel => plan.kind === "single" ? plan.model : defaultClaude;

export const planBody = (plan: UpdatePlan): { readonly model: ExecutableModel; readonly judge?: JudgeModel } =>
  plan.kind === "single" ? { model: plan.model } : { model: defaultClaude, judge: plan.judge };

const isBuiltInClaude = (model: ExecutableModel): boolean =>
  model.route === "claude" && model.name === defaultClaude.name && model.model === defaultClaude.model
  && model.images === undefined && model.maxTokens === undefined && model.extraBody === undefined;

const namedByUser = (flags: ModelFlags, envModel: string | undefined, config: unknown): boolean =>
  flags.model !== undefined || envModel !== undefined
  || (typeof config === "object" && config !== null && "default" in config && config.default !== undefined);

type PlanResolution = { readonly ok: true; readonly plan: UpdatePlan } | { readonly ok: false; readonly lines: readonly string[] };

const planForModel = (loaded: LoadedModelConfig, flags: ModelFlags & JudgeFlags, model: ExecutableModel): PlanResolution => {
  const candidate = judgeCandidate({ flags, envJudge: loaded.envJudge, config: loaded.config, configPath: loaded.configPath, local: model.local });
  if (!candidate.ok) return candidate;
  if (candidate.judge === undefined || namedByUser(flags, loaded.envModel, loaded.config) || !isBuiltInClaude(model)) {
    return { ok: true, plan: single(model) };
  }
  return { ok: true, plan: routed(candidate.judge) };
};

// HTTP から名前で解決する経路では、apple の実行可否は開始準備に任せ、ここでは名前・優先順位・判定との組み合わせだけを確かめる。
export const resolvePlanNamesFrom = (loaded: LoadedModelConfig & { readonly dynamicModels?: readonly DynamicCatalogModel[] }, flags: ModelFlags & JudgeFlags): PlanResolution => {
  const candidate = modelCandidate({ ...loaded, flags });
  return candidate.ok ? planForModel(loaded, flags, candidate.model) : candidate;
};

export const resolvePlanFrom = Effect.fn("resolvePlanFrom")(function* (loaded: LoadedModelConfig & { readonly dynamicModels?: readonly DynamicCatalogModel[] }, flags: ModelFlags & JudgeFlags) {
  const model = yield* resolveModelFrom(loaded, flags);
  const resolved = planForModel(loaded, flags, model);
  if (!resolved.ok) return yield* reject(resolved.lines);
  return resolved.plan;
});

export const resolvePlan = Effect.fn("resolvePlan")(function* (flags: ModelFlags & JudgeFlags) {
  return yield* resolvePlanFrom(yield* loadModelConfig(), flags);
});

type PlanBody = { readonly model?: typeof TransferredModel["Type"]; readonly judge?: JudgeModel };
type AcceptedPlan = { readonly ok: true; readonly plan: UpdatePlan } | { readonly ok: false; readonly lines: readonly string[] };

export const acceptPlan = (body: PlanBody): AcceptedPlan => {
  const accepted = acceptTransferredModel(body.model ?? defaultClaude);
  if (!accepted.ok) return accepted;
  if (body.judge === undefined) return { ok: true, plan: single(accepted.model) };
  if (accepted.model.local) return { ok: false, lines: ["ローカルモードでは判定による振り分けを使えません", "--judge off を指定するか、判定を明示しないでください"] };
  if (!isBuiltInClaude(accepted.model)) return { ok: false, lines: ["判定による振り分けは組み込みの claude にだけ使えます", "--model を名指ししたときは判定を指定しないでください"] };
  return { ok: true, plan: routed(body.judge) };
};

export const applyPlanEffort = (plan: UpdatePlan, effort: "low" | "medium" | "high" | "xhigh" | "max" | undefined): PlanResolution => {
  if (plan.kind !== "single" || plan.model.route !== "antigravity") {
    if (effort === undefined) return { ok: true, plan };
    return { ok: false, lines: ["effort は Antigravity の差分更新モデルにだけ指定できます"] };
  }
  const model = plan.model;
  const effectiveEffort = effort ?? model.effort;
  if (effectiveEffort === undefined) return { ok: true, plan };
  const efforts = model.efforts ?? antigravityEfforts(model.model);
  if (efforts !== undefined && !efforts.includes(effectiveEffort)) {
    return { ok: false, lines: [`${model.model} の effort は ${efforts.join("・")} から選んでください`] };
  }
  return { ok: true, plan: { kind: "single", model: { ...model, effort: effectiveEffort } } };
};

export const needsTransferToken = (plan: UpdatePlan): boolean => {
  if (plan.kind === "routed") return true;
  switch (plan.model.route) {
    case "openai-compatible":
    case "chatgpt":
    case "antigravity":
    case "devin":
      return true;
    case "claude":
    case "apple":
      return false;
  }
};

export const planLayer = Effect.fnUntraced(function* (plan: UpdatePlan) {
  if (plan.kind === "single") return { layer: yield* prepareUpdaterLayer(plan.model) };
  const names = judgeEnvs(plan.judge);
  const values: string[] = [];
  const missing: string[] = [];
  for (const name of names) {
    const value = Option.getOrUndefined(yield* Config.option(Config.String(name)).pipe(Effect.orElseSucceed(() => Option.none<string>())));
    if (value === undefined || value.trim() === "") missing.push(name);
    else values.push(value);
  }
  if (missing.length > 0) return { layer: yield* prepareUpdaterLayer(defaultClaude), notice: missingKeyNotice(plan.judge, missing) };
  return { layer: yield* prepareRoutedLayer(plan.judge, values) };
});
