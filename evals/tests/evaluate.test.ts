import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, test } from "vitest";
import { interpretFailure } from "../src/agent-process.ts";
import {
  type Agent,
  type AgentResult,
  ConfigurationError,
  checkSameAgent,
  runPending,
} from "../src/quota.ts";
import { formatScorecard, newReport, readReport, scoreReport, writeReport } from "../src/report.ts";
import { scriptedAgent, type scriptedAgentNames } from "../src/scripted-agents.ts";
import { labels, version } from "./helpers.ts";

const directory = mkdtempSync(join(tmpdir(), "not-confirmed-"));
afterAll(() => rmSync(directory, { recursive: true }));

const start = () => newReport("dev", [...labels.keys()], 3, version, "2026-12-24T10:00:00Z");
const ignore = () => {};

describe("scripted agents", () => {
  const evaluate = async (name: (typeof scriptedAgentNames)[number]) => {
    const report = start();
    await runPending(report, scriptedAgent(name, labels), ignore);
    return scoreReport(report, labels).outcomes;
  };

  test("the label reader scores perfectly", async () => {
    expect(await evaluate("label-reader")).toMatchObject({ correct: 24, false_confirm: 0 });
  });

  test("always confirming is penalised as false confirmations", async () => {
    expect(await evaluate("always-confirm")).toMatchObject({ correct: 3, false_confirm: 21 });
  });

  test("always answering not confirmed never confirms falsely, but is rarely correct", async () => {
    expect(await evaluate("always-not-confirmed")).toMatchObject({
      correct: 6,
      false_confirm: 0,
      missed: 12,
      over_cautious: 6,
    });
  });
});

describe("free quota", () => {
  /** Answers until the quota is used up. */
  const limited = (calls: number): { agent: Agent; seen: string[] } => {
    const seen: string[] = [];
    const reader = scriptedAgent("label-reader", labels);
    return {
      seen,
      agent: async (id): Promise<AgentResult> => {
        if (seen.length === calls) return { kind: "try_later", reason: "daily quota" };
        seen.push(id);
        return reader(id);
      },
    };
  };

  test("a quota error leaves runs pending, and resuming runs only those", async () => {
    const path = join(directory, "resumed.json");
    const save = (report: ReturnType<typeof start>) => writeReport(path, report, labels);

    const first = limited(10);
    expect(await runPending(start(), first.agent, save)).toBe("daily quota");
    const interrupted = scoreReport(readReport(path), labels);
    expect(interrupted).toMatchObject({ complete: false, pending: 14 });
    expect(interrupted.outcomes).toMatchObject({ correct: 10, failed: 0 });
    expect(formatScorecard(readReport(path), interrupted)).toContain("INCOMPLETE: 14 of 24");

    const second = limited(100);
    expect(await runPending(readReport(path), second.agent, save)).toBeNull();
    expect(second.seen).toHaveLength(14);
    expect(scoreReport(readReport(path), labels)).toMatchObject({ complete: true });
  });

  test("an interrupted report covers every incident before repeating one", async () => {
    const { agent, seen } = limited(8);
    await runPending(start(), agent, ignore);
    expect(new Set(seen).size).toBe(8);
  });

  test.each([
    ["modelId", { ...version, modelId: "other" }],
    ["settings", { ...version, settings: { tool_calls: 20 } }],
    ["promptVersion", { ...version, promptVersion: "xyz" }],
  ])("refuses to resume when %s changed", (field, changed) => {
    expect(() => checkSameAgent(start(), changed)).toThrow(field);
  });

  test("resumes when nothing changed", () => {
    expect(() => checkSameAgent(start(), structuredClone(version))).not.toThrow();
  });
});

describe("agent failures", () => {
  test("invalid answers and crashes are scored as failed", async () => {
    const report = newReport("dev", ["inc-0000"], 3, version, "now");
    const results: AgentResult[] = [
      { kind: "failed", reason: "crash" },
      { kind: "answered", answer: { verdict: "maybe" } },
      {
        kind: "answered",
        answer: {
          ...(await answerFor("inc-0001")),
        },
      },
    ];
    await runPending(report, async () => results.shift() as AgentResult, ignore);
    expect(scoreReport(report, labels).outcomes.failed).toBe(3);
  });

  const answerFor = async (id: string) => {
    const result = await scriptedAgent("label-reader", labels)(id);
    return result.kind === "answered" ? (result.answer as object) : {};
  };

  test("exit codes separate quota, configuration and crashes", () => {
    const failure = (code: unknown, extra = {}) => ({
      code,
      stderr: "first\nlast line\n",
      ...extra,
    });
    expect(interpretFailure(failure(75))).toEqual({ kind: "try_later", reason: "last line" });
    expect(interpretFailure(failure(1))).toEqual({ kind: "failed", reason: "last line" });
    expect(interpretFailure(failure(null, { killed: true }))).toMatchObject({
      reason: "Timed out",
    });
    expect(() => interpretFailure(failure(78))).toThrow(ConfigurationError);
  });
});

test("scoring the same saved answers twice gives identical results", async () => {
  const path = join(directory, "twice.json");
  const report = start();
  await runPending(report, scriptedAgent("always-confirm", labels), ignore);
  writeReport(path, report, labels);
  const first = scoreReport(readReport(path), labels);
  expect(scoreReport(readReport(path), labels)).toEqual(first);
  expect(readReport(path).scorecard).toEqual(first);
});

test("the scorecard shows false confirmations beside correct answers, as counts", async () => {
  const report = start();
  await runPending(report, scriptedAgent("always-confirm", labels), ignore);
  const text = formatScorecard(report, scoreReport(report, labels));
  expect(text).toMatch(/false_confirm +21 of 24 runs\ncorrect +3 of 24 runs/);
  expect(text).not.toContain("%");
});

test("a missing label is an error, not a score", () => {
  expect(() => scoreReport(start(), new Map())).toThrow("No label");
});
