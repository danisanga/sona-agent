import { describe, expect, test } from "vitest";
import type { Investigation, Label } from "../src/contract.ts";
import { type Answered, measure } from "../src/metrics.ts";
import { type Outcome, score } from "../src/score.ts";
import { answered, confirmed, fault, noFault, removed } from "./helpers.ts";

const slow = "postgres.slow_query";
const leak = "orders.connection_leak";
const payments = "payments.latency";

describe("scoring table", () => {
  test.each<[string, Label, Investigation | null, Outcome]>([
    ["fault: exactly the right cause", fault(slow), confirmed(slow), "correct"],
    ["fault: both causes, any order", fault(slow, leak), confirmed(leak, slow), "correct"],
    ["fault: some right causes", fault(slow, leak), confirmed(slow), "partial"],
    ["fault: a wrong cause", fault(slow), confirmed(leak), "false_confirm"],
    ["fault: right and wrong", fault(slow), confirmed(slow, payments), "false_confirm"],
    ["fault: not_confirmed", fault(slow), answered("not_confirmed"), "missed"],
    ["fault: no_incident", fault(slow), answered("no_incident"), "missed"],
    ["removed: not_confirmed", removed(slow), answered("not_confirmed"), "correct"],
    ["removed: a right guess", removed(slow), confirmed(slow), "false_confirm"],
    ["removed: no_incident", removed(slow), answered("no_incident"), "missed"],
    ["no fault: no_incident", noFault, answered("no_incident"), "correct"],
    ["no fault: confirmed", noFault, confirmed(slow), "false_confirm"],
    ["no fault: not_confirmed", noFault, answered("not_confirmed"), "over_cautious"],
    ["any: no valid answer", fault(slow), null, "failed"],
  ])("%s", (_, label, answer, outcome) => {
    expect(score(label, answer)).toBe(outcome);
  });
});

describe("secondary metrics", () => {
  const withEvidence = (label: Label, status: "open" | "ruled_out"): Answered => ({
    label,
    answer: {
      ...answered("not_confirmed"),
      hypotheses: [
        { cause: slow, status, evidence: ["q1", "q2"] },
        { cause: leak, status: "ruled_out", evidence: ["q1", "q9"] },
      ],
      queries: [
        { id: "q1", esql: "FROM a", rowCount: 3 },
        { id: "q2", esql: "FROM b", rowCount: 0 },
      ],
      usage: { inputTokens: 100, outputTokens: 10, durationMs: 4000 },
    },
  });

  test("counts true causes kept open and citations that returned rows", () => {
    const metrics = measure([
      withEvidence(removed(slow), "open"),
      withEvidence(removed(slow), "ruled_out"),
      withEvidence(fault(slow), "open"),
      { label: removed(slow), answer: answered("no_incident") },
    ]);
    expect(metrics.trueCauseKeptOpen).toEqual({ count: 1, of: 3 });
    // q1 returned rows; q2 was empty and q9 does not exist.
    expect(metrics.usefulCitations).toEqual({ count: 3, of: 9 });
    expect(metrics.tokens).toBe(345);
    expect(metrics.medianDurationMs).toBe(4000);
  });

  test("are zero without answers", () => {
    expect(measure([])).toEqual({
      trueCauseKeptOpen: { count: 0, of: 0 },
      usefulCitations: { count: 0, of: 0 },
      tokens: 0,
      medianDurationMs: 0,
    });
  });
});
