import { readdirSync, readFileSync } from "node:fs";
import { afterAll, beforeAll, expect, test } from "vitest";
import { z } from "zod";
import { elastic } from "../src/elastic.ts";
import { readFixture } from "../src/fixture.ts";
import { deleteIndices, loadIncident, sessionDirectory } from "../src/load.ts";
import { incidentDirectory } from "../src/paths.ts";

const incidentId = "inc-a41c";
const index = "incident-a41c-*";
const fixture = readFixture(`${incidentDirectory(incidentId)}/fixture.ndjson.gz`);

const Hits = z.object({
  hits: z.object({
    total: z.object({ value: z.number() }),
    hits: z.array(z.object({ _id: z.string(), _source: z.unknown() })),
  }),
});
const search = async () =>
  Hits.parse(
    await elastic("POST", `/${index}/_search`, {
      size: 10_000,
      track_total_hits: true,
      sort: ["_index", "@timestamp", { span_id: { unmapped_type: "keyword" } }],
    }),
  ).hits;

beforeAll(() => loadIncident(incidentId));
afterAll(() => deleteIndices(incidentId));

test("loading twice gives the same documents", async () => {
  const first = await search();
  await loadIncident(incidentId);
  const second = await search();

  expect(first.total.value).toBe(fixture.length);
  expect(second.total.value).toBe(fixture.length);
  const byId = (hits: typeof first) => new Map(hits.hits.map((hit) => [hit._id, hit._source]));
  expect(byId(second)).toEqual(byId(first));
});

test("documents and their timestamps are unchanged", async () => {
  const loaded = new Map((await search()).hits.map((hit) => [hit._id, hit._source]));
  for (const line of fixture) expect(loaded.get(line.id)).toEqual(line.doc);
});

test("the label is never loaded or handed to the agent", async () => {
  const session = sessionDirectory(incidentId);
  expect(readdirSync(session).sort()).toEqual(["api-key", "incident.json"]);

  const visible = readFileSync(`${session}/incident.json`, "utf8") + JSON.stringify(await search());
  expect(visible).not.toMatch(/postgres\.slow_query|justification|causes/);
});

test("queries can use short attribute names", async () => {
  const response = z.object({ values: z.array(z.array(z.unknown())) }).parse(
    await elastic("POST", "/_query", {
      query: `FROM incident-a41c-traces | STATS n = COUNT(*) BY service.name | SORT service.name`,
    }),
  );
  expect(response.values).toEqual([
    [900, "orders"],
    [300, "payments"],
  ]);
});
