import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NodeRuntime } from "@effect/platform-node";
import { Effect, Option, Schema } from "effect";
import { Command, Flag } from "effect/cli";
import { exitNaturally } from "../src/exitNaturally.ts";
import { claudeJudge, type Judge } from "./claudeJudge.ts";
import { benchProgram, write } from "./entry.ts";
import {
  assignBlindArms,
  buildBlindQueue,
  formatCompareReport,
  formatSingleReport,
  judgeReplies,
  summarizeArm,
  type ArmCondition,
  type BlindMapping,
  type NeutralArm,
  type TrialTrace,
} from "./skillEvalCore.ts";
import { makeServerPool, runTrial as defaultRunTrial, type TrialRequest } from "./skillEvalHarness.ts";
import { selectScenes, type Scene } from "./skillEvalScenes.ts";

const positiveInt = Schema.Number.check(Schema.isInt(), Schema.isGreaterThan(0));

export interface SkillEvalDeps<ET, RT, EJ, RJ> {
  readonly runTrial: (req: TrialRequest) => Effect.Effect<TrialTrace, ET, RT>;
  readonly judge: Judge<EJ, RJ>;
  readonly random?: () => number;
}

const makeRandomInt = (random: () => number) => (maxExclusive: number): number =>
  Math.min(maxExclusive - 1, Math.floor(random() * maxExclusive));

const writeJson = (path: string, value: unknown): void => {
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`, "utf8");
};

const runArmTrials = Effect.fnUntraced(function* <ET, RT>(input: {
  readonly scenes: readonly Scene[];
  readonly runs: number;
  readonly model: string;
  readonly condition: ArmCondition;
  readonly armLabel: NeutralArm | ArmCondition;
  readonly serverPool: TrialRequest["serverPool"];
  readonly runTrial: (req: TrialRequest) => Effect.Effect<TrialTrace, ET, RT>;
}) {
  const traces: TrialTrace[] = [];
  for (const scene of input.scenes) {
    for (let runIndex = 0; runIndex < input.runs; runIndex++) {
      const trace = yield* input.runTrial({
        scene,
        condition: input.condition,
        armLabel: input.armLabel,
        runIndex,
        model: input.model,
        serverPool: input.serverPool,
      });
      traces.push(trace);
    }
  }
  return traces;
});

const resolveOutDir = (out: Option.Option<string>, required: boolean): string | null => {
  if (Option.isSome(out)) {
    mkdirSync(out.value, { recursive: true });
    return out.value;
  }
  if (!required) return null;
  return mkdtempSync(join(tmpdir(), "skill-eval-"));
};

const runCompareEval = Effect.fnUntraced(function* <ET, RT, EJ, RJ>(
  deps: SkillEvalDeps<ET, RT, EJ, RJ>,
  opts: { readonly scenes: readonly Scene[]; readonly runs: number; readonly model: string; readonly out: Option.Option<string> },
) {
  const random = deps.random ?? Math.random;
  const outDir = resolveOutDir(opts.out, true)!;
  const mappingPath = join(outDir, "blind-mapping.json");
  const trialsPath = join(outDir, "trials.json");
  const verdictsPath = join(outDir, "verdicts.json");

  const mapping: BlindMapping = {
    createdAt: new Date().toISOString(),
    model: opts.model,
    runs: opts.runs,
    sceneIds: opts.scenes.map((scene) => scene.id),
    arms: assignBlindArms(random),
  };
  writeJson(mappingPath, mapping);

  const serverPool = yield* makeServerPool;
  const armATraces = yield* runArmTrials({
    scenes: opts.scenes,
    runs: opts.runs,
    model: opts.model,
    condition: mapping.arms["arm-a"],
    armLabel: "arm-a",
    serverPool,
    runTrial: deps.runTrial,
  });
  const armBTraces = yield* runArmTrials({
    scenes: opts.scenes,
    runs: opts.runs,
    model: opts.model,
    condition: mapping.arms["arm-b"],
    armLabel: "arm-b",
    serverPool,
    runTrial: deps.runTrial,
  });

  const allTraces = [...armATraces, ...armBTraces];
  writeJson(trialsPath, allTraces);

  const queue = buildBlindQueue(allTraces, opts.scenes, makeRandomInt(random));
  const verdicts = yield* judgeReplies(queue, deps.judge);
  writeJson(verdictsPath, Object.fromEntries(verdicts));

  const unsealed = JSON.parse(readFileSync(mappingPath, "utf8")) as BlindMapping;
  const onArm: NeutralArm = unsealed.arms["arm-a"] === "skill-on" ? "arm-a" : "arm-b";
  const offArm: NeutralArm = onArm === "arm-a" ? "arm-b" : "arm-a";
  const onSummaries = summarizeArm(opts.scenes, allTraces.filter((t) => t.arm === onArm), verdicts);
  const offSummaries = summarizeArm(opts.scenes, allTraces.filter((t) => t.arm === offArm), verdicts);
  const totalCostUsd = allTraces.reduce((sum, trace) => sum + trace.totalCostUsd, 0);

  return formatCompareReport({
    onSummaries,
    offSummaries,
    mapping: unsealed,
    mappingPath,
    verdictsPath,
    totalCostUsd,
  });
});

const runSingleEval = Effect.fnUntraced(function* <ET, RT, EJ, RJ>(
  deps: SkillEvalDeps<ET, RT, EJ, RJ>,
  opts: {
    readonly scenes: readonly Scene[];
    readonly runs: number;
    readonly model: string;
    readonly skillOff: boolean;
    readonly out: Option.Option<string>;
  },
) {
  const random = deps.random ?? Math.random;
  const condition: ArmCondition = opts.skillOff ? "skill-off" : "skill-on";
  const serverPool = yield* makeServerPool;
  const traces = yield* runArmTrials({
    scenes: opts.scenes,
    runs: opts.runs,
    model: opts.model,
    condition,
    armLabel: condition,
    serverPool,
    runTrial: deps.runTrial,
  });

  const queue = buildBlindQueue(traces, opts.scenes, makeRandomInt(random));
  const verdicts = yield* judgeReplies(queue, deps.judge);
  const outDir = resolveOutDir(opts.out, false);
  if (outDir !== null) {
    writeJson(join(outDir, "trials.json"), traces);
    writeJson(join(outDir, "verdicts.json"), Object.fromEntries(verdicts));
  }

  const summaries = summarizeArm(opts.scenes, traces, verdicts);
  const totalCostUsd = traces.reduce((sum, trace) => sum + trace.totalCostUsd, 0);
  return formatSingleReport({ summaries, model: opts.model, runs: opts.runs, totalCostUsd });
});

export function createSkillEvalCommand<ET, RT, EJ, RJ>(deps: SkillEvalDeps<ET, RT, EJ, RJ>) {
  return Command.make(
    "skillEval",
    {
      scenes: Flag.String("scene").pipe(
        Flag.atLeast(0),
        Flag.withDescription("実行する場面名（複数指定可、省略時は全 14 場面）"),
      ),
      runs: Flag.Int("runs").pipe(
        Flag.withDefault(3),
        Flag.withSchema(positiveInt),
        Flag.withDescription("各場面の試行回数"),
      ),
      model: Flag.String("model").pipe(
        Flag.withDefault("claude-sonnet-5-5"),
        Flag.withDescription("被験者モデル"),
      ),
      compare: Flag.Boolean("compare").pipe(
        Flag.withDefault(false),
        Flag.withDescription("skill-on / skill-off の盲検比較を行う"),
      ),
      skillOff: Flag.Boolean("skill-off").pipe(
        Flag.withDefault(false),
        Flag.withDescription("単体実行で skill を置かずに実行する"),
      ),
      out: Flag.String("out").pipe(
        Flag.optional,
        Flag.withDescription("盲検対応表・トレースの保存先フォルダ"),
      ),
    },
    ({ scenes: sceneFilter, runs, model, compare, skillOff, out }) =>
      Effect.scoped(
        Effect.gen(function* () {
          const selected = yield* selectScenes(sceneFilter);
          const report = compare
            ? yield* runCompareEval(deps, { scenes: selected, runs, model, out })
            : yield* runSingleEval(deps, { scenes: selected, runs, model, skillOff, out });
          yield* write(report);
        }),
      ),
  ).pipe(Command.withDescription("live-mindmap skill の操作と返事を 14 場面で測る（手で回す eval）"));
}

if (import.meta.main) {
  benchProgram(createSkillEvalCommand({ runTrial: defaultRunTrial, judge: claudeJudge })).pipe(
    NodeRuntime.runMain({ disableErrorReporting: true, teardown: exitNaturally }),
  );
}
