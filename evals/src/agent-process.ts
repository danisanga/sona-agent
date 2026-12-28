// Runs the Python agent as a separate process. The two sides share only files.
import { execFile } from "node:child_process";
import { mkdirSync, readFileSync, rmSync } from "node:fs";
import { promisify } from "node:util";
import { fromRoot, repositoryRoot } from "./paths.ts";
import { type AgentResult, ConfigurationError } from "./quota.ts";
import { AgentVersion } from "./report.ts";

const run = promisify(execFile);
const command = ["run", "--project", "agent", "investigate"];

// See EXIT_TRY_LATER and EXIT_CONFIGURATION in the agent's cli.py.
const TRY_LATER = 75;
const CONFIGURATION = 78;
// Far above the agent's own limit of 5 minutes, because waiting for the quota is not counted there.
const TIMEOUT_MS = 30 * 60_000;

function options() {
  // The administrator's password stays with the evaluator.
  const { ELASTIC_PASSWORD: _, KIBANA_PASSWORD: __, ...env } = process.env;
  return { cwd: repositoryRoot, env, timeout: TIMEOUT_MS, maxBuffer: 10 * 1024 * 1024 };
}

export async function describeAgent(): Promise<AgentVersion> {
  const { stdout } = await run("uv", [...command, "--describe"], options());
  return AgentVersion.parse(JSON.parse(stdout));
}

export async function investigate(incidentId: string): Promise<AgentResult> {
  const out = fromRoot(`out/answers/${incidentId}.json`);
  mkdirSync(fromRoot("out/answers"), { recursive: true });
  // An answer from an earlier run must not be taken for this one.
  rmSync(out, { force: true });
  try {
    await run("uv", [...command, "--incident", incidentId, "--out", out], options());
    return { kind: "answered", answer: JSON.parse(readFileSync(out, "utf8")) as unknown };
  } catch (error) {
    return interpretFailure(error);
  }
}

export function interpretFailure(error: unknown): AgentResult {
  const { code, stderr, killed } = error as { code?: unknown; stderr?: string; killed?: boolean };
  const reason = (stderr ?? String(error)).trim().split("\n").at(-1) ?? "";
  if (code === TRY_LATER) return { kind: "try_later", reason };
  if (code === CONFIGURATION || code === "ENOENT") throw new ConfigurationError(reason);
  return { kind: "failed", reason: killed ? "Timed out" : reason };
}
