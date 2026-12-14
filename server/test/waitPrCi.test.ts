import { describe, expect, it } from "vitest";
import {
  evaluateCheckRun,
  failedJobsOf,
  formatFailureSummary,
  selectCheckRun,
  type CiJob,
  type CiRun,
} from "../scripts/wait-pr-ci.ts";

const makeRun = (overrides: Partial<CiRun> = {}): CiRun => ({
  databaseId: 1001,
  headSha: "abcdef1234567890",
  event: "pull_request",
  status: "completed",
  conclusion: "success",
  url: "https://github.com/owner/repo/actions/runs/1001",
  ...overrides,
});

describe("selectCheckRun", () => {
  it("ignores other SHAs and non-pull_request events, picking the newest matching run", () => {
    const wrongSha = makeRun({ databaseId: 1, headSha: "0000000000000000" });
    const pushEvent = makeRun({ databaseId: 2, event: "push" });
    const newestMatch = makeRun({ databaseId: 3 });
    const olderMatch = makeRun({ databaseId: 4 });

    expect(selectCheckRun([wrongSha, pushEvent, newestMatch, olderMatch], "abcdef1234567890")).toEqual(newestMatch);
    expect(selectCheckRun([wrongSha, pushEvent], "abcdef1234567890")).toBeNull();
  });
});

describe("evaluateCheckRun", () => {
  it("maps null to WaitingForRegistration", () => {
    expect(evaluateCheckRun(null)).toEqual({ _tag: "WaitingForRegistration" });
  });

  it("maps non-completed runs to InProgress", () => {
    const queued = makeRun({ status: "queued", conclusion: null });
    const running = makeRun({ status: "in_progress", conclusion: null });

    expect(evaluateCheckRun(queued)).toEqual({ _tag: "InProgress", run: queued });
    expect(evaluateCheckRun(running)).toEqual({ _tag: "InProgress", run: running });
  });

  it("maps completed success runs to Passed", () => {
    const passed = makeRun({ status: "completed", conclusion: "success" });
    expect(evaluateCheckRun(passed)).toEqual({ _tag: "Passed", run: passed });
  });

  it("maps completed non-success conclusions to Failed", () => {
    for (const conclusion of ["failure", "cancelled", "timed_out", null] as const) {
      const failed = makeRun({ status: "completed", conclusion });
      expect(evaluateCheckRun(failed)).toEqual({ _tag: "Failed", run: failed });
    }
  });
});

describe("failedJobsOf", () => {
  it("excludes success and skipped jobs and keeps failure, cancelled, and null", () => {
    const jobs: CiJob[] = [
      { name: "changes", conclusion: "success", url: "https://example.com/1" },
      { name: "helper", conclusion: "skipped", url: "https://example.com/2" },
      { name: "unit", conclusion: "failure", url: "https://example.com/3" },
      { name: "e2e", conclusion: "cancelled", url: "https://example.com/4" },
      { name: "check", conclusion: null, url: "https://example.com/5" },
    ];

    expect(failedJobsOf(jobs)).toEqual([
      { name: "unit", conclusion: "failure", url: "https://example.com/3" },
      { name: "e2e", conclusion: "cancelled", url: "https://example.com/4" },
      { name: "check", conclusion: null, url: "https://example.com/5" },
    ]);
  });
});

describe("formatFailureSummary", () => {
  it("includes PR URL, short SHA, failed jobs, and the gh run view log command", () => {
    const run = makeRun({
      databaseId: 424242,
      headSha: "d060573a5b8f86d8e5682fbcefaf439808ce95ba",
      conclusion: "failure",
      url: "https://github.com/owner/repo/actions/runs/424242",
    });
    const summary = formatFailureSummary({
      prUrl: "https://github.com/owner/repo/pull/99",
      headSha: run.headSha,
      run,
      failedJobs: [
        { name: "tests / unit", conclusion: "failure", url: "https://github.com/owner/repo/actions/runs/424242/job/1" },
        { name: "check", conclusion: null, url: "https://github.com/owner/repo/actions/runs/424242/job/2" },
      ],
    });

    expect(summary).toContain("https://github.com/owner/repo/pull/99");
    expect(summary).toContain("d060573");
    expect(summary).toContain("tests / unit");
    expect(summary).toContain("https://github.com/owner/repo/actions/runs/424242/job/1");
    expect(summary).toContain("check (unknown)");
    expect(summary).toContain("gh run view 424242 --log-failed");
  });
});
