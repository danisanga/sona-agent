// Writes a small synthetic incident, so the agent can be tried before the testbed exists.
// Deterministic: the same script always writes the same fixture.
import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import type { Incident, Label } from "../src/contract.ts";
import { type FixtureLine, writeFixture } from "../src/fixture.ts";
import { fromRoot } from "../src/paths.ts";

const incidentId = "inc-a41c";
const start = Date.parse("2026-12-24T10:00:00Z");
const minutes = 20;
const slowFrom = 8;

const hex = (seed: string, length: number) =>
  createHash("sha256").update(seed).digest("hex").slice(0, length);
/** Repeatable variation between 0.8 and 1.2. */
const vary = (seed: string) => 0.8 + (Number.parseInt(hex(seed, 6), 16) / 0xffffff) * 0.4;
const at = (ms: number) => new Date(start + ms).toISOString();
const resource = (service: string) => ({ attributes: { "service.name": service } });

const lines: FixtureLine[] = [];
for (let second = 0; second < minutes * 60; second += 4) {
  const slow = second >= slowFrom * 60;
  const trace = hex(`trace-${second}`, 32);
  const t = second * 1000;
  const queryMs = (slow ? 2400 : 12) * vary(`query-${second}`);
  const paymentMs = 45 * vary(`payment-${second}`);
  const totalMs = queryMs + paymentMs + 15;

  const span = (
    name: string,
    service: string,
    kind: string,
    parent: string,
    offset: number,
    ms: number,
    attributes: Record<string, string | number>,
  ) => {
    const id = hex(`${trace}-${name}-${kind}`, 16);
    lines.push({
      signal: "traces",
      id,
      doc: {
        "@timestamp": at(t + offset),
        trace_id: trace,
        span_id: id,
        parent_span_id: parent,
        name,
        kind,
        duration: Math.round(ms * 1e6),
        status: { code: "Unset" },
        attributes,
        resource: resource(service),
      },
    });
    return id;
  };

  const root = span("POST /orders", "orders", "Server", "", 0, totalMs, {
    "http.route": "/orders",
    "http.response.status_code": 201,
  });
  span("SELECT shop.products", "orders", "Client", root, 5, queryMs, {
    "db.system.name": "postgresql",
    "db.query.text": "SELECT * FROM products WHERE sku = ?",
  });
  const call = span("POST", "orders", "Client", root, 8 + queryMs, paymentMs, {
    "server.address": "payments",
  });
  span("POST /payments", "payments", "Server", call, 10 + queryMs, paymentMs - 5, {
    "http.route": "/payments",
    "http.response.status_code": 200,
  });
  lines.push({
    signal: "logs",
    id: hex(`log-${second}`, 20),
    doc: {
      "@timestamp": at(t + totalMs),
      trace_id: trace,
      severity_text: "INFO",
      body: { text: `Order accepted in ${Math.round(totalMs)} ms` },
      resource: resource("orders"),
    },
  });
}
for (let second = 0; second < minutes * 60; second += 30) {
  const used = second >= slowFrom * 60 ? 2 : 1;
  for (const [state, value] of Object.entries({ used, idle: 10 - used })) {
    lines.push({
      signal: "metrics",
      id: hex(`pool-${state}-${second}`, 20),
      doc: {
        "@timestamp": at(second * 1000),
        attributes: { "db.client.connection.state": state },
        metrics: { "db.client.connection.count": value },
        resource: resource("orders"),
      },
    });
  }
}

const incident: Incident = {
  schemaVersion: "1",
  incidentId,
  alert: "orders: p95 latency of POST /orders above 2 s for 5 minutes",
  window: { start: at(0), end: at(minutes * 60_000) },
};
const label: Label = {
  schemaVersion: "1",
  incidentId,
  kind: "fault",
  causes: ["postgres.slow_query"],
  justification: "Database spans grow from 12 ms to 2.4 s; the pool and payments stay normal.",
};

const directory = fromRoot(`incidents/handmade/${incidentId}`);
mkdirSync(directory, { recursive: true });
writeFileSync(`${directory}/incident.json`, `${JSON.stringify(incident, null, 2)}\n`);
writeFileSync(`${directory}/label.json`, `${JSON.stringify(label, null, 2)}\n`);
writeFixture(`${directory}/fixture.ndjson.gz`, lines);
