// Finds words that would tell the agent the answer.
import { Cause } from "./contract.ts";

const forbidden: readonly RegExp[] = [
  ...Cause.options.map((cause) => new RegExp(cause.replace(".", "\\."), "i")),
  /slow_query|connection_leak|bad_release/i,
  /\bfaults?\b|\binject(ed|ion)?\b|\bleak(s|ed|ing)?\b/i,
  // How the testbed produces faults.
  /pg_sleep|io\.shop\.control|\bswitche?s?\b|unreturned/i,
  /"(kind|causes|trueCause|justification)":\s*("fault"|"evidence_removed"|"no_fault"|\[)/,
];

export function findLeaks(text: string): string[] {
  return forbidden.flatMap((pattern) => pattern.exec(text)?.[0] ?? []);
}
