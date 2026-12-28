// Runs what is still pending, and stops cleanly when the free quota is used up.
import { Investigation } from "./contract.ts";
import type { AgentVersion, Report, Run } from "./report.ts";

export type AgentResult =
  | { kind: "answered"; answer: unknown }
  | { kind: "failed"; reason: string }
  | { kind: "try_later"; reason: string };

export type Agent = (incidentId: string) => Promise<AgentResult>;

/** Every run would fail in the same way, so nothing should be scored. */
export class ConfigurationError extends Error {}

export function checkSameAgent(report: Report, current: AgentVersion): void {
  for (const field of ["modelId", "settings", "promptVersion"] as const) {
    if (canonical(report.agent[field]) !== canonical(current[field])) {
      throw new Error(`Cannot resume: ${field} changed since the report was started`);
    }
  }
}

export function canonical(value: AgentVersion[keyof AgentVersion]): string {
  return typeof value === "string" ? value : JSON.stringify(Object.entries(value).sort());
}

/** Returns why it stopped early, or `null` when every run is finished. */
export async function runPending(
  report: Report,
  agent: Agent,
  save: (report: Report) => void,
  now: () => string = () => new Date().toISOString(),
): Promise<string | null> {
  for (const [position, entry] of report.runs.entries()) {
    if (entry.status !== "pending") continue;
    const result = await agent(entry.incidentId);
    if (result.kind === "try_later") return result.reason;
    report.runs[position] = finish(entry, result, now());
    save(report);
  }
  return null;
}

function finish(
  { incidentId, run }: Run,
  result: Exclude<AgentResult, { kind: "try_later" }>,
  finishedAt: string,
): Run {
  const failed = (reason: string): Run => ({
    incidentId,
    run,
    status: "failed",
    finishedAt,
    reason,
  });
  if (result.kind === "failed") return failed(result.reason);
  const parsed = Investigation.safeParse(result.answer);
  if (!parsed.success) return failed(`Invalid answer: ${parsed.error.message}`);
  if (parsed.data.incidentId !== incidentId) return failed("The answer is for another incident");
  return { incidentId, run, status: "answered", finishedAt, answer: parsed.data };
}
