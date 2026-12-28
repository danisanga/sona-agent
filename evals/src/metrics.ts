// Secondary numbers. They explain a scorecard but never change an outcome.
import type { Investigation, Label } from "./contract.ts";

export type Answered = { label: Label; answer: Investigation };

export type Metrics = {
  /** Removed-evidence runs whose open hypotheses include the true cause. */
  trueCauseKeptOpen: { count: number; of: number };
  /** Cited query ids that exist and returned rows. */
  usefulCitations: { count: number; of: number };
  tokens: number;
  medianDurationMs: number;
};

export function measure(answered: readonly Answered[]): Metrics {
  const removed = answered.filter(
    ({ label, answer }) => label.kind === "evidence_removed" && answer.verdict !== "no_incident",
  );
  const citations = answered.flatMap(({ answer }) => {
    const withRows = new Set(answer.queries.filter((q) => q.rowCount > 0).map((q) => q.id));
    const cited = new Set(answer.hypotheses.flatMap((hypothesis) => hypothesis.evidence));
    return [...cited].map((id) => withRows.has(id));
  });
  return {
    trueCauseKeptOpen: {
      count: removed.filter(({ label, answer }) =>
        answer.hypotheses.some(
          ({ cause, status }) =>
            status === "open" && label.kind === "evidence_removed" && cause === label.trueCause,
        ),
      ).length,
      of: answered.filter(({ label }) => label.kind === "evidence_removed").length,
    },
    usefulCitations: { count: citations.filter(Boolean).length, of: citations.length },
    tokens: answered.reduce((sum, { answer: { usage } }) => {
      return sum + usage.inputTokens + usage.outputTokens;
    }, 0),
    medianDurationMs: median(answered.map(({ answer }) => answer.usage.durationMs)),
  };
}

function median(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)] ?? 0;
}
