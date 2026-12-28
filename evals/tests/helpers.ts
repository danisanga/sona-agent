import type { Cause, Investigation, Label } from "../src/contract.ts";
import type { AgentVersion, Labels } from "../src/report.ts";

const base = { schemaVersion: "1", incidentId: "inc-0001" } as const;
const rest = {
  hypotheses: [],
  missingEvidence: "",
  queries: [],
  usage: { inputTokens: 10, outputTokens: 5, durationMs: 1000 },
};

export const confirmed = (...rootCauses: Cause[]): Investigation => ({
  ...base,
  ...rest,
  verdict: "confirmed",
  rootCauses,
});
export const answered = (verdict: "not_confirmed" | "no_incident"): Investigation => ({
  ...base,
  ...rest,
  verdict,
  rootCauses: [],
});

const justification = "test";
export const fault = (...causes: Cause[]): Label => ({
  ...base,
  kind: "fault",
  causes,
  justification,
});
export const removed = (trueCause: Cause): Label => ({
  ...base,
  kind: "evidence_removed",
  trueCause,
  justification,
});
export const noFault: Label = { ...base, kind: "no_fault", justification };

export const version: AgentVersion = {
  modelId: "test-model",
  settings: { tool_calls: 15 },
  promptVersion: "abc",
};

/** The same mix as each half of the real set. */
export const labels: Labels = new Map(
  [
    fault("postgres.slow_query"),
    fault("orders.connection_leak"),
    fault("orders.bad_release"),
    fault("payments.latency", "orders.bad_release"),
    removed("orders.connection_leak"),
    removed("postgres.slow_query"),
    noFault,
    noFault,
  ].map((label, position) => {
    const incidentId = `inc-000${position}`;
    return [incidentId, { ...label, incidentId }];
  }),
);
