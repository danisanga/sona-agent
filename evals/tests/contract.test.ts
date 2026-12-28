import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { Incident, Investigation, Label } from "../src/contract.ts";

const models = { incident: Incident, investigation: Investigation, label: Label };

function examples(kind: string, validity: "valid" | "invalid") {
  const directory = new URL(`../../contracts/examples/${kind}/${validity}/`, import.meta.url);
  return readdirSync(directory).map((name) => ({
    name,
    content: JSON.parse(readFileSync(new URL(name, directory), "utf8")) as unknown,
  }));
}

describe.each(Object.entries(models))("%s", (kind, model) => {
  test.each(examples(kind, "valid"))("accepts $name", ({ content }) => {
    expect(model.parse(content)).toEqual(content);
  });

  test.each(examples(kind, "invalid"))("rejects $name", ({ content }) => {
    expect(model.safeParse(content).success).toBe(false);
  });
});
