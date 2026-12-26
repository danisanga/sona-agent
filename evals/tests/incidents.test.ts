import { existsSync, readFileSync, statSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { countFieldValues } from "../src/compare-pair.ts";
import { Incident } from "../src/contract.ts";
import { readFixture } from "../src/fixture.ts";
import { incidentIds, readLabels } from "../src/incidents.ts";
import { findLeaks } from "../src/leak-check.ts";
import { incidentDirectory, incidentSets } from "../src/paths.ts";
import { toFixtureLine } from "../src/record.ts";
import { removeEvidence } from "../src/remove-evidence.ts";
import { scenarios } from "../src/scenarios.ts";

const all = incidentSets.flatMap((set) => incidentIds(set).map((id) => ({ set, id })));

describe.each(all)("$set/$id", ({ set, id }) => {
  const directory = incidentDirectory(id);
  const incidentText = readFileSync(`${directory}/incident.json`, "utf8");
  const incident = Incident.parse(JSON.parse(incidentText));
  const lines = readFixture(`${directory}/fixture.ndjson.gz`);

  test("does not reveal the answer", () => {
    expect(
      findLeaks([incidentText, ...lines.map((l) => JSON.stringify(l.doc))].join("\n")),
    ).toEqual([]);
  });

  test("is at most 5 MB, has a label and unique documents inside the window", () => {
    expect(statSync(`${directory}/fixture.ndjson.gz`).size).toBeLessThanOrEqual(5 * 1024 * 1024);
    expect(readLabels(set).get(id)?.incidentId).toBe(id);
    expect(incident.incidentId).toBe(id);
    expect(new Set(lines.map((line) => line.id)).size).toBe(lines.length);
    const times = lines.map((line) => line.doc["@timestamp"]).sort();
    expect((times[0] ?? "") >= incident.window.start).toBe(true);
    expect((times.at(-1) ?? "") <= incident.window.end).toBe(true);
  });

  const removal = scenarios.find((scenario) => scenario.id === id)?.remove;
  test.runIf(removal)("repeating the removal gives the same fixture", () => {
    const recording = readFixture(`${directory}/recording.ndjson.gz`);
    if (removal) expect(removeEvidence(removal, recording, incident.window.start)).toEqual(lines);
  });
});

describe.each([
  ["pair A", "inc-92af", "inc-0d6c"],
  ["pair B", "inc-70ca", "inc-de29"],
])("%s", (_, first, second) => {
  test("has the same field values, equally often, whichever the cause", () => {
    const [a, b] = [first, second].map((id) =>
      countFieldValues(readFixture(`${incidentDirectory(id)}/fixture.ndjson.gz`)),
    ) as [Map<string, number>, Map<string, number>];
    expect([...a.keys()].sort()).toEqual([...b.keys()].sort());
    for (const [value, count] of a) {
      // The end of the window can cut off a few requests.
      expect(Math.abs(count - (b.get(value) ?? 0)), value).toBeLessThanOrEqual(3);
    }
  });
});

test("the scenarios have the planned mix in both halves", () => {
  for (const set of ["dev", "heldout"] as const) {
    const kinds = scenarios
      .filter((scenario) => scenario.set === set)
      .map(({ label }) => (label.kind === "fault" ? `fault-${label.causes.length}` : label.kind));
    expect(kinds.sort()).toEqual([
      ...["evidence_removed", "evidence_removed"],
      ...["fault-1", "fault-1", "fault-1", "fault-2"],
      ...["no_fault", "no_fault"],
    ]);
  }
  expect(new Set(scenarios.map(({ id }) => id)).size).toBe(16);
});

test("the leak check finds planted words", () => {
  expect(findLeaks('{"body":{"text":"fault enabled"}}')).toEqual(["fault"]);
  expect(findLeaks("orders.connection_leak")).not.toEqual([]);
  expect(findLeaks("SELECT pg_sleep(2)")).not.toEqual([]);
  expect(findLeaks("at io.shop.control.Switches.value")).not.toEqual([]);
  expect(findLeaks('{"kind":"Server","name":"default"}')).toEqual([]);
});

test("recorded documents keep the evidence and drop details of the machine", () => {
  const line = toFixtureLine("traces", "a", {
    "@timestamp": "1798130642648.445625",
    name: "POST /orders",
    data_stream: { type: "traces" },
    attributes: { "http.route": "/orders", "thread.name": "http-1" },
    resource: { schema_url: "x", attributes: { "service.name": "orders" } },
  });
  expect(line.doc).toEqual({
    "@timestamp": "2026-12-24T16:44:02.648Z",
    name: "POST /orders",
    attributes: { "http.route": "/orders" },
    resource: { attributes: { "service.name": "orders" } },
  });
});

test("an unknown incident is an error", () => {
  expect(existsSync("inc-none")).toBe(false);
  expect(() => incidentDirectory("inc-none")).toThrow("Unknown incident");
});
