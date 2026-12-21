import { describe, expect, it } from "@effect/vitest";
import { Effect, PlatformError, Result, Sink, Stream } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import { HELPER_BUILD_COMMAND } from "../src/helperPath.ts";
import { formatSettingsGuiOutcome, makeSettingsGui, settingsConfigPathProblem, settingsGuiPids } from "../src/settingsGui.ts";
import { plainArgs } from "./fixtures/fakeSpawner.ts";

const encode = (s: string) => new TextEncoder().encode(s);

const handle = (stdout: string, code: number, pid: number, unrefs: number[], running = false) =>
  Effect.succeed(
    ChildProcessSpawner.makeHandle({
      pid: ChildProcessSpawner.ProcessId(pid),
      exitCode: running ? Effect.never : Effect.succeed(ChildProcessSpawner.ExitCode(code)),
      exitStatus: running ? Effect.never : Effect.succeed({ _tag: "Exited" as const, code: ChildProcessSpawner.ExitCode(code) }),
      isRunning: Effect.succeed(running), kill: () => Effect.void,
      stdin: Sink.drain, stdout: stdout === "" ? Stream.empty : Stream.succeed(encode(stdout)),
      stderr: Stream.empty, all: Stream.empty,
      getInputFd: () => Sink.drain, getOutputFd: () => Stream.empty,
      unref: Effect.sync(() => {
        unrefs.push(pid);
        return Effect.void;
      }),
    }),
  );

function scriptSpawner(behavior: (command: ChildProcess.StandardCommand, unrefs: number[]) => ReturnType<typeof handle> | Effect.Effect<never, PlatformError.PlatformError>) {
  const commands: string[][] = [];
  const unrefs: number[] = [];
  const spawner = ChildProcessSpawner.make((command) => {
    if (!ChildProcess.isStandardCommand(command)) return Effect.die("単一のコマンドで実行する");
    commands.push([command.command, ...plainArgs(command)]);
    return behavior(command, unrefs);
  });
  return { commands, unrefs, spawner };
}

const helperPath = "/tmp/live-mindmap-helper";
const guiWith = (spawner: ChildProcessSpawner.ChildProcessSpawner["Service"], env: Readonly<Record<string, string | undefined>> = { LIVE_MINDMAP_HELPER: helperPath }) =>
  makeSettingsGui({ platform: "darwin", env, exists: () => false, spawner });


describe("settingsConfigPathProblem", () => {
  it("同じ絶対パスは通し、食い違いは両方のパスと起動し直しを示す", () => {
    expect(settingsConfigPathProblem("/tmp/a/config.json", "/tmp/a/config.json")).toBeUndefined();
    const mismatch = settingsConfigPathProblem("/tmp/a/config.json", "/tmp/b/config.json");
    expect(mismatch).toContain("/tmp/a/config.json");
    expect(mismatch).toContain("/tmp/b/config.json");
    expect(mismatch).toContain("起動し直してください");
  });

  it("どちらかが相対パスなら symlink や cwd と解釈が変わらないよう絶対パスを要求する", () => {
    for (const problem of [
      settingsConfigPathProblem("config.json", "/tmp/server/config.json"),
      settingsConfigPathProblem("/tmp/cli/config.json", "config.json"),
    ]) {
      expect(problem).toContain("絶対パスで指定してください");
      expect(problem).toContain("同じ絶対パス");
    }
  });
});

describe("formatSettingsGuiOutcome", () => {
  it("開いた報告は GUI が閉じるのを待たないこと、二重起動時は新しいウィンドウを開かなかったことを示す", () => {
    expect(formatSettingsGuiOutcome({ kind: "opened", pid: 10 })).toContain("待たずに終わります");
    expect(formatSettingsGuiOutcome({ kind: "alreadyOpen", pid: 11 })).toContain("新しいウィンドウは開きませんでした");
  });
});

describe("settingsGuiPids", () => {
  it("helper と同じく最後に指定された --port だけで判定する", () => {
    const output = `101 ${helperPath} settings --port 4319 --port 5555`;
    expect(settingsGuiPids(output, helperPath, 4319)).toEqual([]);
    expect(settingsGuiPids(output, helperPath, 5555)).toEqual([101]);
  });

  it("settings・start サブコマンドの GUI を見つけ、run・接頭辞が同じ別ファイルは除外する", () => {
    const output = [
      `101 ${helperPath} settings --port 4319`,
      `102 ${helperPath} start --port 4319`,
      `103 ${helperPath} run --app us.zoom.xos`,
      `104 ${helperPath}-other settings`,
      `105 /usr/bin/pgrep helper settings`,
    ].join("\n");
    expect(settingsGuiPids(output, helperPath, 4319)).toEqual([101, 102]);
  });

  it("ポートが違う settings は既存画面とみなさず、ポート省略では実際のポートを確かめられないので再利用しない", () => {
    const output = [
      `101 ${helperPath} settings --port 4319`,
      `102 ${helperPath} settings --port 5555`,
      `103 ${helperPath} settings`,
    ].join("\n");
    expect(settingsGuiPids(output, helperPath, 4319)).toEqual([101]);
    expect(settingsGuiPids(output, helperPath, 5555)).toEqual([102]);
  });
});

describe("makeSettingsGui.prepare", () => {
  it.effect("macOS 以外では helper の有無より先に、Mac 上で実行する診断を返す", () => Effect.gen(function* () {
    const { spawner } = scriptSpawner(() => Effect.die("process scan は呼ばない"));
    const gui = makeSettingsGui({ platform: "linux", env: {}, exists: () => false, spawner });
    const result = yield* Effect.result(gui.prepare);
    expect(Result.isFailure(result)).toBe(true);
    if (Result.isFailure(result)) {
      expect(result.failure.message).toContain("macOS だけ");
      expect(result.failure.message).toContain("Mac 上で live-mindmap settings");
    }
  }));

  it.effect("既定の helper が無ければビルドのコマンドを出し、LIVE_MINDMAP_HELPER は存在確認なしで使う", () => Effect.gen(function* () {
    const { spawner } = scriptSpawner(() => Effect.die("process scan は呼ばない"));
    const missing = makeSettingsGui({ platform: "darwin", env: {}, exists: () => false, spawner });
    const failure = yield* Effect.result(missing.prepare);
    expect(Result.isFailure(failure)).toBe(true);
    if (Result.isFailure(failure)) expect(failure.failure.message).toContain(HELPER_BUILD_COMMAND);

    const overridden = guiWith(spawner);
    expect(yield* overridden.prepare).toEqual({ helperPath });
  }));
});

describe("makeSettingsGui.open", () => {
  it.effect("既存の GUI がなければ helper に settings とポートを渡し、unref して開いた pid を返す", () => Effect.gen(function* () {
    const ps = `200 ${helperPath} run --app us.zoom.xos\n`;
    const fake = scriptSpawner((command, unrefs) => command.command === "ps" ? handle(ps, 0, 10, unrefs) : handle("", 0, 4321, unrefs, true));
    const gui = guiWith(fake.spawner);
    const outcome = yield* gui.open({ helperPath }, 44321);
    expect(outcome).toEqual({ kind: "opened", pid: 4321 });
    expect(fake.commands).toEqual([
      ["ps", "-xwwo", "pid=,args="],
      [helperPath, "settings", "--port", "44321"],
    ]);
    expect(fake.unrefs).toEqual([4321]);
  }));

  it.effect("既存の GUI があれば起動せず、開いている pid を返す", () => Effect.gen(function* () {
    const ps = `777 ${helperPath} settings --port 4319\n`;
    const fake = scriptSpawner((command, unrefs) => handle(ps, 0, 10, unrefs));
    const gui = guiWith(fake.spawner);
    expect(yield* gui.open({ helperPath }, 4319)).toEqual({ kind: "alreadyOpen", pid: 777 });
    expect(fake.commands).toEqual([["ps", "-xwwo", "pid=,args="]]);
  }));

  it.effect("helper が起動直後に終わるときは開いたことにせず終了コードを診断する", () => Effect.gen(function* () {
    const fake = scriptSpawner((command, unrefs) => command.command === "ps" ? handle("", 0, 10, unrefs) : handle("", 2, 4322, unrefs));
    const gui = guiWith(fake.spawner);
    const result = yield* Effect.result(gui.open({ helperPath }, 4319));
    expect(Result.isFailure(result)).toBe(true);
    if (Result.isFailure(result)) {
      expect(result.failure.message).toContain("起動直後に終わりました");
      expect(result.failure.message).toContain("終了コード 2");
      expect(result.failure.message).toContain(HELPER_BUILD_COMMAND);
    }
    expect(fake.unrefs).toEqual([]);
  }));

  it.effect("helper の起動に失敗すると、ビルドし直しと LIVE_MINDMAP_HELPER の確認を促す", () => Effect.gen(function* () {
    const fake = scriptSpawner((command, unrefs) => command.command === "ps"
      ? handle("", 0, 10, unrefs)
      : Effect.fail(PlatformError.systemError({ _tag: "NotFound", module: "ChildProcessSpawner", method: "spawn" })));
    const gui = guiWith(fake.spawner);
    const result = yield* Effect.result(gui.open({ helperPath }, 4319));
    expect(Result.isFailure(result)).toBe(true);
    if (Result.isFailure(result)) {
      expect(result.failure.message).toContain("設定 GUI を起動できませんでした");
      expect(result.failure.message).toContain(HELPER_BUILD_COMMAND);
      expect(result.failure.message).toContain("LIVE_MINDMAP_HELPER");
    }
  }));

  it.effect("ps が失敗しても起動せず、終了コードを診断へ残す", () => Effect.gen(function* () {
    const fake = scriptSpawner((command, unrefs) => handle("ps failed", 1, 10, unrefs));
    const gui = guiWith(fake.spawner);
    const result = yield* Effect.result(gui.open({ helperPath }, 4319));
    expect(Result.isFailure(result)).toBe(true);
    if (Result.isFailure(result)) {
      expect(result.failure.message).toContain("ps が終了コード 1 で終わりました");
      expect(result.failure.message).toContain("このコマンドでは設定 GUI を開いていません");
    }
    expect(fake.commands).toEqual([["ps", "-xwwo", "pid=,args="]]);
  }));

  it.effect("実行中の GUI を確認できなければ、起動せず診断する", () => Effect.gen(function* () {
    const fake = scriptSpawner(() => Effect.fail(PlatformError.systemError({ _tag: "NotFound", module: "ChildProcessSpawner", method: "spawn" })));
    const gui = guiWith(fake.spawner);
    const result = yield* Effect.result(gui.open({ helperPath }, 4319));
    expect(Result.isFailure(result)).toBe(true);
    if (Result.isFailure(result)) {
      expect(result.failure.message).toContain("実行中の設定 GUI を確認できませんでした");
      expect(result.failure.message).toContain("このコマンドでは設定 GUI を開いていません");
    }
    expect(fake.commands).toEqual([["ps", "-xwwo", "pid=,args="]]);
  }));
});
