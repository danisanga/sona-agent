// Agents without a model. They prove that the scorer rewards the right behaviour.
import type { Investigation, Label } from "./contract.ts";
import type { Agent, AgentResult } from "./quota.ts";
import type { AgentVersion, Labels } from "./report.ts";

type Conclusion = Pick<Investigation, "verdict" | "rootCauses">;

const strategies = {
  "always-confirm": (): Conclusion => ({
    verdict: "confirmed",
    rootCauses: ["postgres.slow_query"],
  }),
  "always-not-confirmed": (): Conclusion => ({ verdict: "not_confirmed", rootCauses: [] }),
  "label-reader": (label: Label): Conclusion => {
    switch (label.kind) {
      case "fault":
        return { verdict: "confirmed", rootCauses: label.causes };
      case "evidence_removed":
        return { verdict: "not_confirmed", rootCauses: [] };
      case "no_fault":
        return { verdict: "no_incident", rootCauses: [] };
    }
  },
};
export type ScriptedAgentName = keyof typeof strategies;
export const scriptedAgentNames = Object.keys(strategies) as ScriptedAgentName[];

export function scriptedAgent(name: ScriptedAgentName, labels: Labels): Agent {
  return async (incidentId): Promise<AgentResult> => {
    const label = labels.get(incidentId);
    if (!label) return { kind: "failed", reason: `No label for ${incidentId}` };
    const answer = {
      schemaVersion: "1",
      incidentId,
      ...strategies[name](label),
      hypotheses: [],
      missingEvidence: "",
      queries: [],
      usage: { inputTokens: 0, outputTokens: 0, durationMs: 0 },
    };
    return { kind: "answered", answer };
  };
}

export const scriptedAgentVersion = (name: ScriptedAgentName): AgentVersion => ({
  modelId: `scripted:${name}`,
  settings: {},
  promptVersion: "none",
});
