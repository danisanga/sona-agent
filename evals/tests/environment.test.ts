import { readFileSync } from "node:fs";
import { expect, test } from "vitest";

const read = (path: string) => readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");

test(".env.example lists every variable that docker-compose.yml uses", () => {
  const used = [...read("docker-compose.yml").matchAll(/(?<!\$)\$\{(\w+)/g)].map((m) => m[1]);
  const listed = [...read(".env.example").matchAll(/^(\w+)=/gm)].map((m) => m[1]);

  expect(used).not.toHaveLength(0);
  expect(listed).toEqual(expect.arrayContaining(used));
});
