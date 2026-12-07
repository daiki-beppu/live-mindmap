import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { lstat, mkdir, mkdtemp, readlink, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { NodeHttpClient, NodeServices } from "@effect/platform-node";
import { describe, expect, it } from "@effect/vitest";
import { ConfigProvider, Effect, Layer } from "effect";
import { MapCapture } from "../src/capture.ts";
import { ReviewBuild } from "../src/review.ts";
import { unusedApple } from "./fixtures/appleIntelligence.ts";
import { fakeAudioMix } from "./fixtures/audioMix.ts";
import { runCliEntry } from "./fixtures/cliEntry.ts";
import { readyManagedDeps } from "./fixtures/readyManagedDeps.ts";
import { fakeScreenJpeg } from "./fixtures/screenJpeg.ts";

const expectedSkillSource = resolve(import.meta.dirname, "../../.agents/skills/live-mindmap");
const expectedCliEntry = resolve(import.meta.dirname, "../src/cli.ts");

const temporaryDirectory = Effect.acquireRelease(
  Effect.tryPromise(() => mkdtemp(join(tmpdir(), "live-mindmap-cli-skill-"))),
  (dir) => Effect.promise(() => rm(dir, { recursive: true, force: true })),
);

const runSkillCli = Effect.fnUntraced(function* (argv: string[], home: string) {
  const layer = Layer.mergeAll(
    NodeServices.layer,
    unusedApple,
    readyManagedDeps,
    NodeHttpClient.layerUndici,
    ConfigProvider.layer(ConfigProvider.fromEnvRecord({ HOME: home, LIVE_MINDMAP_PORT: "0" })),
    Layer.succeed(MapCapture, MapCapture.of({ capture: () => Effect.void })),
    Layer.succeed(ReviewBuild, ReviewBuild.of({ build: Effect.succeed("<!doctype html><html><body></body></html>") })),
    fakeAudioMix().layer,
    fakeScreenJpeg().layer,
  );
  return yield* runCliEntry(argv, layer);
});

const skillPaths = (home: string) => ({
  agents: join(home, ".agents", "skills", "live-mindmap"),
  claude: join(home, ".claude", "skills", "live-mindmap"),
  bin: join(home, ".local", "bin", "live-mindmap"),
});

const execDirect = (file: string, args: string[], cwd: string, home: string) =>
  new Promise<{ code: number; stdout: string; stderr: string }>((resolvePromise) => {
    const pathEnv = `${dirname(process.execPath)}:${process.env.PATH ?? ""}`;
    execFile(file, args, { cwd, env: { ...process.env, HOME: home, PATH: pathEnv } }, (error, stdout, stderr) => {
      const code = error === null ? 0 : typeof error.code === "number" ? error.code : 1;
      resolvePromise({ code, stdout, stderr });
    });
  });

describe("cli skill install / uninstall", () => {
  it.live("初回 install はサーバーなしで 3 つの symlink を作り、skill の実パスを出力する", () => Effect.gen(function* () {
    const home = yield* temporaryDirectory;
    const expectedSkill = yield* Effect.tryPromise(() => realpath(expectedSkillSource));
    const expectedCli = yield* Effect.tryPromise(() => realpath(expectedCliEntry));
    const paths = skillPaths(home);

    const result = yield* runSkillCli(["skill", "install"], home);

    expect(result.code).toBe(0);
    expect(result.stderr).toBe("");
    const lines = result.stdout.trimEnd().split("\n");
    expect(lines).toEqual([
      `skill の実パス: ${expectedSkill}`,
      `作成: ${paths.agents} -> ${expectedSkill}`,
      `作成: ${paths.claude} -> ${expectedSkill}`,
      `作成: ${paths.bin} -> ${expectedCli}`,
    ]);
    expect(yield* Effect.tryPromise(() => readlink(paths.agents))).toBe(expectedSkill);
    expect(yield* Effect.tryPromise(() => readlink(paths.claude))).toBe(expectedSkill);
    expect(yield* Effect.tryPromise(() => readlink(paths.bin))).toBe(expectedCli);
  }).pipe(Effect.scoped));

  it.live("~/.claude/skills が ~/.agents/skills への symlink のときは skill リンクを 1 回だけ作る", () => Effect.gen(function* () {
    const home = yield* temporaryDirectory;
    const expectedSkill = yield* Effect.tryPromise(() => realpath(expectedSkillSource));
    const expectedCli = yield* Effect.tryPromise(() => realpath(expectedCliEntry));
    const paths = skillPaths(home);
    yield* Effect.tryPromise(async () => {
      await mkdir(join(home, ".agents", "skills"), { recursive: true });
      await mkdir(join(home, ".claude"), { recursive: true });
      await symlink(join(home, ".agents", "skills"), join(home, ".claude", "skills"));
    });

    const result = yield* runSkillCli(["skill", "install"], home);

    expect(result.code).toBe(0);
    expect(result.stderr).toBe("");
    expect(result.stdout.trimEnd().split("\n")).toEqual([
      `skill の実パス: ${expectedSkill}`,
      `作成: ${paths.agents} -> ${expectedSkill}`,
      `作成: ${paths.bin} -> ${expectedCli}`,
    ]);
    expect(yield* Effect.tryPromise(() => readlink(paths.agents))).toBe(expectedSkill);
    expect(yield* Effect.tryPromise(() => readlink(paths.claude))).toBe(expectedSkill);
  }).pipe(Effect.scoped));

  it.live("~/.claude が ~/.agents への symlink で skills/ が未作成でも skill リンクを 1 回だけ作る", () => Effect.gen(function* () {
    const home = yield* temporaryDirectory;
    const expectedSkill = yield* Effect.tryPromise(() => realpath(expectedSkillSource));
    const expectedCli = yield* Effect.tryPromise(() => realpath(expectedCliEntry));
    const paths = skillPaths(home);
    yield* Effect.tryPromise(async () => {
      await mkdir(join(home, ".agents"), { recursive: true });
      await symlink(join(home, ".agents"), join(home, ".claude"));
    });

    const result = yield* runSkillCli(["skill", "install"], home);

    expect(result.code).toBe(0);
    expect(result.stderr).toBe("");
    expect(result.stdout.trimEnd().split("\n")).toEqual([
      `skill の実パス: ${expectedSkill}`,
      `作成: ${paths.agents} -> ${expectedSkill}`,
      `作成: ${paths.bin} -> ${expectedCli}`,
    ]);
    expect(yield* Effect.tryPromise(() => readlink(paths.agents))).toBe(expectedSkill);
    expect(yield* Effect.tryPromise(() => readlink(paths.claude))).toBe(expectedSkill);
  }).pipe(Effect.scoped));

  it.live("既存の symlink と壊れた symlink を置き換え、以前のリンク先を標準出力へ出す", () => Effect.gen(function* () {
    const home = yield* temporaryDirectory;
    const expectedSkill = yield* Effect.tryPromise(() => realpath(expectedSkillSource));
    const expectedCli = yield* Effect.tryPromise(() => realpath(expectedCliEntry));
    const paths = skillPaths(home);
    const oldTargetDir = join(home, "old-skill");
    const brokenSkillTarget = join(home, "missing-skill-target");
    const brokenBinTarget = join(home, "missing-bin-target");
    yield* Effect.tryPromise(async () => {
      await mkdir(oldTargetDir, { recursive: true });
      await mkdir(dirname(paths.agents), { recursive: true });
      await mkdir(dirname(paths.claude), { recursive: true });
      await mkdir(dirname(paths.bin), { recursive: true });
      await symlink(oldTargetDir, paths.agents);
      await symlink(brokenSkillTarget, paths.claude);
      await symlink(brokenBinTarget, paths.bin);
    });

    const result = yield* runSkillCli(["skill", "install"], home);

    expect(result.code).toBe(0);
    expect(result.stderr).toBe("");
    expect(result.stdout.trimEnd().split("\n")).toEqual([
      `skill の実パス: ${expectedSkill}`,
      `置き換え: ${paths.agents} -> ${expectedSkill}（以前: ${oldTargetDir}）`,
      `置き換え: ${paths.claude} -> ${expectedSkill}（以前: ${brokenSkillTarget}）`,
      `置き換え: ${paths.bin} -> ${expectedCli}（以前: ${brokenBinTarget}）`,
    ]);
    expect(yield* Effect.tryPromise(() => readlink(paths.agents))).toBe(expectedSkill);
    expect(yield* Effect.tryPromise(() => readlink(paths.claude))).toBe(expectedSkill);
    expect(yield* Effect.tryPromise(() => readlink(paths.bin))).toBe(expectedCli);
  }).pipe(Effect.scoped));

  it.live.each([
    { slot: "agents" as const, kind: "file" as const },
    { slot: "claude" as const, kind: "dir" as const },
    { slot: "bin" as const, kind: "file" as const },
  ])("$slot に symlink 以外（$kind）があると exit 1 で何も変更しない", ({ slot, kind }) => Effect.gen(function* () {
    const home = yield* temporaryDirectory;
    const paths = skillPaths(home);
    const blockerPath = paths[slot];
    const preservedSlot = slot === "agents" ? "claude" : "agents";
    const untouchedSlot = slot === "bin" ? "claude" : "bin";
    const oldTarget = join(home, "keep-old-target");

    yield* Effect.tryPromise(async () => {
      await mkdir(dirname(blockerPath), { recursive: true });
      if (kind === "file") await writeFile(blockerPath, "keep");
      else await mkdir(blockerPath);
      await mkdir(dirname(paths[preservedSlot]), { recursive: true });
      await symlink(oldTarget, paths[preservedSlot]);
    });

    const result = yield* runSkillCli(["skill", "install"], home);

    expect(result.code).toBe(1);
    expect(result.stdout).toBe("");
    expect(result.stderr).toContain(blockerPath);
    expect(result.stderr).toContain("何も変更していません");
    expect(yield* Effect.tryPromise(() => readlink(paths[preservedSlot]))).toBe(oldTarget);
    expect(existsSync(dirname(paths[untouchedSlot]))).toBe(false);
  }).pipe(Effect.scoped));

  it.live("skill uninstall は skill の symlink だけを外し、bin を残して冪等に動く", () => Effect.gen(function* () {
    const home = yield* temporaryDirectory;
    const expectedSkill = yield* Effect.tryPromise(() => realpath(expectedSkillSource));
    const expectedCli = yield* Effect.tryPromise(() => realpath(expectedCliEntry));
    const paths = skillPaths(home);

    expect((yield* runSkillCli(["skill", "install"], home)).code).toBe(0);

    const first = yield* runSkillCli(["skill", "uninstall"], home);
    expect(first.code).toBe(0);
    expect(first.stderr).toBe("");
    expect(first.stdout.trimEnd().split("\n")).toEqual([
      `削除: ${paths.agents}（リンク先: ${expectedSkill}）`,
      `削除: ${paths.claude}（リンク先: ${expectedSkill}）`,
    ]);
    expect(existsSync(paths.agents)).toBe(false);
    expect(existsSync(paths.claude)).toBe(false);
    expect(yield* Effect.tryPromise(() => readlink(paths.bin))).toBe(expectedCli);

    const second = yield* runSkillCli(["skill", "uninstall"], home);
    expect(second.code).toBe(0);
    expect(second.stderr).toBe("");
    expect(second.stdout).toBe("削除する skill のリンクはありません\n");
    expect(yield* Effect.tryPromise(() => readlink(paths.bin))).toBe(expectedCli);
  }).pipe(Effect.scoped));

  it.live("skill uninstall は skill 配置先に symlink 以外があると exit 1 で何も変更しない", () => Effect.gen(function* () {
    const home = yield* temporaryDirectory;
    const paths = skillPaths(home);
    const oldTarget = join(home, "existing-skill-link");
    yield* Effect.tryPromise(async () => {
      await mkdir(dirname(paths.agents), { recursive: true });
      await mkdir(dirname(paths.claude), { recursive: true });
      await symlink(oldTarget, paths.agents);
      await mkdir(paths.claude);
    });

    const result = yield* runSkillCli(["skill", "uninstall"], home);

    expect(result.code).toBe(1);
    expect(result.stdout).toBe("");
    expect(result.stderr).toContain(paths.claude);
    expect(result.stderr).toContain("何も変更していません");
    expect(yield* Effect.tryPromise(() => readlink(paths.agents))).toBe(oldTarget);
    expect((yield* Effect.tryPromise(() => lstat(paths.claude))).isDirectory()).toBe(true);
  }).pipe(Effect.scoped));

  it.live("作成した ~/.local/bin/live-mindmap を別のディレクトリから直接実行して --help を表示できる", () => Effect.gen(function* () {
    const home = yield* temporaryDirectory;
    const unrelatedCwd = yield* temporaryDirectory;
    const paths = skillPaths(home);

    expect((yield* runSkillCli(["skill", "install"], home)).code).toBe(0);

    const direct = yield* Effect.tryPromise(() => execDirect(paths.bin, ["--help"], unrelatedCwd, home));

    expect(direct.code).toBe(0);
    expect(direct.stderr).toBe("");
    const nonEmptyLines = direct.stdout.split("\n").map((line) => line.trim()).filter((line) => line !== "");
    const descriptionIndex = nonEmptyLines.findIndex((line) => line === "DESCRIPTION");
    expect(descriptionIndex).toBeGreaterThanOrEqual(0);
    expect(nonEmptyLines[descriptionIndex + 1]).toContain("live-mindmap skill install");
  }).pipe(Effect.scoped));
});
