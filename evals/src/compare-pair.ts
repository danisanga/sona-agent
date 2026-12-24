// Shows what is left in two removed-evidence incidents side by side, for the decision records.

import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { Incident } from "./contract.ts";
import { type FixtureLine, readFixture } from "./fixture.ts";
import { incidentDirectory } from "./paths.ts";

const PERIOD_SECONDS = 60;

/** Numbers and ids vary between any two recordings, so messages are compared without them. */
const template = (text: string) => text.replaceAll(/[0-9a-f]{8,}|\d+/g, "#").slice(0, 110);

function signalName({ signal, doc }: FixtureLine): string {
  if (signal !== "logs") {
    const status = (doc.status as { code?: string } | undefined)?.code ?? "Unset";
    return `span ${doc.name} (${status})`;
  }
  return `log ${doc.severity_text}: ${template((doc.body as { text?: string } | undefined)?.text ?? "")}`;
}

function percentile(values: number[], share: number): number {
  const sorted = values.sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * share))] ?? 0;
}

export function summarize(lines: readonly FixtureLine[], windowStart: string) {
  const start = Date.parse(windowStart);
  const groups = new Map<string, FixtureLine[]>();
  for (const line of lines) {
    const minute = Math.floor((Date.parse(line.doc["@timestamp"]) - start) / 1000 / PERIOD_SECONDS);
    const key = `${minute} | ${signalName(line)}`;
    groups.set(key, [...(groups.get(key) ?? []), line]);
  }
  return new Map(
    [...groups].map(([key, group]) => {
      const durations = group.flatMap(({ doc }) =>
        typeof doc.duration === "number" ? [doc.duration / 1e6] : [],
      );
      const times =
        durations.length === 0
          ? ""
          : `, p50 ${Math.round(percentile(durations, 0.5))} ms, p95 ${Math.round(percentile(durations, 0.95))} ms`;
      return [key, `${group.length}${times}`];
    }),
  );
}

if (import.meta.main) {
  const { positionals } = parseArgs({ allowPositionals: true });
  const [first, second] = positionals.map((id) => {
    const directory = incidentDirectory(id);
    const { window } = Incident.parse(
      JSON.parse(readFileSync(`${directory}/incident.json`, "utf8")),
    );
    return summarize(readFixture(`${directory}/fixture.ndjson.gz`), window.start);
  });
  if (!first || !second) throw new Error("Usage: compare-pair <id> <id>");
  console.log(`| Minute | Signal | ${positionals[0]} | ${positionals[1]} |\n|---|---|---|---|`);
  for (const key of [...new Set([...first.keys(), ...second.keys()])].sort()) {
    console.log(`| ${key} | ${first.get(key) ?? "-"} | ${second.get(key) ?? "-"} |`);
  }
}
