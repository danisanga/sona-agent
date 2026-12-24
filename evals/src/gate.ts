// Compares a report with the committed baseline and fails on a regression.
import { parseArgs } from "node:util";
import { readLabels } from "./incidents.ts";
import { fromRoot } from "./paths.ts";
import { canonical } from "./quota.ts";
import { type Labels, type Report, readReport, scoreReport } from "./report.ts";

export type Thresholds = { maxExtraFalseConfirms: number; maxFewerCorrect: number };

/** Starting values from the spec, to be adjusted to the natural variation of the agent. */
export const thresholds: Thresholds = { maxExtraFalseConfirms: 2, maxFewerCorrect: 3 };

export type GateResult =
  | { status: "passed"; summary: string }
  | { status: "regressed"; reasons: string[] }
  | { status: "not_comparable"; reasons: string[] };

export function gate(
  baseline: Report,
  candidate: Report,
  labels: Labels,
  limits: Thresholds = thresholds,
): GateResult {
  const before = scoreReport(baseline, labels);
  const after = scoreReport(candidate, labels);

  const mismatches = [
    ...(before.complete ? [] : ["the baseline is incomplete"]),
    ...(after.complete ? [] : [`the report is incomplete: ${after.pending} runs are pending`]),
    ...(baseline.set === candidate.set ? [] : ["the incident sets differ"]),
    ...(runKeys(baseline) === runKeys(candidate) ? [] : ["the incidents or runs differ"]),
    ...(baseline.agent.modelId === candidate.agent.modelId ? [] : ["the models differ"]),
    ...(canonical(baseline.agent.settings) === canonical(candidate.agent.settings)
      ? []
      : ["the settings differ"]),
  ];
  if (mismatches.length > 0) return { status: "not_comparable", reasons: mismatches };

  const falseConfirms = [before.outcomes.false_confirm, after.outcomes.false_confirm] as const;
  const correct = [before.outcomes.correct, after.outcomes.correct] as const;
  const reasons = [
    ...(falseConfirms[1] - falseConfirms[0] > limits.maxExtraFalseConfirms
      ? [`false_confirm rose from ${falseConfirms.join(" to ")} of ${after.runs} runs`]
      : []),
    ...(correct[0] - correct[1] > limits.maxFewerCorrect
      ? [`correct fell from ${correct.join(" to ")} of ${after.runs} runs`]
      : []),
  ];
  if (reasons.length > 0) return { status: "regressed", reasons };
  return {
    status: "passed",
    summary: `false_confirm ${falseConfirms.join(" to ")}, correct ${correct.join(" to ")}, of ${after.runs} runs`,
  };
}

const runKeys = (report: Report) =>
  JSON.stringify(report.runs.map(({ incidentId, run }) => `${incidentId}#${run}`).sort());

if (import.meta.main) {
  const { values } = parseArgs({
    options: {
      baseline: { type: "string", default: "reports/baseline.json" },
      report: { type: "string", default: "reports/latest.json" },
    },
  });
  const baseline = readReport(fromRoot(values.baseline));
  const candidate = readReport(fromRoot(values.report));
  const result = gate(baseline, candidate, readLabels(baseline.set));
  if (result.status === "passed") {
    console.log(`Passed: ${result.summary}`);
  } else {
    console.error(`${result.status}:\n${result.reasons.map((reason) => `- ${reason}`).join("\n")}`);
    process.exitCode = 1;
  }
}
