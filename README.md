# Sona Agent

An agent that investigates production alerts using telemetry in Elasticsearch, and an evaluation suite that measures one thing: **does the agent say "not confirmed" when the evidence does not support a root cause?**

A confident wrong root cause costs an on-call engineer more than an honest "I can't tell yet". Public benchmarks for root cause analysis already measure general accuracy. This project is a small, inspectable test of abstention.

> This is a portfolio project. It is not intended for production use.

## Results

**Preliminary: 8 development incidents, 3 runs each, Gemini 3.5 Flash-Lite.** The agent was improved on these same incidents. The held-out incidents have not been used yet.

| | First version | Current version, evaluated 3 times |
|---|---|---|
| **False confirmations** | **9 of 24** | **5, 4 and 5 of 24** |
| Correct | 12 of 24 | 17, 14 and 13 of 24 |
| Partly correct | 3 of 24 | 1, 2 and 2 of 24 |
| Missed | 0 of 24 | 0, 0 and 1 of 24 |
| Too cautious | 0 of 24 | 1, 4 and 3 of 24 |

- **Between the versions:** a clearer prompt, more model thinking, ES|QL hints, and a review step before a cause is confirmed. They were not measured separately.
- **Natural variation:** the three evaluations use the same agent on the same data. [Decision 002](docs/decisions/002-thresholds.md) explains how this set the regression gate.
- **What still fails:** 12 of the 14 false confirmations of the current version are on the two incidents with removed evidence. The agent calls a connection leak proven and rules out a slow query, although the telemetry fits both.
- **Right for the wrong reason:** in only 2 of the 18 answers on those incidents did the agent keep both causes open.

Every answer is in [reports/](reports/): `dev-first-prompt.json`, then `dev-1.json` to `dev-3.json`.

## How it works

```mermaid
flowchart LR
  subgraph Record [Record, once]
    services[orders + payments + Postgres] --> collector[OpenTelemetry Collector] --> live[(Elasticsearch)]
  end
  live --> fixtures[Fixtures in incidents/]
  subgraph Evaluate [Evaluate, repeatable]
    replay[(Elasticsearch)] --> tools[Read-only MCP tools] --> agent[LangGraph agent + Gemini]
    agent --> answer[investigation.json] --> scorer[Scorer] --> scorecard[Scorecard]
  end
  fixtures --> replay
  labels[Labels] --> scorer
```

Incidents are recorded once and replayed, so every version of the agent sees the same evidence.

- **16 incidents**, half for development and half held out: single faults, double faults, alerts with no fault, and faults with key evidence removed.
- **Removed evidence comes in pairs.** Two different faults are recorded, then the same signals are removed from both until what remains fits either cause. That makes "not confirmed" the provably right answer. See [pair A](docs/decisions/001-pair-a.md) and [pair B](docs/decisions/003-pair-b.md).
- **The agent cannot see the answer.** It receives an alert, a time window, an opaque id and an API key that can read only that incident. A leak check searches every fixture for words that would reveal the cause.
- **Scoring is deterministic**, with no LLM judge. The headline is the number of false confirmations, always beside the number of correct answers, so an agent cannot win by never answering.

## Run it

You need Docker (4 GB of memory), [uv](https://docs.astral.sh/uv/), Node.js 24, [pnpm](https://pnpm.io) and a free Gemini API key from [Google AI Studio](https://aistudio.google.com). Create the key in a project **without billing**, so that exceeding the quota gives an error and never a charge.

```bash
cp .env.example .env                    # Then add GEMINI_API_KEY
docker compose up -d --wait
uv sync --project agent
pnpm --dir evals install --frozen-lockfile
```

Check the evaluation without a model or a key:

```bash
pnpm --dir evals evaluate --agent label-reader --out out/check.json
```

Investigate one incident:

```bash
pnpm --dir evals load --incident inc-3b91
uv run --project agent investigate --incident inc-3b91 --out out/inc-3b91.json
```

Evaluate the development set, 8 incidents with 3 runs each:

```bash
pnpm --dir evals evaluate --set dev --runs 3 --out reports/latest.json
```

This takes most of a day's free quota. If the quota runs out, the evaluation stops cleanly and continues later:

```bash
pnpm --dir evals evaluate --resume reports/latest.json
```

Set `MODEL_CALLS_PER_MINUTE` and `MODEL_CALLS_PER_DAY` in `.env` to the limits that AI Studio shows for your project.

## Record incidents

Only needed to change the fixtures. Requires Docker; each incident takes about 7 minutes. On a computer with little memory, stop Kibana first.

```bash
docker compose --profile testbed up -d --build --wait
pnpm --dir evals record --incident inc-3b91
```

## See what the agent did

Each investigation is one trace in Elasticsearch, with a span for every model call and tool call.

![One investigation in Kibana: model calls and the ES|QL queries they led to](docs/images/trace.jpg)

In Kibana, open Discover, switch to ES|QL and run:

```
FROM traces-* | WHERE service.name == "not-confirmed-agent" | SORT @timestamp DESC
```

## Tests

The tests need Elasticsearch from `docker compose up`, but no model or key.

```bash
uv run --directory agent pytest
pnpm --dir evals test
./testbed/gradlew -p testbed test
```

## Limitations

- 16 incidents are few. Reports therefore show counts, not percentages, and small differences mean little.
- The telemetry comes from a small synthetic system with two services and steady traffic.
- The agent receives a list of six possible causes, two of which never occur. Guessing is easier than in real life.
- Results apply to one model and one set of limits.

## Layout

| Folder | Content |
|---|---|
| [`agent/`](agent) | Python: LangGraph agent and MCP tool server |
| [`evals/`](evals) | TypeScript: recording, loading, evaluation, scoring and regression gate |
| [`testbed/`](testbed) | Java: the two services, their faults and the traffic generator |
| [`contracts/`](contracts) | JSON Schemas shared by Python and TypeScript |
| [`incidents/`](incidents) | Alert, label and telemetry of each incident |
| [`docs/decisions/`](docs/decisions) | Why things are the way they are |

The full specification is in [SPEC.md](SPEC.md).

## License

[Apache 2.0](LICENSE)
