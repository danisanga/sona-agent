import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { Label } from "./contract.ts";
import { type IncidentSet, repositoryRoot } from "./paths.ts";
import type { Labels } from "./report.ts";

const setDirectory = (set: IncidentSet) => join(repositoryRoot, "incidents", set);

export function incidentIds(set: IncidentSet): string[] {
  if (!existsSync(setDirectory(set))) return [];
  return readdirSync(setDirectory(set))
    .filter((name) => name.startsWith("inc-"))
    .sort();
}

export function readLabels(set: IncidentSet): Labels {
  return new Map(
    incidentIds(set).map((id) => {
      const label = Label.parse(
        JSON.parse(readFileSync(join(setDirectory(set), id, "label.json"), "utf8")),
      );
      if (label.incidentId !== id) throw new Error(`The label in ${id} is for ${label.incidentId}`);
      return [id, label];
    }),
  );
}
