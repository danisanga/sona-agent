// Elasticsearch access with the administrator's password. Never given to the agent.
const url = process.env.ELASTICSEARCH_URL ?? "http://localhost:9200";

export async function elastic(method: string, path: string, body?: unknown): Promise<unknown> {
  const password = process.env.ELASTIC_PASSWORD;
  if (!password) throw new Error("ELASTIC_PASSWORD is not set. Copy .env.example to .env.");

  const isNdjson = typeof body === "string";
  const response = await fetch(url + path, {
    method,
    headers: {
      Authorization: `Basic ${Buffer.from(`elastic:${password}`).toString("base64")}`,
      "Content-Type": isNdjson ? "application/x-ndjson" : "application/json",
    },
    ...(body === undefined ? {} : { body: isNdjson ? body : JSON.stringify(body) }),
  });
  const text = await response.text();
  if (!response.ok) {
    throw new Error(`${method} ${path}: HTTP ${response.status} ${text.slice(0, 500)}`);
  }
  return JSON.parse(text) as unknown;
}
