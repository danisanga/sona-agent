// Builds a "not confirmed" pair: removes the same signals from two recordings of different faults,
// until what remains fits both causes.
import type { FixtureLine } from "./fixture.ts";

export type Removal = {
  description: string;
  keeps: (line: FixtureLine, seconds: number) => boolean;
};

const kindOf = (line: FixtureLine) => line.doc.kind;
const serviceOf = (line: FixtureLine) =>
  (line.doc.resource as { attributes?: Record<string, unknown> } | undefined)?.attributes?.[
    "service.name"
  ];

export const removals = {
  /** A connection leak and a blocked query both leave the pool empty. */
  "pool-and-database": {
    description:
      "All metrics, all database spans, and everything between 110 s and 150 s, when the pool fills up",
    keeps: (line, seconds) =>
      line.signal !== "metrics" && !isDatabaseSpan(line) && (seconds < 110 || seconds >= 150),
  },
  /** A slow query and a slow payment both delay the order by the same time. */
  "outgoing-calls": {
    description: "All metrics, all outgoing-call spans, and everything from the payments service",
    keeps: (line) =>
      line.signal !== "metrics" && kindOf(line) !== "Client" && serviceOf(line) === "orders",
  },
} satisfies Record<string, Removal>;
export type RemovalName = keyof typeof removals;

function isDatabaseSpan(line: FixtureLine): boolean {
  const attributes = (line.doc.attributes ?? {}) as Record<string, unknown>;
  return Object.keys(attributes).some((name) => name.startsWith("db."));
}

export function removeEvidence(
  name: RemovalName,
  lines: readonly FixtureLine[],
  windowStart: string,
): FixtureLine[] {
  const start = Date.parse(windowStart);
  const { keeps }: Removal = removals[name];
  return lines.filter((line) => keeps(line, (Date.parse(line.doc["@timestamp"]) - start) / 1000));
}
