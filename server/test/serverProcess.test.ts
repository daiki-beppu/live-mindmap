import { describe, expect, it } from "vitest";
import { planServerStop } from "../src/serverProcess.ts";

describe("planServerStop", () => {
  it.each([
    { stop: { outcome: "accepted", pid: 100 }, recorded: 100, recordedAlive: true, plan: { action: "terminate", pid: 100 } },
    { stop: { outcome: "accepted", pid: 100 }, recorded: 200, recordedAlive: true, plan: { action: "terminate", pid: 100 } },
    { stop: { outcome: "accepted", pid: 100 }, recorded: undefined, recordedAlive: false, plan: { action: "terminate", pid: 100 } },
    { stop: { outcome: "session" }, recorded: 100, recordedAlive: true, plan: { action: "refuse", reason: "session" } },
    { stop: { outcome: "transition" }, recorded: 100, recordedAlive: true, plan: { action: "refuse", reason: "transition" } },
    { stop: undefined, recorded: undefined, recordedAlive: false, plan: { action: "not-running", stale: undefined } },
    { stop: undefined, recorded: 200, recordedAlive: false, plan: { action: "not-running", stale: 200 } },
    { stop: undefined, recorded: 200, recordedAlive: true, plan: { action: "unresponsive", pid: 200 } },
  ] as const)("応答 $stop.outcome・記録 $recorded（生存 $recordedAlive）→ $plan.action", ({ plan, ...input }) => {
    expect(planServerStop(input)).toEqual(plan);
  });
});
