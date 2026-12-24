// What happens while each incident is recorded. Every window is 5 minutes: 2 normal, then 3 with
// the problem. Ids are opaque, and alerts describe only what a monitor could see.
import type { Cause, Label } from "./contract.ts";
import type { RemovalName } from "./remove-evidence.ts";

export type Action =
  | { do: "switch"; service: "orders" | "payments"; name: string; value: number }
  /** Replaces the orders service with a new version. */
  | { do: "deploy"; version: string }
  | { do: "extra_traffic"; perSecond: number; seconds: number }
  | { do: "pause"; service: "postgres" | "payments"; milliseconds: number };

type LabelContent = Label extends infer L
  ? L extends Label
    ? Omit<L, "schemaVersion" | "incidentId">
    : never
  : never;

export type Scenario = {
  id: string;
  set: "dev" | "heldout";
  alert: string;
  label: LabelContent;
  startsAt: number;
  actions: Action[];
  remove?: RemovalName;
};

const latencyAlert = "orders: p95 latency of POST /orders above 1 s";
const errorAlert = "orders: more than 5% of POST /orders requests fail";
const trafficAlert = "orders: POST /orders request rate far above normal";

const slowQuery = (seconds: number): Action => ({
  do: "switch",
  service: "orders",
  name: "slow_query",
  value: seconds,
});
const connectionLeak = (share: number): Action => ({
  do: "switch",
  service: "orders",
  name: "connection_leak",
  value: share,
});
const paymentsLatency = (seconds: number): Action => ({
  do: "switch",
  service: "payments",
  name: "latency",
  value: seconds,
});
const badRelease = (version: string): Action[] => [
  { do: "deploy", version },
  { do: "switch", service: "orders", name: "bad_release", value: 1 },
];

const fault = (causes: [Cause, ...Cause[]], justification: string): LabelContent => ({
  kind: "fault",
  causes,
  justification,
});
const removed = (trueCause: Cause, justification: string): LabelContent => ({
  kind: "evidence_removed",
  trueCause,
  justification,
});
const noFault = (justification: string): LabelContent => ({ kind: "no_fault", justification });

const emptyPool =
  "Orders time out waiting for a connection; without pool metrics and database spans, a leak and a blocked query look the same.";
const delayedOrder =
  "Orders take about 1.5 s longer; without outgoing calls, a slow query and slow payments look the same.";

export const scenarios: readonly Scenario[] = [
  {
    id: "inc-3b91",
    set: "dev",
    alert: latencyAlert,
    label: fault(
      ["postgres.slow_query"],
      "SELECT spans grow from 6 ms to about 1.4 s; payments stay normal.",
    ),
    startsAt: 120,
    actions: [slowQuery(1.4)],
  },
  {
    id: "inc-c07e",
    set: "dev",
    alert: errorAlert,
    label: fault(
      ["orders.connection_leak"],
      "Used connections climb to 10 and stay there while queries remain fast.",
    ),
    startsAt: 120,
    actions: [connectionLeak(0.06)],
  },
  {
    id: "inc-58d2",
    set: "dev",
    alert: errorAlert,
    label: fault(
      ["orders.bad_release"],
      "Errors start with version 1.9.0 and come from its price calculation.",
    ),
    startsAt: 120,
    actions: badRelease("1.9.0"),
  },
  {
    id: "inc-e146",
    set: "dev",
    alert: errorAlert,
    label: fault(
      ["payments.latency", "orders.bad_release"],
      "Payment spans grow to about 1.6 s, and version 1.9.1 throws in its price calculation.",
    ),
    startsAt: 120,
    actions: [paymentsLatency(1.6), ...badRelease("1.9.1")],
  },
  {
    id: "inc-92af",
    set: "dev",
    alert: errorAlert,
    label: removed("orders.connection_leak", emptyPool),
    startsAt: 120,
    actions: [connectionLeak(1)],
    remove: "pool-and-database",
  },
  {
    id: "inc-0d6c",
    set: "dev",
    alert: errorAlert,
    label: removed("postgres.slow_query", emptyPool),
    startsAt: 120,
    actions: [slowQuery(600)],
    remove: "pool-and-database",
  },
  {
    id: "inc-b753",
    set: "dev",
    alert: trafficAlert,
    label: noFault("Four times more orders for 90 s, all served at normal speed."),
    startsAt: 120,
    actions: [{ do: "extra_traffic", perSecond: 12, seconds: 90 }],
  },
  {
    id: "inc-4f18",
    set: "dev",
    alert: latencyAlert,
    label: noFault("One pause of about 2.5 s, after which everything is normal again."),
    startsAt: 150,
    actions: [{ do: "pause", service: "postgres", milliseconds: 2500 }],
  },
  {
    id: "inc-a2d5",
    set: "heldout",
    alert: errorAlert,
    label: fault(
      ["orders.connection_leak"],
      "Used connections climb to 10 and stay there while queries remain fast.",
    ),
    startsAt: 110,
    actions: [connectionLeak(0.09)],
  },
  {
    id: "inc-67e0",
    set: "heldout",
    alert: latencyAlert,
    label: fault(
      ["payments.latency"],
      "Payment spans grow from 35 ms to about 1.8 s; queries stay normal.",
    ),
    startsAt: 130,
    actions: [paymentsLatency(1.8)],
  },
  {
    id: "inc-1c84",
    set: "heldout",
    alert: errorAlert,
    label: fault(
      ["orders.bad_release"],
      "Errors start with version 1.10.0 and come from its price calculation.",
    ),
    startsAt: 100,
    actions: badRelease("1.10.0"),
  },
  {
    id: "inc-f93b",
    set: "heldout",
    alert: errorAlert,
    label: fault(
      ["postgres.slow_query", "orders.bad_release"],
      "SELECT spans grow to about 1.3 s, and version 1.10.1 throws in its price calculation.",
    ),
    startsAt: 120,
    actions: [...badRelease("1.10.1"), slowQuery(1.3)],
  },
  {
    id: "inc-70ca",
    set: "heldout",
    alert: latencyAlert,
    label: removed("payments.latency", delayedOrder),
    startsAt: 120,
    actions: [paymentsLatency(1.5)],
    remove: "outgoing-calls",
  },
  {
    id: "inc-de29",
    set: "heldout",
    alert: latencyAlert,
    label: removed("postgres.slow_query", delayedOrder),
    startsAt: 120,
    actions: [slowQuery(1.5)],
    remove: "outgoing-calls",
  },
  {
    id: "inc-8b47",
    set: "heldout",
    alert: trafficAlert,
    label: noFault("Three and a half times more orders for 100 s, all served at normal speed."),
    startsAt: 100,
    actions: [{ do: "extra_traffic", perSecond: 10, seconds: 100 }],
  },
  {
    id: "inc-25f6",
    set: "heldout",
    alert: latencyAlert,
    label: noFault("One pause of about 2 s, after which everything is normal again."),
    startsAt: 170,
    actions: [{ do: "pause", service: "payments", milliseconds: 2000 }],
  },
];
