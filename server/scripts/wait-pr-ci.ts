import { execFileSync, spawnSync } from "node:child_process";
import { parseArgs } from "node:util";

export type CiRun = {
  readonly databaseId: number;
  readonly headSha: string;
  readonly event: string;
  readonly status: string;
  readonly conclusion: string | null;
  readonly url: string;
};

export type CiJob = {
  readonly name: string;
  readonly conclusion: string | null;
  readonly url: string;
};

export type CiWaitState =
  | { readonly _tag: "WaitingForRegistration" }
  | { readonly _tag: "InProgress"; readonly run: CiRun }
  | { readonly _tag: "Passed"; readonly run: CiRun }
  | { readonly _tag: "Failed"; readonly run: CiRun };

type PrInfo = {
  readonly number: number;
  readonly headRefOid: string;
  readonly url: string;
};

type CiRunWithJobs = CiRun & {
  readonly jobs: ReadonlyArray<CiJob>;
};

type CliOptions =
  | { readonly _tag: "Help" }
  | { readonly _tag: "Error"; readonly message: string }
  | { readonly _tag: "Run"; readonly pr: string | undefined; readonly timeout: number; readonly interval: number };

const DEFAULT_TIMEOUT_SECONDS = 120;
const DEFAULT_INTERVAL_SECONDS = 5;
const WORKFLOW_FILE = "check.yml";
const USAGE = "Usage: pnpm ci:wait [pr] [--timeout <seconds>] [--interval <seconds>]";

export const selectCheckRun = (runs: ReadonlyArray<CiRun>, headSha: string): CiRun | null =>
  runs.find((run) => run.headSha === headSha && run.event === "pull_request") ?? null;

export const evaluateCheckRun = (run: CiRun | null): CiWaitState => {
  if (run === null) return { _tag: "WaitingForRegistration" };
  if (run.status !== "completed") return { _tag: "InProgress", run };
  if (run.conclusion === "success") return { _tag: "Passed", run };
  return { _tag: "Failed", run };
};

export const failedJobsOf = (jobs: ReadonlyArray<CiJob>): CiJob[] =>
  jobs.filter((job) => job.conclusion !== "success" && job.conclusion !== "skipped");

export const formatFailureSummary = (input: {
  readonly prUrl: string;
  readonly headSha: string;
  readonly run: CiRun;
  readonly failedJobs: ReadonlyArray<CiJob>;
}): string => {
  const shortSha = input.headSha.slice(0, 7);
  const conclusion = input.run.conclusion ?? "unknown";
  const lines = [
    `PR check failed (${shortSha}, conclusion=${conclusion}): ${input.run.url}`,
    `PR: ${input.prUrl}`,
  ];
  for (const job of input.failedJobs) {
    lines.push(`- ${job.name} (${job.conclusion ?? "unknown"}): ${job.url}`);
  }
  lines.push(`Logs: gh run view ${input.run.databaseId} --log-failed`);
  return lines.join("\n");
};

const parsePositiveSeconds = (raw: string | undefined, fallback: number, name: string): number | string => {
  if (raw === undefined) return fallback;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    return `--${name} must be a positive number (got "${raw}")`;
  }
  return parsed;
};

const parseCliOptions = (argv: ReadonlyArray<string>): CliOptions => {
  let values: { timeout?: string; interval?: string; help?: boolean };
  let positionals: string[];
  try {
    ({ values, positionals } = parseArgs({
      args: [...argv],
      allowPositionals: true,
      options: {
        timeout: { type: "string" },
        interval: { type: "string" },
        help: { type: "boolean", short: "h" },
      },
    }));
  } catch (error) {
    return { _tag: "Error", message: error instanceof Error ? error.message : String(error) };
  }

  if (values.help) return { _tag: "Help" };
  if (positionals.length > 1) return { _tag: "Error", message: `Expected at most one PR argument, got ${positionals.length}` };

  const timeout = parsePositiveSeconds(values.timeout, DEFAULT_TIMEOUT_SECONDS, "timeout");
  if (typeof timeout === "string") return { _tag: "Error", message: timeout };

  const interval = parsePositiveSeconds(values.interval, DEFAULT_INTERVAL_SECONDS, "interval");
  if (typeof interval === "string") return { _tag: "Error", message: interval };

  return { _tag: "Run", pr: positionals[0], timeout, interval };
};

const runGhJson = <T>(args: ReadonlyArray<string>): T => {
  const stdout = execFileSync("gh", args, { encoding: "utf8" });
  return JSON.parse(stdout) as T;
};

const viewPr = (pr: string | undefined): PrInfo =>
  runGhJson<PrInfo>(
    pr === undefined
      ? ["pr", "view", "--json", "number,headRefOid,url"]
      : ["pr", "view", pr, "--json", "number,headRefOid,url"],
  );

const listCheckRuns = (headSha: string): CiRun[] =>
  runGhJson<CiRun[]>([
    "run",
    "list",
    "--workflow",
    WORKFLOW_FILE,
    "--commit",
    headSha,
    "--event",
    "pull_request",
    "--json",
    "databaseId,headSha,event,status,conclusion,url",
  ]);

const viewRunWithJobs = (databaseId: number): CiRunWithJobs =>
  runGhJson<CiRunWithJobs>([
    "run",
    "view",
    String(databaseId),
    "--json",
    "databaseId,headSha,event,status,conclusion,url,jobs",
  ]);

const sleepMs = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

const waitForRegistration = async (headSha: string, timeoutSeconds: number, intervalSeconds: number): Promise<CiRun | null> => {
  const deadline = Date.now() + timeoutSeconds * 1000;
  for (;;) {
    const run = selectCheckRun(listCheckRuns(headSha), headSha);
    if (run !== null) return run;
    if (Date.now() >= deadline) return null;
    await sleepMs(intervalSeconds * 1000);
  }
};

const main = async (argv: ReadonlyArray<string>): Promise<void> => {
  const options = parseCliOptions(argv);
  if (options._tag === "Help") {
    console.log(USAGE);
    return;
  }
  if (options._tag === "Error") {
    console.error(`${options.message}\n${USAGE}`);
    process.exitCode = 1;
    return;
  }

  const pr = viewPr(options.pr);
  const shortSha = pr.headRefOid.slice(0, 7);
  const registered = await waitForRegistration(pr.headRefOid, options.timeout, options.interval);
  let state = evaluateCheckRun(registered);

  if (state._tag === "WaitingForRegistration") {
    console.error(`Timed out after ${options.timeout}s waiting for ${WORKFLOW_FILE} pull_request run on ${shortSha} (${pr.url})`);
    process.exitCode = 1;
    return;
  }

  let jobs: ReadonlyArray<CiJob> | null = null;
  if (state._tag === "InProgress") {
    spawnSync("gh", ["run", "watch", String(state.run.databaseId), "--interval", String(options.interval)], {
      stdio: "inherit",
    });
    const viewed = viewRunWithJobs(state.run.databaseId);
    jobs = viewed.jobs;
    state = evaluateCheckRun(viewed);
  }

  if (state._tag === "Passed") {
    console.log(`PR #${pr.number} check passed (${shortSha}): ${state.run.url}`);
    return;
  }

  if (state._tag !== "Failed") {
    const status = state._tag === "InProgress" ? `${state.run.status}: ${state.run.url}` : `unregistered: ${pr.url}`;
    console.error(`PR #${pr.number} check did not complete (${status})`);
    process.exitCode = 1;
    return;
  }

  const finalJobs = jobs ?? viewRunWithJobs(state.run.databaseId).jobs;
  console.error(
    formatFailureSummary({
      prUrl: pr.url,
      headSha: pr.headRefOid,
      run: state.run,
      failedJobs: failedJobsOf(finalJobs),
    }),
  );
  process.exitCode = 1;
};

if (import.meta.main) {
  try {
    await main(process.argv.slice(2));
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
