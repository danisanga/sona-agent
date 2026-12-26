// Records one incident: normal traffic, then the scenario's actions, exported as a fixture.
import { execFile } from "node:child_process";
import { mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs, promisify } from "node:util";
import { z } from "zod";
import { Incident, Label } from "./contract.ts";
import { elastic } from "./elastic.ts";
import { type FixtureLine, readFixture, signals, writeFixture } from "./fixture.ts";
import { findLeaks } from "./leak-check.ts";
import { fromRoot, repositoryRoot } from "./paths.ts";
import { removeEvidence } from "./remove-evidence.ts";
import { type Action, type Scenario, scenarios } from "./scenarios.ts";

const WINDOW_SECONDS = 300;
const NORMAL_VERSION = "1.8.2";
/** Metrics are sent every 10 s. */
const FLUSH_SECONDS = 15;
const WARM_UP_SECONDS = 25;
const MAX_FIXTURE_BYTES = 5 * 1024 * 1024;
const controlPorts = { orders: 9101, payments: 9102 };

const run = promisify(execFile);
async function compose(arguments_: readonly string[], env: Record<string, string> = {}) {
  await run("docker", ["compose", "--profile", "testbed", ...arguments_], {
    cwd: repositoryRoot,
    env: { ...process.env, ...env },
  });
}

async function control(method: "PUT" | "DELETE", service: "orders" | "payments", path: string) {
  const url = `http://localhost:${controlPorts[service]}/${path}`;
  const response = await fetch(url, { method });
  if (!response.ok) throw new Error(`${method} ${url}: HTTP ${response.status}`);
}

async function deployOrders(version: string) {
  const env = { ORDERS_VERSION: version };
  await compose(["up", "-d", "--no-deps", "--force-recreate", "--wait", "orders"], env);
}

async function perform(action: Action): Promise<void> {
  switch (action.do) {
    case "switch":
      return control("PUT", action.service, `${action.name}?${action.value}`);
    case "deploy":
      return deployOrders(action.version);
    case "extra_traffic":
      return compose([
        ...["run", "--rm", "-d", "--no-deps"],
        ...["-e", `RATE=${action.perSecond}`, "-e", `SECONDS=${action.seconds}`, "traffic"],
      ]);
    case "pause":
      await compose(["pause", action.service]);
      await sleep(action.milliseconds);
      return compose(["unpause", action.service]);
  }
}

/** Starts from a healthy system. Restarting also ends queries that are still blocked. */
async function reset(): Promise<void> {
  await compose(["restart", "-t", "2", "postgres"]);
  await compose(["up", "-d", "--wait", "postgres", "payments", "otel-collector"]);
  await control("DELETE", "payments", "latency");
  await deployOrders(NORMAL_VERSION);
  await compose(["up", "-d", "--no-deps", "traffic"]);
  await sleep(WARM_UP_SECONDS * 1000);
}

const Page = z.object({
  _scroll_id: z.string(),
  hits: z.object({
    hits: z.array(z.object({ _id: z.string(), _source: z.looseObject({}) })),
  }),
});

const kept = [
  ...["trace_id", "span_id", "parent_span_id", "name", "kind", "duration", "status"],
  ...["severity_text", "body", "metrics", "unit"],
];
/** Details of the recording machine that say nothing about the incident. */
const noise = /^(thread\.|network\.|client\.|user_agent\.|url\.scheme)/;

const Source = z.looseObject({
  "@timestamp": z.union([z.string(), z.number()]),
  attributes: z.record(z.string(), z.unknown()).default({}),
  resource: z.looseObject({ attributes: z.record(z.string(), z.unknown()) }),
});

export function toFixtureLine(
  signal: FixtureLine["signal"],
  id: string,
  source: unknown,
): FixtureLine {
  const document = Source.parse(source);
  const attributes = Object.entries(document.attributes).filter(([name]) => !noise.test(name));
  return {
    signal,
    id,
    doc: {
      "@timestamp": new Date(Number(document["@timestamp"])).toISOString(),
      ...Object.fromEntries(
        kept.filter((name) => name in document).map((name) => [name, document[name]]),
      ),
      attributes: Object.fromEntries(attributes),
      resource: { attributes: document.resource.attributes },
    },
  };
}

async function exportWindow(start: string, end: string): Promise<FixtureLine[]> {
  const lines: FixtureLine[] = [];
  for (const signal of signals) {
    await elastic("POST", `/${signal}-generic.otel-default/_refresh`);
    let page = Page.parse(
      await elastic("POST", `/${signal}-generic.otel-default/_search?scroll=1m`, {
        size: 5000,
        sort: ["@timestamp"],
        query: {
          bool: {
            filter: [
              { range: { "@timestamp": { gte: start, lt: end } } },
              { terms: { "resource.attributes.service.name": ["orders", "payments"] } },
            ],
          },
        },
      }),
    );
    while (page.hits.hits.length > 0) {
      for (const hit of page.hits.hits) lines.push(toFixtureLine(signal, hit._id, hit._source));
      page = Page.parse(
        await elastic("POST", "/_search/scroll", { scroll: "1m", scroll_id: page._scroll_id }),
      );
    }
    await elastic("DELETE", "/_search/scroll", { scroll_id: page._scroll_id });
  }
  return lines;
}

function writeIncident(scenario: Scenario, start: string, end: string, lines: FixtureLine[]) {
  const directory = fromRoot(`incidents/${scenario.set}/${scenario.id}`);
  const identity = { schemaVersion: "1" as const, incidentId: scenario.id };
  const incident = Incident.parse({ ...identity, alert: scenario.alert, window: { start, end } });
  const label = Label.parse({ ...identity, ...scenario.label });

  const visible = scenario.remove ? removeEvidence(scenario.remove, lines, start) : lines;
  const leaks = findLeaks(
    [incident, ...visible.map(({ doc }) => doc)].map((d) => JSON.stringify(d)).join("\n"),
  );
  if (leaks.length > 0) throw new Error(`The telemetry reveals the answer: ${leaks.join(", ")}`);

  mkdirSync(directory, { recursive: true });
  const fixture = join(directory, "fixture.ndjson.gz");
  writeFixture(fixture, visible);
  if (statSync(fixture).size > MAX_FIXTURE_BYTES) throw new Error(`${fixture} is above 5 MB`);
  // Kept so the removal can be repeated and checked. Never loaded for the agent.
  if (scenario.remove) writeFixture(join(directory, "recording.ndjson.gz"), lines);
  writeFileSync(join(directory, "incident.json"), `${JSON.stringify(incident, null, 2)}\n`);
  writeFileSync(join(directory, "label.json"), `${JSON.stringify(label, null, 2)}\n`);
  return { documents: visible.length, bytes: statSync(fixture).size };
}

async function record(scenario: Scenario): Promise<void> {
  await reset();
  const start = Date.now();
  await sleep(scenario.startsAt * 1000);
  for (const action of scenario.actions) await perform(action);
  await sleep(start + WINDOW_SECONDS * 1000 - Date.now());
  const end = Date.now();
  await sleep(FLUSH_SECONDS * 1000);

  const window = [new Date(start).toISOString(), new Date(end).toISOString()] as const;
  const written = writeIncident(scenario, ...window, await exportWindow(...window));
  console.log(`${scenario.id}: ${written.documents} documents, ${written.bytes} bytes`);
}

/** Applies the removal again to the kept recording, without the testbed. */
function repeatRemoval(scenario: Scenario): void {
  if (!scenario.remove) throw new Error(`${scenario.id} removes no evidence`);
  const directory = fromRoot(`incidents/${scenario.set}/${scenario.id}`);
  const { window } = Incident.parse(
    JSON.parse(readFileSync(join(directory, "incident.json"), "utf8")),
  );
  const lines = readFixture(join(directory, "recording.ndjson.gz"));
  const written = writeIncident(scenario, window.start, window.end, lines);
  console.log(`${scenario.id}: ${written.documents} of ${lines.length} documents remain`);
}

if (import.meta.main) {
  const { values } = parseArgs({
    options: {
      incident: { type: "string", multiple: true },
      "remove-only": { type: "boolean", default: false },
    },
  });
  if (!values.incident) throw new Error("Usage: record --incident <id> [--remove-only]");
  for (const id of values.incident) {
    const scenario = scenarios.find((candidate) => candidate.id === id);
    if (!scenario) throw new Error(`Unknown scenario ${id}`);
    if (values["remove-only"]) repeatRemoval(scenario);
    else await record(scenario);
  }
}
