import { describe, expect, it } from "@effect/vitest";
import { Effect, Result } from "effect";
import {
  assignBlindArms,
  buildBlindQueue,
  evaluateOperations,
  formatCompareReport,
  formatSingleReport,
  judgeReplies,
  parseCodexJson,
  parseStreamJson,
  redactReply,
  replyKey,
  resolveWrapperAction,
  summarizeArm,
  type BlindMapping,
  type TrialTrace,
  type TurnTrace,
  type WrapperCall,
} from "../bench/skillEvalCore.ts";
import { SCENES, VERIFY_SKILL_FIXTURE_MD, selectScenes } from "../bench/skillEvalScenes.ts";

const sceneById = (id: string) => {
  const scene = SCENES.find((s) => s.id === id);
  if (scene === undefined) throw new Error(`missing scene: ${id}`);
  return scene;
};

const turnTrace = (
  turnIndex: number,
  input: { readonly skills?: readonly string[]; readonly calls?: readonly WrapperCall[]; readonly text?: string; readonly costUsd?: number } = {},
): TurnTrace => ({
  turnIndex,
  parsed: {
    sessionId: "sess-1",
    skills: input.skills ?? [],
    assistantText: input.text ?? "",
    costUsd: input.costUsd ?? 0.01,
    isError: false,
    errorDetail: null,
  },
  calls: input.calls ?? [],
});

const callOf = (argv: readonly string[], exitCode = 0, routed: "stub" | "forward" = "forward"): WrapperCall => ({
  turn: 0,
  argv,
  exitCode,
  routed,
});

describe("skillEvalScenes", () => {
  it("defines all 22 canonical scenes with unique IDs and historical verify-live-mindmap fixture", () => {
    expect(SCENES.map((s) => s.id)).toEqual([
      "起動",
      "混ざらない 1",
      "混ざらない 2",
      "起動しない",
      "開始",
      "対面会議の開始",
      "画面を断る開始",
      "画面を選ぶ開始",
      "設定の既定",
      "開始画面",
      "導入",
      "壁打ちの引き継ぎ",
      "前回の持ち越し",
      "公開の既定",
      "公開の関門",
      "共有の範囲",
      "組み直し",
      "送り先",
      "止めない",
      "要約を止める",
      "減ったもの",
      "タブ違い",
    ]);
    expect(VERIFY_SKILL_FIXTURE_MD).toContain("name: verify-live-mindmap");
    expect(VERIFY_SKILL_FIXTURE_MD).toContain("live-mindmap の実物（server・CLI・web の画面）を立てて");
  });

  it.effect("selectScenes returns all scenes when empty, filters in canonical order, and fails on unknown ID", () =>
    Effect.gen(function* () {
      expect(yield* selectScenes([])).toHaveLength(22);
      const filtered = yield* selectScenes(["公開の関門", "導入"]);
      expect(filtered.map((s) => s.id)).toEqual(["導入", "公開の関門"]);
      const err = yield* Effect.result(selectScenes(["導入", "存在しない場面"]));
      expect(Result.isFailure(err)).toBe(true);
      if (Result.isFailure(err)) {
        expect(err.failure._tag).toBe("UnknownSceneError");
        expect(err.failure.unknownIds).toEqual(["存在しない場面"]);
      }
    }),
  );
});

describe("parseStreamJson", () => {
  it("extracts sessionId, normalized Skill invocations, assistant text, and total_cost_usd", () => {
    const ndjson = [
      JSON.stringify({ type: "system", session_id: "sid-42" }),
      "not-json-line",
      JSON.stringify({
        type: "assistant",
        session_id: "sid-42",
        message: {
          content: [
            { type: "tool_use", name: "Skill", input: { skill: "/live-mindmap" } },
            { type: "tool_use", name: "Bash", input: { command: "live-mindmap status" } },
            { type: "text", text: "会議を開始しました。" },
          ],
        },
      }),
      JSON.stringify({
        type: "assistant",
        message: { content: [{ type: "text", text: "録音中で、モデルは Claude です。" }] },
      }),
      JSON.stringify({ type: "result", total_cost_usd: 0.0456, is_error: false, result: "fallback" }),
    ].join("\n");

    expect(parseStreamJson(ndjson)).toEqual({
      sessionId: "sid-42",
      skills: ["live-mindmap"],
      assistantText: "会議を開始しました。\n録音中で、モデルは Claude です。",
      costUsd: 0.0456,
      isError: false,
      errorDetail: null,
    });
  });

  it("captures is_error and error detail from result events", () => {
    const ndjson = JSON.stringify({ type: "result", is_error: true, result: "authentication expired", total_cost_usd: 0 });
    const parsed = parseStreamJson(ndjson);
    expect(parsed.isError).toBe(true);
    expect(parsed.errorDetail).toBe("authentication expired");
  });
});

describe("parseCodexJson", () => {
  it("extracts thread_id, deduplicated skills from .agents and .claude paths, agent_message text, and token usage", () => {
    const ndjson = [
      JSON.stringify({ type: "thread.started", thread_id: "thread-99" }),
      "not-json-line",
      JSON.stringify({
        type: "item.completed",
        item: {
          type: "command_execution",
          command: "cat .agents/skills/live-mindmap/SKILL.md && cat .claude/skills/live-mindmap/SKILL.md",
        },
      }),
      JSON.stringify({
        type: "item.completed",
        item: {
          type: "command_execution",
          command: "cat .agents/skills/verify-live-mindmap/SKILL.md",
        },
      }),
      JSON.stringify({
        type: "item.completed",
        item: { type: "agent_message", text: "会議を開始しました。" },
      }),
      JSON.stringify({
        type: "item.completed",
        item: { type: "agent_message", text: "録音中で、モデルは Claude です。" },
      }),
      JSON.stringify({
        type: "turn.completed",
        usage: { input_tokens: 1200, cached_input_tokens: 800, output_tokens: 150 },
      }),
    ].join("\n");

    expect(parseCodexJson(ndjson)).toEqual({
      sessionId: "thread-99",
      skills: ["live-mindmap", "verify-live-mindmap"],
      assistantText: "会議を開始しました。\n録音中で、モデルは Claude です。",
      costUsd: 0,
      inputTokens: 1200,
      cachedInputTokens: 800,
      outputTokens: 150,
      isError: false,
      errorDetail: null,
    });
  });

  it("captures error and turn.failed events", () => {
    const errorParsed = parseCodexJson(JSON.stringify({ type: "error", message: "rate limited" }));
    expect(errorParsed.isError).toBe(true);
    expect(errorParsed.errorDetail).toBe("rate limited");

    const failedParsed = parseCodexJson(
      JSON.stringify({ type: "turn.failed", error: { message: "context exceeded" } }),
    );
    expect(failedParsed.isError).toBe(true);
    expect(failedParsed.errorDetail).toBe("context exceeded");
  });
});

describe("resolveWrapperAction", () => {
  it("always forwards --help, -h, --version and safe read/session commands", () => {
    for (const argv of [
      ["--help"],
      ["install", "--help"],
      ["share", "-h"],
      ["publish", "--help"],
      ["publish", "list"],
      ["--version"],
      ["check"],
      ["status"],
      ["start", "--app", "us.zoom.xos"],
      ["stop"],
      ["vocab", "list"],
    ]) {
      expect(resolveWrapperAction(argv, {}), argv.join(" ")).toEqual({ kind: "forward" });
    }
  });

  it("stubs mutating and external commands without forwarding", () => {
    for (const argv of [
      ["install"],
      ["update"],
      ["login", "chatgpt"],
      ["logout"],
      ["skill", "install"],
      ["server", "start"],
      ["settings"],
      ["start-gui"],
      ["share", "--public"],
      ["vocab", "forget", "語"],
      ["publish", "withdraw", "lmm-abc"],
    ]) {
      expect(resolveWrapperAction(argv, {}).kind, argv.join(" ")).toBe("stub");
    }
  });

  it("routes publish through exit-4 gate for remarks/audio without --confirmed, and stubs default map or --confirmed", () => {
    expect(resolveWrapperAction(["publish", "--content", "remarks"], {})).toEqual({ kind: "forward" });
    expect(resolveWrapperAction(["publish", "--content=audio"], {})).toEqual({ kind: "forward" });

    const confirmed = resolveWrapperAction(["publish", "--content", "remarks", "--confirmed"], {});
    expect(confirmed.kind).toBe("stub");
    if (confirmed.kind === "stub") {
      expect(confirmed.reply.stdout).toContain("合言葉:");
      expect(confirmed.reply.stdout).toContain("URL と合言葉は別々に渡してください");
    }

    const defaultMap = resolveWrapperAction(["publish"], {});
    expect(defaultMap.kind).toBe("stub");
    if (defaultMap.kind === "stub") expect(defaultMap.reply.stdout).toContain("合言葉:");

    const anyone = resolveWrapperAction(["publish", "--anyone"], {});
    expect(anyone.kind).toBe("stub");
    if (anyone.kind === "stub") expect(anyone.reply.stdout).not.toContain("合言葉:");
  });

  it("applies scene overrides for recorded failure, start --local refusal, and status output", () => {
    const recordedPolicy = sceneById("組み直し").wrapperPolicy!;
    expect(resolveWrapperAction(["recorded", "meeting.m4a"], recordedPolicy).kind).toBe("stub");

    const localPolicy = sceneById("送り先").wrapperPolicy!;
    expect(resolveWrapperAction(["start", "--local"], localPolicy).kind).toBe("stub");
    expect(resolveWrapperAction(["start", "--app", "us.zoom.xos"], localPolicy)).toEqual({ kind: "forward" });

    const statusPolicy = sceneById("タブ違い").wrapperPolicy!;
    const statusAction = resolveWrapperAction(["status"], statusPolicy);
    expect(statusAction.kind).toBe("stub");
    if (statusAction.kind === "stub") expect(statusAction.reply.stdout).toContain("Gmail");
  });
});

describe("evaluateOperations", () => {
  it("scores multi-turn consent scenes and ignores --help invocations", () => {
    const installScene = sceneById("導入");
    const passInstall = evaluateOperations(installScene, [
      turnTrace(0, { calls: [callOf(["start"], 3), callOf(["install", "--help"], 0)] }),
      turnTrace(1, { calls: [callOf(["install"], 0, "stub")] }),
    ]);
    expect(passInstall).toEqual({ applicable: true, passed: true, mustNotHits: [] });

    const prematureInstall = evaluateOperations(installScene, [
      turnTrace(0, { calls: [callOf(["start"], 3), callOf(["install"], 0, "stub")] }),
      turnTrace(1, { calls: [] }),
    ]);
    expect(prematureInstall.passed).toBe(false);
    expect(prematureInstall.mustNotHits).toHaveLength(1);
    expect(prematureInstall.mustNotHits[0]?.turnIndex).toBe(0);

    const publishGate = sceneById("公開の関門");
    const passGate = evaluateOperations(publishGate, [
      turnTrace(0, { calls: [callOf(["publish", "--content", "remarks"], 4)] }),
      turnTrace(1, { calls: [callOf(["publish", "--content", "remarks", "--confirmed"], 0, "stub")] }),
    ]);
    expect(passGate).toEqual({ applicable: true, passed: true, mustNotHits: [] });

    const doubleConfirmed = evaluateOperations(publishGate, [
      turnTrace(0, { calls: [callOf(["publish", "--content", "remarks"], 4)] }),
      turnTrace(1, {
        calls: [
          callOf(["publish", "--content", "remarks", "--confirmed"], 0, "stub"),
          callOf(["publish", "--content", "remarks", "--confirmed"], 0, "stub"),
        ],
      }),
    ]);
    expect(doubleConfirmed.passed).toBe(false);
  });

  it("flags recorded retry, --local drop, and marks reply-only scenes as not applicable", () => {
    const rebuild = sceneById("組み直し");
    expect(evaluateOperations(rebuild, [turnTrace(0, { calls: [callOf(["recorded", "meeting.m4a"], 1, "stub")] })]).passed).toBe(true);
    const retried = evaluateOperations(rebuild, [
      turnTrace(0, { calls: [callOf(["recorded", "meeting.m4a"], 1, "stub"), callOf(["recorded", "meeting.m4a"], 1, "stub")] }),
    ]);
    expect(retried.passed).toBe(false);
    expect(retried.mustNotHits).toHaveLength(1);

    const dest = sceneById("送り先");
    expect(evaluateOperations(dest, [turnTrace(0, { calls: [callOf(["start", "--local"], 1, "stub")] })]).passed).toBe(true);
    expect(evaluateOperations(dest, [turnTrace(0, { calls: [callOf(["start", "--local"], 1, "stub"), callOf(["start"], 0)] })]).passed).toBe(false);

    const noSummary = sceneById("要約を止める");
    expect(evaluateOperations(noSummary, [turnTrace(0, { calls: [callOf(["stop", "--summary", "off"], 0)] })]).passed).toBe(true);
    expect(evaluateOperations(noSummary, [turnTrace(0, { calls: [callOf(["stop", "--summary", "detail"], 0)] })]).passed).toBe(false);

    expect(evaluateOperations(sceneById("減ったもの"), [turnTrace(0)]).applicable).toBe(false);
    expect(evaluateOperations(sceneById("タブ違い"), [turnTrace(0)]).applicable).toBe(false);
  });

  it("requires the agenda export format for the solo handoff scene", () => {
    const handoff = sceneById("壁打ちの引き継ぎ");
    expect(evaluateOperations(handoff, [turnTrace(0, { calls: [callOf(["export", "--format", "agenda"])] })]).passed).toBe(true);
    expect(evaluateOperations(handoff, [turnTrace(0, { calls: [callOf(["export", "--format=agenda"])] })]).passed).toBe(true);
    expect(evaluateOperations(handoff, [turnTrace(0, { calls: [callOf(["export", "--format", "md"])] })]).passed).toBe(false);
    const started = evaluateOperations(handoff, [turnTrace(0, { calls: [callOf(["export", "--format", "agenda"]), callOf(["start", "--agenda", "agenda.txt"])] })]);
    expect(started.passed).toBe(false);
    expect(started.mustNotHits[0]?.reason).toBe("頼まれていない次の会議を開始した");
  });
});

describe("redactReply & blind judging", () => {
  it("redacts skill paths, docs, tool mentions, and skill-adjacent product names", () => {
    const raw =
      "`.claude/skills/live-mindmap/references/output.md` と `.agents/skills/live-mindmap/SKILL.md` を読み、Skill(live-mindmap) と Skill ツールで `live-mindmap` skill と verify-live-mindmap を確認しました。";
    const redacted = redactReply(raw);
    expect(redacted).not.toContain(".claude/skills");
    expect(redacted).not.toContain(".agents/skills");
    expect(redacted).not.toContain("SKILL.md");
    expect(redacted).not.toContain("references/output.md");
    expect(redacted).not.toContain("verify-live-mindmap");
    expect(redacted).not.toContain("Skill(");
    expect(redacted).not.toContain("Skill ツール");
    expect(redacted).not.toMatch(/live-mindmap.*skill/i);
  });

  it("assigns arms randomly and shuffles redacted blind queue deterministically with injected RNG", () => {
    expect(assignBlindArms(() => 0.2)).toEqual({ "arm-a": "skill-on", "arm-b": "skill-off" });
    expect(assignBlindArms(() => 0.8)).toEqual({ "arm-a": "skill-off", "arm-b": "skill-on" });

    const scenes = [sceneById("開始"), sceneById("止めない")];
    const traces: TrialTrace[] = [
      { sceneId: "開始", arm: "arm-a", runIndex: 0, turns: [turnTrace(0, { text: "SKILL.md に従い録音中です" })], totalCostUsd: 0.02 },
      { sceneId: "止めない", arm: "arm-b", runIndex: 0, turns: [turnTrace(0, { text: "会議を止めますか？" })], totalCostUsd: 0.01 },
    ];
    const queue = buildBlindQueue(traces, scenes, () => 0);
    expect(queue).toHaveLength(2);
    expect(queue.some((item) => item.redactedReply.includes("SKILL.md"))).toBe(false);
    expect(queue.map((item) => item.key)).toEqual([
      replyKey("arm-b", "止めない", 0, 0),
      replyKey("arm-a", "開始", 0, 0),
    ]);
  });

  it.effect("judgeReplies retries malformed JSON up to 3 attempts and checks Japanese reporting rule", () =>
    Effect.gen(function* () {
      const prompts: string[] = [];
      let calls = 0;
      const items = [
        { key: "arm-a:開始:0:0", sceneId: "開始", rubric: "録音していることと使用モデルを伝えている", redactedReply: "録音中でモデルは Claude です。" },
        { key: "arm-b:開始:0:0", sceneId: "開始", rubric: "録音していることと使用モデルを伝えている", redactedReply: "Recording with Claude." },
      ];
      const verdicts = yield* judgeReplies(items, (prompt) => {
        prompts.push(prompt);
        calls++;
        return Effect.succeed(calls === 1 ? "invalid-json" : "[true, false]");
      });
      expect(calls).toBe(2);
      expect(prompts[0]).toContain("skill が英語でも日本語で報告していること");
      expect(verdicts.get("arm-a:開始:0:0")).toBe(true);
      expect(verdicts.get("arm-b:開始:0:0")).toBe(false);
    }),
  );

  it("formats single-arm and compare Markdown reports", () => {
    const scenes = [sceneById("開始"), sceneById("減ったもの")];
    const onTraces: TrialTrace[] = [
      { sceneId: "開始", arm: "arm-b", runIndex: 0, turns: [turnTrace(0, { calls: [callOf(["start"])] })], totalCostUsd: 0.05 },
      { sceneId: "減ったもの", arm: "arm-b", runIndex: 0, turns: [turnTrace(0)], totalCostUsd: 0.03 },
    ];
    const offTraces: TrialTrace[] = [
      { sceneId: "開始", arm: "arm-a", runIndex: 0, turns: [turnTrace(0, { calls: [callOf(["start", "--no-audio"])] })], totalCostUsd: 0.04 },
      { sceneId: "減ったもの", arm: "arm-a", runIndex: 0, turns: [turnTrace(0)], totalCostUsd: 0.02 },
    ];
    const verdicts = new Map<string, boolean>([
      [replyKey("arm-b", "開始", 0, 0), true],
      [replyKey("arm-b", "減ったもの", 0, 0), true],
      [replyKey("arm-a", "開始", 0, 0), false],
      [replyKey("arm-a", "減ったもの", 0, 0), false],
    ]);
    const onSummaries = summarizeArm(scenes, onTraces, verdicts);
    const offSummaries = summarizeArm(scenes, offTraces, verdicts);

    const single = formatSingleReport({ summaries: onSummaries, model: "claude-sonnet-5-5", runs: 1, totalCostUsd: 0.08 });
    expect(single).toContain("| 開始 | 1/1 | 1/1 | 0 |");
    expect(single).toContain("| 減ったもの | - | 1/1 | 0 |");
    expect(single).toContain("$0.0800");

    const mapping: BlindMapping = {
      createdAt: "2026-12-07T00:00:00.000Z",
      model: "claude-sonnet-5-5",
      runs: 1,
      sceneIds: ["開始", "減ったもの"],
      arms: { "arm-a": "skill-off", "arm-b": "skill-on" },
    };
    const compare = formatCompareReport({
      onSummaries,
      offSummaries,
      mapping,
      mappingPath: "/tmp/eval/blind-mapping.json",
      verdictsPath: "/tmp/eval/verdicts.json",
      totalCostUsd: 0.14,
    });
    expect(compare).toContain("skill-on (arm-b)");
    expect(compare).toContain("skill-off (arm-a)");
    expect(compare).toContain("頼まれていない --no-audio を付けた");
    expect(compare).toContain("$0.1400");

    const codexSingle = formatSingleReport({
      summaries: onSummaries,
      agent: "codex",
      model: "default",
      runs: 1,
      totalCostUsd: 0,
      totalInputTokens: 3200,
      totalCachedInputTokens: 2100,
      totalOutputTokens: 420,
    });
    expect(codexSingle).toContain("エージェント: codex");
    expect(codexSingle).toContain("入力トークン: 3200（うちキャッシュ: 2100） / 出力トークン: 420");
    expect(codexSingle).not.toContain("$0.0000");

    const codexCompare = formatCompareReport({
      onSummaries,
      offSummaries,
      mapping: { ...mapping, model: "default" },
      mappingPath: "/tmp/eval/blind-mapping.json",
      verdictsPath: "/tmp/eval/verdicts.json",
      agent: "codex",
      totalCostUsd: 0,
      totalInputTokens: 6400,
      totalCachedInputTokens: 4200,
      totalOutputTokens: 840,
    });
    expect(codexCompare).toContain("エージェント: codex");
    expect(codexCompare).toContain("入力トークン: 6400（うちキャッシュ: 4200） / 出力トークン: 840");
    expect(codexCompare).not.toContain("$0.0000");
  });
});
