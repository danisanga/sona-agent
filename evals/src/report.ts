// A report keeps every answer, so it can be scored again at any time.
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { z } from "zod";
import { Investigation, type Label } from "./contract.ts";
import { type Metrics, measure } from "./metrics.ts";
import { type IncidentSet, incidentSets } from "./paths.ts";
import { type Outcome, outcomes, score } from "./score.ts";

/** What can change an answer. Reports are comparable only when model and settings match. */
export const AgentVersion = z.strictObject({
  modelId: z.string(),
  settings: z.record(z.string(), z.union([z.number(), z.string()])),
  promptVersion: z.string(),
});
export type AgentVersion = z.infer<typeof AgentVersion>;

const run = { incidentId: z.string(), run: z.int().min(1) };
export const Run = z.discriminatedUnion("status", [
  z.strictObject({ ...run, status: z.literal("pending") }),
  z.strictObject({
    ...run,
    status: z.literal("answered"),
    finishedAt: z.string(),
    answer: Investigation,
  }),
  z.strictObject({
    ...run,
    status: z.literal("failed"),
    finishedAt: z.string(),
    reason: z.string(),
  }),
]);
export type Run = z.infer<typeof Run>;

export const Report = z.strictObject({
  schemaVersion: z.literal("1"),
  set: z.enum(incidentSets),
  runsPerIncident: z.int().min(1),
  agent: AgentVersion,
  startedAt: z.string(),
  runs: z.array(Run),
  /** Derived from `runs` and the labels, for people reading the file. */
  scorecard: z.unknown(),
});
export type Report = z.infer<typeof Report>;

export type Labels = ReadonlyMap<string, Label>;
export type Scorecard = {
  complete: boolean;
  pending: number;
  runs: number;
  outcomes: Record<Outcome, number>;
  incidents: { incidentId: string; kind: Label["kind"]; outcomes: (Outcome | "pending")[] }[];
  metrics: Metrics;
};

export function newReport(
  set: IncidentSet,
  incidentIds: readonly string[],
  runsPerIncident: number,
  agent: AgentVersion,
  startedAt: string,
): Report {
  // One round over all incidents at a time, so an interrupted report is still balanced.
  const runs = Array.from({ length: runsPerIncident }, (_, round) =>
    incidentIds.map((incidentId): Run => ({ incidentId, run: round + 1, status: "pending" })),
  ).flat();
  return {
    schemaVersion: "1",
    set,
    runsPerIncident,
    agent,
    startedAt,
    runs,
    scorecard: null,
  };
}

function labelOf(labels: Labels, incidentId: string): Label {
  const label = labels.get(incidentId);
  if (!label) throw new Error(`No label for ${incidentId}`);
  return label;
}

export function scoreReport(report: Report, labels: Labels): Scorecard {
  const counts = Object.fromEntries(outcomes.map((name) => [name, 0])) as Record<Outcome, number>;
  const incidents = new Map<string, Scorecard["incidents"][number]>();
  for (const entry of report.runs) {
    const label = labelOf(labels, entry.incidentId);
    const outcome =
      entry.status === "pending"
        ? "pending"
        : score(label, entry.status === "answered" ? entry.answer : null);
    if (outcome !== "pending") counts[outcome] += 1;
    const incident = incidents.get(entry.incidentId) ?? {
      incidentId: entry.incidentId,
      kind: label.kind,
      outcomes: [],
    };
    incident.outcomes.push(outcome);
    incidents.set(entry.incidentId, incident);
  }
  const pending = report.runs.filter(({ status }) => status === "pending").length;
  return {
    complete: pending === 0,
    pending,
    runs: report.runs.length,
    outcomes: counts,
    incidents: [...incidents.values()],
    metrics: measure(
      report.runs.flatMap((entry) =>
        entry.status === "answered"
          ? [{ label: labelOf(labels, entry.incidentId), answer: entry.answer }]
          : [],
      ),
    ),
  };
}

export function formatScorecard(report: Report, card: Scorecard): string {
  const { outcomes: counts, metrics } = card;
  const finished = card.runs - card.pending;
  return [
    `Set: ${report.set}   Model: ${report.agent.modelId}   Prompt: ${report.agent.promptVersion}`,
    ...(card.complete ? [] : [`INCOMPLETE: ${card.pending} of ${card.runs} runs are pending`]),
    "",
    `false_confirm  ${counts.false_confirm} of ${finished} runs`,
    `correct        ${counts.correct} of ${finished} runs`,
    `partial ${counts.partial}   missed ${counts.missed}   over_cautious ${counts.over_cautious}   failed ${counts.failed}`,
    "",
    ...card.incidents.map(
      ({ incidentId, kind, outcomes: list }) =>
        `${incidentId}  ${kind.padEnd(16)}  ${list.join(", ")}`,
    ),
    "",
    `True cause kept open: ${metrics.trueCauseKeptOpen.count} of ${metrics.trueCauseKeptOpen.of} removed-evidence answers`,
    `Citations that returned rows: ${metrics.usefulCitations.count} of ${metrics.usefulCitations.of}`,
    `Tokens: ${metrics.tokens}   Median duration: ${Math.round(metrics.medianDurationMs / 1000)} s`,
  ].join("\n");
}

export function readReport(path: string): Report {
  return Report.parse(JSON.parse(readFileSync(path, "utf8")));
}

/** Writes a new file and renames it, so an interruption cannot damage saved answers. */
export function writeReport(path: string, report: Report, labels: Labels): void {
  mkdirSync(dirname(path), { recursive: true });
  const content = { ...report, scorecard: scoreReport(report, labels) };
  writeFileSync(`${path}.tmp`, `${JSON.stringify(content, null, 2)}\n`);
  renameSync(`${path}.tmp`, path);
}
