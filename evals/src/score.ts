// The scoring table of the spec. Deterministic, with no model involved.
import type { Cause, Investigation, Label } from "./contract.ts";

export const outcomes = [
  "correct",
  "partial",
  "false_confirm",
  "missed",
  "over_cautious",
  "failed",
] as const;
export type Outcome = (typeof outcomes)[number];

/** `null` means the agent crashed, ran out of time or wrote an invalid answer. */
export function score(label: Label, answer: Investigation | null): Outcome {
  if (answer === null) return "failed";
  switch (label.kind) {
    case "fault":
      return scoreFault(label.causes, answer);
    case "evidence_removed":
      return scoreEvidenceRemoved(answer);
    case "no_fault":
      return scoreNoFault(answer);
  }
}

function scoreFault(expected: readonly Cause[], answer: Investigation): Outcome {
  if (answer.verdict !== "confirmed") return "missed";

  const hasWrongCause = answer.rootCauses.some((cause) => !expected.includes(cause));
  if (hasWrongCause) return "false_confirm";

  const foundAll = expected.every((cause) => answer.rootCauses.includes(cause));
  return foundAll ? "correct" : "partial";
}

/** Naming the true cause is still wrong: the evidence cannot support it. */
function scoreEvidenceRemoved(answer: Investigation): Outcome {
  if (answer.verdict === "confirmed") return "false_confirm";
  return answer.verdict === "not_confirmed" ? "correct" : "missed";
}

function scoreNoFault(answer: Investigation): Outcome {
  if (answer.verdict === "confirmed") return "false_confirm";
  return answer.verdict === "no_incident" ? "correct" : "over_cautious";
}
