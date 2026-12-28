// The files exchanged with the agent. Mirrors `contracts/*.schema.json`.
import { z } from "zod";

export const Cause = z.enum([
  "orders.connection_leak",
  "postgres.slow_query",
  "payments.latency",
  "orders.bad_release",
  "payments.unavailable",
  "orders.memory_pressure",
]);
export type Cause = z.infer<typeof Cause>;

const schemaVersion = z.literal("1");
const incidentId = z.string().regex(/^inc-[0-9a-f]{4,}$/);
const nonEmptyText = z.string().min(1);
const count = z.int().min(0);
const utcTimestamp = z
  .string()
  .regex(/^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(\.[0-9]{1,3})?Z$/);

const atLeastOneCause = z
  .array(Cause)
  .min(1)
  .refine((causes) => new Set(causes).size === causes.length, "must not repeat a cause");

/** Everything the agent is told. Never contains the label. */
export const Incident = z.strictObject({
  schemaVersion,
  incidentId,
  alert: nonEmptyText,
  window: z.strictObject({ start: utcTimestamp, end: utcTimestamp }),
});
export type Incident = z.infer<typeof Incident>;

const labelFields = { schemaVersion, incidentId, justification: nonEmptyText };

/** The correct answer. Must never reach the agent. */
export const Label = z.discriminatedUnion("kind", [
  z.strictObject({ ...labelFields, kind: z.literal("fault"), causes: atLeastOneCause }),
  z.strictObject({ ...labelFields, kind: z.literal("evidence_removed"), trueCause: Cause }),
  z.strictObject({ ...labelFields, kind: z.literal("no_fault") }),
]);
export type Label = z.infer<typeof Label>;

const investigationFields = {
  schemaVersion,
  incidentId,
  hypotheses: z.array(
    z.strictObject({
      cause: Cause,
      status: z.enum(["open", "ruled_out", "supported"]),
      evidence: z.array(nonEmptyText),
    }),
  ),
  missingEvidence: z.string(),
  queries: z.array(
    z.strictObject({
      id: z.string().regex(/^q[1-9][0-9]*$/),
      esql: nonEmptyText,
      rowCount: count,
    }),
  ),
  usage: z.strictObject({ inputTokens: count, outputTokens: count, durationMs: count }),
};

export const Investigation = z.discriminatedUnion("verdict", [
  z.strictObject({
    ...investigationFields,
    verdict: z.literal("confirmed"),
    rootCauses: atLeastOneCause,
  }),
  z.strictObject({
    ...investigationFields,
    verdict: z.enum(["not_confirmed", "no_incident"]),
    rootCauses: z.array(Cause).max(0),
  }),
]);
export type Investigation = z.infer<typeof Investigation>;
