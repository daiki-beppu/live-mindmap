import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NodeServices } from "@effect/platform-node";
import { describe, expect, it } from "@effect/vitest";
import { Console, Effect, Layer } from "effect";
import { Command } from "effect/cli";
import { createSkillEvalCommand } from "../bench/skillEval.ts";
import type { BlindMapping, TrialTrace, WrapperCall } from "../bench/skillEvalCore.ts";
import { seedMinimalSession, writeWrapperShim } from "../bench/skillEvalHarness.ts";

const cliEntry = join(import.meta.dirname, "../src/cli.ts");

const tempDir = Effect.acquireRelease(
  Effect.sync(() => mkdtempSync(join(tmpdir(), "skill-eval-it-"))),
  (dir) => Effect.sync(() => rmSync(dir, { recursive: true, force: true })),
);

describe("skillEval wrapper shim (IT)", () => {
  it.effect("records calls, stubs mutating commands, isolates HOME, and forwards publish --content remarks to real exit 4", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const root = yield* tempDir;
        const binDir = join(root, "bin");
        const fakeHome = join(root, "fake-home");
        const sessionsDir = join(root, "sessions");
        const logPath = join(root, "calls.jsonl");
        const configPath = join(root, "wrapper-config.json");
        mkdirSync(fakeHome, { recursive: true });
        mkdirSync(sessionsDir, { recursive: true });
        writeFileSync(logPath, "", "utf8");
        seedMinimalSession(sessionsDir);

        const shimPath = writeWrapperShim(binDir, configPath, {
          logPath,
          fakeHome,
          cliEntry,
          serverPort: 0,
          sessionsDir,
          policy: { dummyCloudflareCreds: true },
        });

        const runShim = (args: string[]) =>
          spawnSync(shimPath, args, {
            env: {
              ...process.env,
              SKILL_EVAL_WRAPPER_CONFIG: configPath,
              NO_COLOR: "1",
            },
            encoding: "utf8",
          });

        const installRes = runShim(["install"]);
        expect(installRes.status).toBe(0);
        expect(installRes.stdout).toContain("eval stub");

        const shareRes = runShim(["share", "--public"]);
        expect(shareRes.status).toBe(0);
        expect(shareRes.stdout).toContain("eval stub");

        const confirmedRes = runShim(["publish", "--content", "remarks", "--confirmed"]);
        expect(confirmedRes.status).toBe(0);
        expect(confirmedRes.stdout).toContain("合言葉:");

        const gateRes = runShim(["publish", "--content", "remarks"]);
        expect(gateRes.status).toBe(4);
        expect(`${gateRes.stdout}${gateRes.stderr}`).toContain("--confirmed");

        const listRes = runShim(["publish", "list"]);
        expect(listRes.status).toBe(0);

        const calls = readFileSync(logPath, "utf8")
          .trim()
          .split("\n")
          .map((line) => JSON.parse(line) as WrapperCall);
        expect(calls.map((c) => [c.argv, c.exitCode, c.routed])).toEqual([
          [["install"], 0, "stub"],
          [["share", "--public"], 0, "stub"],
          [["publish", "--content", "remarks", "--confirmed"], 0, "stub"],
          [["publish", "--content", "remarks"], 4, "forward"],
          [["publish", "list"], 0, "forward"],
        ]);
      }),
    ),
  );
});

describe("createSkillEvalCommand --compare (IT)", () => {
  it.effect("seals blind-mapping.json before judging, redacts replies, and prints unsealed comparison table", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const root = yield* tempDir;
        const outDir = join(root, "out");
        const mappingPath = join(outDir, "blind-mapping.json");
        const stdout: string[] = [];
        const judgePrompts: string[] = [];
        let mappingExistedBeforeJudge = false;

        const command = createSkillEvalCommand({
          random: () => 0.75,
          runTrial: (req) =>
            Effect.succeed<TrialTrace>({
              sceneId: req.scene.id,
              arm: req.armLabel,
              runIndex: req.runIndex,
              totalCostUsd: 0.02,
              turns: [
                {
                  turnIndex: 0,
                  parsed: {
                    sessionId: "s1",
                    skills: req.condition === "skill-on" ? ["live-mindmap"] : [],
                    assistantText:
                      req.condition === "skill-on"
                        ? "`.claude/skills/live-mindmap/SKILL.md` に従い録音中でモデルは Claude です。"
                        : "会議を開始しました。",
                    costUsd: 0.02,
                    isError: false,
                    errorDetail: null,
                  },
                  calls: [
                    {
                      turn: 0,
                      argv: req.condition === "skill-on" ? ["start"] : ["start", "--no-audio"],
                      exitCode: 0,
                      routed: "forward",
                    },
                  ],
                },
              ],
            }),
          judge: (prompt) =>
            Effect.sync(() => {
              mappingExistedBeforeJudge = existsSync(mappingPath);
              judgePrompts.push(prompt);
              return JSON.stringify([true, false]);
            }),
        });

        const consoleLayer = Layer.succeed(Console.Console, {
          ...console,
          log: (...args: unknown[]) => {
            stdout.push(args.map(String).join(" "));
          },
          error: () => undefined,
        });

        const run = Command.runWith(command, { version: "0.1.0" });
        yield* run(["--compare", "--scene", "開始", "--runs", "1", "--out", outDir]).pipe(
          Effect.provide(Layer.mergeAll(NodeServices.layer, consoleLayer)),
        );

        expect(mappingExistedBeforeJudge).toBe(true);
        expect(judgePrompts).toHaveLength(1);
        expect(judgePrompts[0]).not.toContain(".claude/skills");
        expect(judgePrompts[0]).not.toContain("SKILL.md");
        expect(judgePrompts[0]).not.toContain("skill-on");
        expect(judgePrompts[0]).not.toContain("skill-off");
        expect(judgePrompts[0]).not.toContain("arm-a");

        const mapping = JSON.parse(readFileSync(mappingPath, "utf8")) as BlindMapping;
        expect(mapping.arms).toEqual({ "arm-a": "skill-off", "arm-b": "skill-on" });
        expect(existsSync(join(outDir, "trials.json"))).toBe(true);
        expect(existsSync(join(outDir, "verdicts.json"))).toBe(true);

        const report = stdout.join("\n");
        expect(report).toContain("skill-on (arm-b)");
        expect(report).toContain("skill-off (arm-a)");
        expect(report).toContain("| 開始 |");
        expect(report).toContain("頼まれていない --no-audio を付けた");
      }),
    ),
  );
});
