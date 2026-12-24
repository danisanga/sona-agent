// Runs the agent over a set of incidents and prints a scorecard.
import { existsSync } from "node:fs";
import { parseArgs } from "node:util";
import { z } from "zod";
import { describeAgent, investigate } from "./agent-process.ts";
import { incidentIds, readLabels } from "./incidents.ts";
import { loadIncident } from "./load.ts";
import { fromRoot, incidentSets } from "./paths.ts";
import { checkSameAgent, runPending } from "./quota.ts";
import { formatScorecard, newReport, readReport, scoreReport, writeReport } from "./report.ts";
import { scriptedAgent, scriptedAgentNames, scriptedAgentVersion } from "./scripted-agents.ts";

const { values } = parseArgs({
  options: {
    set: { type: "string", default: "dev" },
    runs: { type: "string", default: "3" },
    out: { type: "string", default: "reports/latest.json" },
    resume: { type: "string" },
    /** Scripted agents need neither a model nor Elasticsearch. */
    agent: { type: "string" },
  },
});
const scripted = z.enum(scriptedAgentNames).optional().parse(values.agent);
const version = scripted ? scriptedAgentVersion(scripted) : await describeAgent();
const path = fromRoot(values.resume ?? values.out);

const report = values.resume
  ? readReport(path)
  : newReport(
      z.enum(incidentSets).parse(values.set),
      incidentIds(z.enum(incidentSets).parse(values.set)),
      z.coerce.number().int().min(1).parse(values.runs),
      version,
      new Date().toISOString(),
    );
if (values.resume) checkSameAgent(report, version);
else if (
  existsSync(path) &&
  !scoreReport(readReport(path), readLabels(readReport(path).set)).complete
)
  throw new Error(`${values.out} is incomplete. Continue it with --resume, or delete it.`);
if (report.runs.length === 0) throw new Error(`There are no incidents in ${report.set}`);

const labels = readLabels(report.set);
const pending = new Set(
  report.runs.filter((run) => run.status === "pending").map((run) => run.incidentId),
);
if (!scripted) for (const id of pending) await loadIncident(id);

const agent = scripted ? scriptedAgent(scripted, labels) : investigate;
const save = (current: typeof report) => writeReport(path, current, labels);
save(report);
const stopped = await runPending(
  report,
  async (id) => {
    if (!scripted) console.log(`Investigating ${id}`);
    return agent(id);
  },
  save,
);

console.log(`\n${formatScorecard(report, scoreReport(report, labels))}`);
if (stopped !== null) {
  console.log(`\nStopped: ${stopped}\nContinue with: pnpm --dir evals evaluate --resume ${path}`);
}
