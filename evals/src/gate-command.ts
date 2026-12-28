// `gate`: exits with an error when a report is worse than the baseline.
import { parseArgs } from "node:util";
import { gate } from "./gate.ts";
import { readLabels } from "./incidents.ts";
import { fromRoot } from "./paths.ts";
import { readReport } from "./report.ts";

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
