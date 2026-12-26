import { existsSync } from "node:fs";
import { isAbsolute, join } from "node:path";

export const repositoryRoot = join(import.meta.dirname, "../..");

/** pnpm runs scripts inside `evals/`, but the documented paths start at the repository root. */
export const fromRoot = (path: string) => (isAbsolute(path) ? path : join(repositoryRoot, path));

export const incidentSets = ["handmade", "dev", "heldout"] as const;
export type IncidentSet = (typeof incidentSets)[number];

export function incidentDirectory(incidentId: string): string {
  const found = incidentSets
    .map((set) => join(repositoryRoot, "incidents", set, incidentId))
    .find((directory) => existsSync(directory));
  if (!found) throw new Error(`Unknown incident ${incidentId}`);
  return found;
}
