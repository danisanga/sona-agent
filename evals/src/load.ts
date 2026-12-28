// Puts one incident into Elasticsearch and prepares what the agent may see.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { z } from "zod";
import { Incident } from "./contract.ts";
import { elastic } from "./elastic.ts";
import { type FixtureLine, readFixture, signals } from "./fixture.ts";
import { fromRoot, incidentDirectory } from "./paths.ts";

const BULK_SIZE = 2000;

export const indexPrefix = (incidentId: string) => `incident-${incidentId.replace(/^inc-/, "")}-`;

// Ordinary indices, because time-series data streams reject old timestamps.
// `passthrough` lets queries write `service.name` for `resource.attributes.service.name`.
const passthrough = (priority: number) => ({ type: "passthrough", priority, dynamic: true });
const mappings = {
  dynamic_templates: [
    {
      strings: { match_mapping_type: "string", mapping: { type: "keyword", ignore_above: 8191 } },
    },
  ],
  date_detection: false,
  properties: {
    "@timestamp": { type: "date" },
    trace_id: { type: "keyword" },
    span_id: { type: "keyword" },
    parent_span_id: { type: "keyword" },
    name: { type: "keyword" },
    duration: { type: "long" },
    attributes: passthrough(20),
    resource: { properties: { attributes: passthrough(10) } },
  },
};

const BulkResponse = z.object({
  items: z.array(z.object({ index: z.object({ error: z.unknown().optional() }) })),
});
const ApiKey = z.object({ encoded: z.string() });

export async function deleteIndices(incidentId: string): Promise<void> {
  const indices = signals.map((signal) => indexPrefix(incidentId) + signal);
  await elastic("DELETE", `/${indices.join(",")}?ignore_unavailable=true`);
}

export async function loadFixture(incidentId: string, lines: readonly FixtureLine[]) {
  const prefix = indexPrefix(incidentId);
  await deleteIndices(incidentId);
  for (const signal of new Set(lines.map((line) => line.signal))) {
    await elastic("PUT", `/${prefix}${signal}`, {
      settings: { number_of_replicas: 0 },
      mappings,
    });
  }
  for (let start = 0; start < lines.length; start += BULK_SIZE) {
    const body = lines
      .slice(start, start + BULK_SIZE)
      .map(({ signal, id, doc }) => {
        const action = { index: { _index: prefix + signal, _id: id } };
        return `${JSON.stringify(action)}\n${JSON.stringify(doc)}\n`;
      })
      .join("");
    const { items } = BulkResponse.parse(await elastic("POST", "/_bulk", body));
    const failed = items.find((item) => item.index.error);
    if (failed) throw new Error(`Document rejected: ${JSON.stringify(failed.index.error)}`);
  }
  await elastic("POST", `/${prefix}*/_refresh`);
}

/** A key that can read this incident and nothing else. */
async function createApiKey(incidentId: string): Promise<string> {
  const name = `agent-${incidentId}`;
  await elastic("DELETE", "/_security/api_key", { name, owner: false }).catch((error: Error) => {
    if (!error.message.includes("HTTP 404")) throw error;
  });
  const response = await elastic("POST", "/_security/api_key", {
    name,
    role_descriptors: {
      reader: {
        indices: [
          { names: [`${indexPrefix(incidentId)}*`], privileges: ["read", "view_index_metadata"] },
        ],
      },
    },
  });
  return ApiKey.parse(response).encoded;
}

/** Everything the agent may read. The label stays in `incidents/`. */
export const sessionDirectory = (incidentId: string) => fromRoot(`out/incidents/${incidentId}`);

export async function loadIncident(incidentId: string): Promise<void> {
  const source = incidentDirectory(incidentId);
  const incident = Incident.parse(JSON.parse(readFileSync(join(source, "incident.json"), "utf8")));
  await loadFixture(incident.incidentId, readFixture(join(source, "fixture.ndjson.gz")));

  const session = sessionDirectory(incidentId);
  mkdirSync(session, { recursive: true });
  writeFileSync(join(session, "incident.json"), JSON.stringify(incident, null, 2));
  writeFileSync(join(session, "api-key"), await createApiKey(incidentId), { mode: 0o600 });
}

if (import.meta.main) {
  const { values } = parseArgs({ options: { incident: { type: "string" } } });
  if (!values.incident) throw new Error("Usage: load --incident <id>");
  await loadIncident(values.incident);
  console.log(`Loaded ${values.incident} into ${indexPrefix(values.incident)}*`);
}
