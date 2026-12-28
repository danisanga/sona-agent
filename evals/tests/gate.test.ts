import { expect, test } from "vitest";
import type { Investigation } from "../src/contract.ts";
import { gate, thresholds } from "../src/gate.ts";
import { newReport, type Report } from "../src/report.ts";
import { answered, confirmed, labels, version } from "./helpers.ts";

/** The first `falseConfirms` runs name a wrong cause, the next `correct` are right, others miss. */
function report(falseConfirms: number, correct: number, change: Partial<Report> = {}): Report {
  const base = newReport("dev", ["inc-0000"], 24, version, "2026-12-24T10:00:00Z");
  const answer = (position: number): Investigation => {
    if (position < falseConfirms) return confirmed("payments.latency");
    if (position < falseConfirms + correct) return confirmed("postgres.slow_query");
    return answered("not_confirmed");
  };
  const runs = base.runs.map(({ incidentId, run }, position) => ({
    incidentId,
    run,
    status: "answered" as const,
    finishedAt: "2026-12-24T10:00:00Z",
    answer: { ...answer(position), incidentId },
  }));
  return { ...base, runs, ...change };
}

const baseline = report(4, 12);
const { maxExtraFalseConfirms, maxFewerCorrect } = thresholds;

test("passes exactly at both thresholds", () => {
  const candidate = report(4 + maxExtraFalseConfirms, 12 - maxFewerCorrect);
  expect(gate(baseline, candidate, labels).status).toBe("passed");
});

test("fails one false confirmation above the threshold", () => {
  const result = gate(baseline, report(4 + maxExtraFalseConfirms + 1, 12), labels);
  expect(result).toEqual({
    status: "regressed",
    reasons: [expect.stringContaining("false_confirm rose from 4 to 7")],
  });
});

test("fails one correct answer below the threshold", () => {
  const result = gate(baseline, report(4, 12 - maxFewerCorrect - 1), labels);
  expect(result).toEqual({
    status: "regressed",
    reasons: [expect.stringContaining("correct fell from 12 to 8")],
  });
});

test("passes when the agent improves", () => {
  expect(gate(baseline, report(0, 24), labels).status).toBe("passed");
});

const pendingRuns = newReport("dev", ["inc-0000"], 24, version, "now").runs;
test.each<[string, Report, string]>([
  ["incomplete reports", report(4, 12, { runs: pendingRuns }), "24 runs are pending"],
  ["another set", report(4, 12, { set: "heldout" }), "sets differ"],
  ["fewer runs", report(4, 12, { runs: baseline.runs.slice(1) }), "runs differ"],
  ["another model", report(4, 12, { agent: { ...version, modelId: "x" } }), "models differ"],
  [
    "other settings",
    report(4, 12, { agent: { ...version, settings: { tool_calls: 1 } } }),
    "settings differ",
  ],
])("refuses to compare %s", (_, candidate, reason) => {
  expect(gate(baseline, candidate, labels)).toEqual({
    status: "not_comparable",
    reasons: [expect.stringContaining(reason)],
  });
});

test("refuses an incomplete baseline", () => {
  expect(gate(report(4, 12, { runs: pendingRuns }), baseline, labels)).toMatchObject({
    reasons: ["the baseline is incomplete"],
  });
});

test("a new prompt can be compared: that is what the gate is for", () => {
  const candidate = report(4, 12, { agent: { ...version, promptVersion: "new" } });
  expect(gate(baseline, candidate, labels).status).toBe("passed");
});
