// A fixture is compressed NDJSON: one telemetry document per line.
import { readFileSync, writeFileSync } from "node:fs";
import { gunzipSync, gzipSync } from "node:zlib";
import { z } from "zod";

export const signals = ["traces", "logs", "metrics"] as const;

export const FixtureLine = z.strictObject({
  signal: z.enum(signals),
  id: z.string().min(1),
  doc: z.looseObject({ "@timestamp": z.string() }),
});
export type FixtureLine = z.infer<typeof FixtureLine>;

export function readFixture(path: string): FixtureLine[] {
  return gunzipSync(readFileSync(path))
    .toString("utf8")
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => FixtureLine.parse(JSON.parse(line)));
}

export function writeFixture(path: string, lines: readonly FixtureLine[]): void {
  writeFileSync(path, gzipSync(lines.map((line) => `${JSON.stringify(line)}\n`).join("")));
}
