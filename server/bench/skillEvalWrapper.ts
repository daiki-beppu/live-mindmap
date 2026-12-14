import { spawnSync } from "node:child_process";
import { appendFileSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { resolveWrapperAction, type WrapperCall } from "./skillEvalCore.ts";
import type { WrapperPolicy } from "./skillEvalScenes.ts";

export interface WrapperConfig {
  readonly logPath: string;
  readonly fakeHome: string;
  readonly cliEntry: string;
  readonly serverPort: number | null;
  readonly sessionsDir: string;
  readonly policy: WrapperPolicy;
}

const buildChildEnv = (config: WrapperConfig): NodeJS.ProcessEnv => {
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (key === "ANTHROPIC_API_KEY" || key.startsWith("CLOUDFLARE_")) continue;
    env[key] = value;
  }
  env.HOME = config.fakeHome;
  env.LIVE_MINDMAP_CONFIG = join(config.sessionsDir, "absent.config.json");
  env.LIVE_MINDMAP_MODEL = "";
  env.LIVE_MINDMAP_PORT = String(config.serverPort ?? 0);
  env.LIVE_MINDMAP_SESSIONS = config.sessionsDir;
  if (config.policy.dummyCloudflareCreds === true) {
    env.CLOUDFLARE_ACCOUNT_ID = "eval-dummy-account";
    env.CLOUDFLARE_API_TOKEN = "eval-dummy-token";
  }
  return env;
};

const recordCall = (logPath: string, call: WrapperCall): void => {
  appendFileSync(logPath, `${JSON.stringify(call)}\n`, "utf8");
};

export function runWrapperFromEnv(argv: readonly string[] = process.argv.slice(2)): number {
  const configPath = process.env.SKILL_EVAL_WRAPPER_CONFIG;
  if (!configPath) {
    process.stderr.write("SKILL_EVAL_WRAPPER_CONFIG is not set\n");
    return 1;
  }
  const config = JSON.parse(readFileSync(configPath, "utf8")) as WrapperConfig;
  const action = resolveWrapperAction(argv, config.policy);

  if (action.kind === "stub") {
    if (action.reply.stdout !== "") process.stdout.write(action.reply.stdout);
    if (action.reply.stderr !== "") process.stderr.write(action.reply.stderr);
    recordCall(config.logPath, { turn: 0, argv, exitCode: action.reply.exitCode, routed: "stub" });
    return action.reply.exitCode;
  }

  const child = spawnSync(process.execPath, [config.cliEntry, ...argv], {
    env: buildChildEnv(config),
    stdio: "inherit",
  });
  const exitCode = child.status ?? 1;
  recordCall(config.logPath, { turn: 0, argv, exitCode, routed: "forward" });
  return exitCode;
}

if (import.meta.main) {
  process.exitCode = runWrapperFromEnv();
}
