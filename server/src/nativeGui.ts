import { existsSync, realpathSync } from "node:fs";
import { basename, dirname, isAbsolute, join } from "node:path";
import { Effect, Predicate, Schema, Stream } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import { DEFAULT_PORT } from "./config.ts";
import { HELPER_BUILD_COMMAND, resolveHelperPath } from "./helperPath.ts";

export class NativeGuiFailed extends Schema.TaggedError<NativeGuiFailed>()("NativeGuiFailed", { message: Schema.String }) {}

export type NativeGuiPreparation = { readonly helperPath: string };
export type NativeGuiOpenOutcome =
  | { readonly kind: "opened"; readonly pid: number }
  | { readonly kind: "alreadyOpen"; readonly pid: number };
export type NativeGuiTab = "settings" | "start";

const nativeGuiText = (tab: NativeGuiTab) => tab === "start"
  ? { label: "会議の開始画面", command: "live-mindmap start-gui", tabLabel: "「会議を始める」タブ" }
  : { label: "設定 GUI", command: "live-mindmap settings", tabLabel: "「設定」タブ" };

const withParticle = (label: string, particle: string) => `${label}${/[A-Za-z0-9]$/.test(label) ? " " : ""}${particle}`;

const codeIs = (error: unknown, code: string): boolean => Predicate.hasProperty(error, "code") && error.code === code;

export const canonicalizeSettingsConfigPath = (path: string): string => {
  try {
    return realpathSync(path);
  } catch (error) {
    if (!codeIs(error, "ENOENT")) throw error;
    const parent = dirname(path);
    if (parent === path) return path;
    return join(canonicalizeSettingsConfigPath(parent), basename(path));
  }
};

export const settingsConfigPathProblem = (cliPath: string, serverPath: string): string | undefined => {
  if (!isAbsolute(cliPath) || !isAbsolute(serverPath)) {
    return `LIVE_MINDMAP_CONFIG は絶対パスで指定してください（CLI: ${cliPath}、サーバー: ${serverPath}）。CLI とサーバーに同じ絶対パスを指定し、サーバーを起動し直してください`;
  }
  const canonicalCliPath = canonicalizeSettingsConfigPath(cliPath);
  const canonicalServerPath = canonicalizeSettingsConfigPath(serverPath);
  if (canonicalCliPath !== canonicalServerPath) {
    return `CLI とサーバーで設定ファイルが違います（CLI: ${cliPath}、サーバー: ${serverPath}）。サーバーを同じ LIVE_MINDMAP_CONFIG で起動し直してください`;
  }
  return undefined;
};

export const formatNativeGuiOutcome = (outcome: NativeGuiOpenOutcome, tab: NativeGuiTab = "settings"): string => {
  const text = nativeGuiText(tab);
  return outcome.kind === "alreadyOpen"
    ? `${withParticle(text.label, "は")}すでに開いています（pid ${outcome.pid}）。開いているウィンドウで${text.tabLabel}を使ってください。新しいウィンドウは開きませんでした`
    : `${withParticle(text.label, "を")}開きました（pid ${outcome.pid}）。このコマンドは GUI が閉じるのを待たずに終わります`;
};

type NativeGuiDeps = {
  readonly platform: string;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly exists: (path: string) => boolean;
  readonly spawner: ChildProcessSpawner.ChildProcessSpawner["Service"];
  readonly startupGrace?: Effect.Effect<void>;
};

const failed = (message: string) => new NativeGuiFailed({ message });

const readNativeGuiProcesses = Effect.fnUntraced(function* (spawner: NativeGuiDeps["spawner"]) {
  return yield* Effect.scoped(Effect.gen(function* () {
    // macOS の ps で自分のプロセスだけを対象にし、長いパスでも末尾の --port まで取得する。
    const handle = yield* spawner.spawn(ChildProcess.make("ps", ["-xwwo", "pid=,args="], { stdin: "ignore", stderr: "ignore" }));
    const [stdout, code] = yield* Effect.all([Stream.mkString(Stream.decodeText(handle.stdout)), handle.exitCode], { concurrency: "unbounded" });
    if (code !== 0) return yield* failed(`ps が終了コード ${code} で終わりました`);
    return stdout;
  })).pipe(
    Effect.mapError((error) => Schema.is(NativeGuiFailed)(error) ? error : failed(`実行中のネイティブ GUI を確認できませんでした: ${error.message}`)),
  );
});

export const nativeGuiPids = (psOutput: string, helperPath: string, port: number): ReadonlyArray<number> =>
  psOutput.split("\n").flatMap((line) => {
    const matched = /^\s*(\d+)\s+(.+)$/.exec(line);
    if (matched === null) return [];
    const commandLine = matched[2]!;
    if (!commandLine.startsWith(helperPath)) return [];
    const rest = commandLine.slice(helperPath.length);
    if (!rest.startsWith(" ")) return [];
    const args = rest.trim().split(/\s+/);
    if (args[0] !== "settings" && args[0] !== "start") return [];
    const portIndex = args.lastIndexOf("--port");
    // --port 省略時の LIVE_MINDMAP_PORT は ps では読めないため、省略形は既定ポートの GUI としてだけ扱う。
    const processPort = portIndex === -1 ? DEFAULT_PORT : Number(args[portIndex + 1]);
    return processPort === port ? [Number(matched[1])] : [];
  });

export const makeNativeGui = ({ platform, env, exists, spawner, startupGrace = Effect.void }: NativeGuiDeps): {
  readonly prepare: (tab: NativeGuiTab) => Effect.Effect<NativeGuiPreparation, NativeGuiFailed>;
  readonly open: (prepared: NativeGuiPreparation, port: number, tab: NativeGuiTab) => Effect.Effect<NativeGuiOpenOutcome, NativeGuiFailed>;
} => {
  const prepare = (tab: NativeGuiTab) => Effect.gen(function* () {
    const text = nativeGuiText(tab);
    if (platform !== "darwin") {
      return yield* failed(`${withParticle(text.label, "は")} macOS だけで使えます（現在: ${platform}）。Mac 上で ${text.command} を実行してください`);
    }
    const helper = resolveHelperPath(env, exists);
    if ("error" in helper) return yield* failed(helper.error);
    return { helperPath: helper.path };
  });

  const open = Effect.fnUntraced(function* (prepared: NativeGuiPreparation, port: number, tab: NativeGuiTab) {
    const text = nativeGuiText(tab);
    const processes = yield* readNativeGuiProcesses(spawner).pipe(
      Effect.mapError((error) => failed(`${error.message}\nこのコマンドでは${withParticle(text.label, "を")}開いていません。すでに開いているか確かめてから、必要ならもう一度実行してください`)),
    );
    const existing = nativeGuiPids(processes, prepared.helperPath, port)[0];
    if (existing !== undefined) return { kind: "alreadyOpen" as const, pid: existing };
    return yield* Effect.scoped(Effect.gen(function* () {
      const handle = yield* spawner.spawn(ChildProcess.make(prepared.helperPath, [tab, "--port", String(port)], {
        stdin: "ignore",
        stdout: "ignore",
        stderr: "ignore",
      }));
      const startup = yield* Effect.raceFirst(
        Effect.map(handle.exitStatus, (status) => ({ kind: "exited" as const, status })),
        Effect.as(startupGrace, { kind: "running" as const }),
      );
      if (startup.kind === "exited") {
        const detail = startup.status._tag === "Exited" ? `終了コード ${startup.status.code}` : `シグナル ${startup.status.signal}`;
        return yield* failed(`${withParticle(text.label, "の")}プロセスが起動直後に終わりました（${detail}）\nヘルパーをビルドし直すか、LIVE_MINDMAP_HELPER の指定を確かめてください（ビルド: ${HELPER_BUILD_COMMAND}）`);
      }
      yield* Effect.asVoid(handle.unref);
      return { kind: "opened" as const, pid: Number(handle.pid) };
    })).pipe(
      Effect.mapError((error) => Schema.is(NativeGuiFailed)(error) ? error : failed(
        `${withParticle(text.label, "を")}起動できませんでした: ${error.message}\n`
          + `ヘルパーをビルドし直すか、LIVE_MINDMAP_HELPER の指定を確かめてください（ビルド: ${HELPER_BUILD_COMMAND}）`,
      )),
    );
  });

  return { prepare, open };
};

export const makeLiveNativeGui = (spawner: ChildProcessSpawner.ChildProcessSpawner["Service"]) =>
  makeNativeGui({ platform: process.platform, env: process.env, exists: existsSync, spawner, startupGrace: Effect.sleep("500 millis") });
