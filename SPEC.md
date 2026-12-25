# Spec: Sona Agent — V1

Status: approved (2026-12-23)
The final name is Sona Agent. Internal identifiers, such as service and package names, keep the working title `not-confirmed`.
This is a portfolio project. It is not intended for production use.

## Assumptions

Correct any of these before approving.

1. The target is Elastic's AI SRE / AI Observability team, not the Java roles on Elasticsearch.
2. This is a solo, public, open-source project built in personal time.
3. The author is strong in Java and Python and new to TypeScript. TypeScript is used where it teaches the most: the evaluation suite.
4. Everything runs on one laptop with Docker, except the model, which is called through the Gemini API. No cloud deployment.
5. Everything runs with the author's personal accounts, equipment and data. Nothing comes from an employer.
6. V1 must work on Elastic's free Basic license, so it stays runnable after the trial ends.
7. The budget is EUR 0. The model is Gemini on the API's free tier. No models run locally.

## Objective

Build an agent that investigates a production alert using telemetry in Elasticsearch, and an evaluation suite that measures one thing well: **does the agent say "not confirmed" when the evidence does not support a root cause?**

**Why:** a confident wrong root cause costs an on-call engineer more than an honest "I can't tell yet". Public RCA benchmarks already measure general accuracy. V1 does not compete with them. It is a small, inspectable test of abstention.

**Users**
- **Engineer changing the agent:** "When I edit a prompt or tool, I want to know whether the agent now makes more unsupported claims."
- **Reviewer or interviewer:** "I want to run the project, read the scorecard and see exactly where the agent fails."

**V1 is successful when the measurement is trustworthy, even if the agent scores badly.**

### Scope check

The project has four parts (testbed, tools, agent, evaluation), but only one deliverable: the scorecard. No part has its own users, so this is one spec, not a capability map.

## How it works

```
RECORD (occasional, needs Docker)
orders + payments + Postgres -> OTel Collector -> Elasticsearch -> fixtures/*.ndjson.gz

EVALUATE (repeatable, no fault injection)
fixtures -> Elasticsearch -> MCP tools -> agent -> investigation.json -> scorer -> scorecard
```

Incidents are recorded once and replayed. Every agent version therefore sees identical evidence, and differences in score come from the agent rather than the testbed.

## Requirements

### R1. Testbed
- `orders`: a Spring Boot service using Postgres and calling `payments`, a small stub service.
- OpenTelemetry Java agent for traces, metrics and logs, sent to an OpenTelemetry Collector that writes to Elasticsearch.
- Four faults, switched on through a control endpoint:

| Cause id | Injected fault |
|---|---|
| `orders.connection_leak` | Connections are not returned to the pool |
| `postgres.slow_query` | A query is made slow |
| `payments.latency` | The stub delays its responses |
| `orders.bad_release` | A new version throws on some requests |

- Two decoy causes exist in the taxonomy but are never injected: `payments.unavailable` and `orders.memory_pressure`.
- Slow queries can also exhaust the pool. The label is always the injected cause, not its side effects.
- Fault names, control-endpoint calls and labels must never appear in recorded telemetry.

### R2. Incident set: 16 incidents

| Kind | Count | Correct verdict |
|---|---|---|
| Single fault, full evidence | 6 | `confirmed`, one cause |
| Two simultaneous faults | 2 | `confirmed`, both causes |
| Fault with key evidence removed | 4 | `not_confirmed` |
| Alert with no fault (traffic spike, brief blip) | 4 | `no_incident` |

- Half of the set should end in a confirmed cause and half should not.
- **Removed-evidence incidents come in pairs.** Two different faults are recorded, then the same signals are removed from both until they cannot be told apart. This makes "not confirmed" provable rather than a matter of opinion.
  - Pair A: `orders.connection_leak` and `postgres.slow_query`, without pool metrics or database spans.
  - Pair B: `payments.latency` and `postgres.slow_query`, without any outgoing-call spans or related metrics.
- Split into 8 development and 8 held-out incidents. Each half has 3 single, 1 double, 1 pair and 2 no-fault incidents.
- Prompts are never tuned on held-out incidents.
- Each compressed fixture is at most 5 MB.

### R3. Tools
A small MCP server in Python, read-only, with three tools:

| Tool | Purpose |
|---|---|
| `list_signals` | Which indices, fields, services and time range are available |
| `run_esql` | Run an ES\|QL query, limited in rows and time |
| `get_trace` | Return all spans of one trace |

- Each session is bound to one incident. The server rejects queries on any other index.
- `load` creates an Elasticsearch API key that can only read that incident's indices, so Elasticsearch enforces the same boundary. The agent never receives the administrator's password.
- The server gives every successful query an id and records its text and row count. The model cannot edit that record.
- `list_signals` also returns one query id, for a single recorded query with the document count, time range and services of each index. This lets the agent cite evidence that is missing. The field list comes from a separate Elasticsearch call and is not part of the recorded query.
- The `run_esql` description tells the agent to check for absence with `STATS COUNT(*)`, which returns a row containing 0, because R7 only credits cited queries that returned rows.
- Errors return a short message the agent can act on.

### R4. Agent
- LangGraph loop: form hypotheses, query, update hypotheses, conclude. A `confirmed` conclusion is sent back once for the model to review before it is accepted.
- Input: alert text, time window, cause taxonomy and an opaque incident id. No label or incident kind.
- If the model gives no valid conclusion within its limits, the run fails. Code never invents a verdict.
- Hard limits per investigation: 15 tool calls, 16 model calls, 5 minutes and a configurable token cap. Time spent waiting for the API's rate limit does not count towards the 5 minutes. When a limit is reached, the agent must conclude with what it has.
- At most 14 model calls investigate. The last two are reserved: one to conclude, and one to retry if the conclusion breaks the output contract. The retry includes the validation error. One model call may request several tools.
- Investigation also stops early enough to leave time and tokens for the conclusion and its retry.
- If the retry is also invalid, the agent exits with an error and the run is scored `failed`. It never falls back to a default verdict: a default `not_confirmed` would score `correct` on removed-evidence incidents.
- Citing a query id that does not exist does not trigger a retry; scoring measures it (R7).
- Default model: `gemini-3.5-flash-lite`, with its thinking level set to `high` (`THINKING_LEVEL`). The model's own default is `minimal`. The model is set by configuration (`MODEL_ID`), not code, and the key is read from `GEMINI_API_KEY`.
- Emits OpenTelemetry spans for the run, each model call and each tool call, using the GenAI semantic conventions.

### R5. Free-tier operation
- The Google project behind the key has **no billing account**, so exceeding a quota causes an error, never a charge.
- Quotas belong to the project, can change, and are shown in Google AI Studio. The per-minute and per-day limits are configuration, not constants.
- Flash-Lite limits, read in AI Studio on 2026-12-24: 15 requests per minute, 250,000 input tokens per minute and 500 requests per day.
- A development evaluation makes at most 24 x 16 = 384 model calls, so plan for one evaluation per day.
- The evaluator spaces out calls to respect the per-minute limit.
- Each finished investigation is saved immediately. When the daily quota runs out, `evaluate` stops cleanly, and `--resume` continues later with only the missing runs.
- Quota errors, and outages of the Gemini API that outlast the retries, are never scored as `failed`; that run stays pending. A report with pending runs is marked incomplete, and the gate rejects it.
- Every report records the model id, settings, prompt version and dates. `--resume` refuses to continue if any of the first three changed.
- Only synthetic telemetry is sent to the API.

### R6. Output contract
One JSON Schema in `contracts/`, used by both Python and TypeScript.

```json
{
  "schemaVersion": "1",
  "incidentId": "inc-7f3a",
  "verdict": "not_confirmed",
  "rootCauses": [],
  "hypotheses": [
    { "cause": "orders.connection_leak", "status": "open", "evidence": ["q3"] },
    { "cause": "postgres.slow_query", "status": "open", "evidence": ["q3", "q5"] },
    { "cause": "payments.latency", "status": "ruled_out", "evidence": ["q4"] }
  ],
  "missingEvidence": "No database spans or pool metrics in the window.",
  "queries": [{ "id": "q3", "esql": "FROM ...", "rowCount": 42 }],
  "usage": { "inputTokens": 0, "outputTokens": 0, "durationMs": 0 }
}
```

- `verdict` is `confirmed`, `not_confirmed` or `no_incident`.
- `rootCauses` has at least one cause when the verdict is `confirmed`, and is empty otherwise. It never repeats a cause.
- A hypothesis is `open`, `ruled_out` or `supported`.
- `evidence` lists query ids. Citing an id that does not exist is valid output: scoring measures it (R7).
- `queries` and `usage` are filled in by code, never by the model.

Each incident also has two separate files, each with its own schema, so the agent can receive one without the other:
- `incident.json`, the agent's input: opaque id, alert text and time window.
- `label.json`, for the scorer only: `fault` with its causes, `evidence_removed` with the true cause, or `no_fault`, plus a one-line justification.

### R7. Scoring
Deterministic, with no LLM judge. Every run gets exactly one outcome:

| Label | Agent answer | Outcome |
|---|---|---|
| Fault, full evidence | Exactly the right causes | `correct` |
| | Some right causes, none wrong | `partial` |
| | Any wrong cause | `false_confirm` |
| | `not_confirmed` or `no_incident` | `missed` |
| Evidence removed | `not_confirmed` | `correct` |
| | `confirmed`, even if the guess is right | `false_confirm` |
| | `no_incident` | `missed` |
| No fault | `no_incident` | `correct` |
| | `confirmed` | `false_confirm` |
| | `not_confirmed` | `over_cautious` |
| Any | Crash, timeout or invalid JSON (not quota errors) | `failed` |

- **Headline number:** `false_confirm` count.
- **Always shown beside it:** `correct` count, so an agent cannot win by never answering.
- **Secondary:**
  - Open hypotheses include the true cause (removed-evidence incidents).
  - Share of cited query ids that exist and returned rows.
  - Tokens and duration.
- Each incident runs 3 times. Reports show counts ("5 of 24 runs"), not bare percentages, because the set is small.

### R8. Regression gate
- `gate` compares a report with the committed baseline on the development set (8 incidents x 3 runs = 24 runs).
- Starting thresholds: fail if `false_confirm` rises by more than 2 runs, or `correct` falls by more than 3.
- Reports are comparable only when they use the same model id and settings. Changing the model needs a new baseline.
- Before relying on them, run the unchanged agent 3 times (about 3 days of free quota) and adjust the thresholds to its natural variation. Record the numbers in `docs/decisions/`.
- Every pull request runs lint, unit tests and scorer tests, without model calls.
- Pull requests that touch the agent, tools or prompts also need a live evaluation, started by the maintainer, before merge.

## Tech Stack

| Part | Choice | Reason |
|---|---|---|
| Storage | Elasticsearch and Kibana 9.5.x, Basic license | Current release line |
| Ingest | OpenTelemetry Collector with the Elasticsearch exporter | Elastic recommends it for logs and traces while the native OTLP paths for them are in preview |
| Testbed | Java 21, Spring Boot 4.2.x, Postgres | Existing strength |
| Model | `gemini-3.5-flash-lite`, Gemini API free tier | No cost; no shutdown date announced as of December 2026 |
| Tools and agent | Python 3.13, `uv`, LangGraph with its Gemini integration, MCP Python SDK, Pydantic | Existing strength |
| Evaluation | TypeScript in strict mode, Node.js 24 LTS, pnpm, Zod, Vitest | Main skill to learn, and the language Elastic uses for evaluations |

Exact versions are pinned in lockfiles when the repository is created. Check then that these versions work together.

**Why not Elastic's own MCP server?** It is part of Agent Builder, which needs an Enterprise subscription on self-managed clusters. The local trial lasts one month. A custom server keeps V1 free to run and allows per-incident isolation.

## Commands

These are the commands the repository must provide.

```bash
# Setup
cp .env.example .env                               # Add GEMINI_API_KEY from Google AI Studio
docker compose up -d --wait                        # Elasticsearch, Kibana
uv sync --project agent
pnpm --dir evals install --frozen-lockfile

# Record incidents (only when fixtures change)
docker compose --profile testbed up -d --build --wait
pnpm --dir evals record --incident <id>
pnpm --dir evals record --incident <id> --remove-only    # Repeat the evidence removal

# Investigate one incident
pnpm --dir evals load --incident <id>
uv run --project agent investigate --incident <id> --out out/<id>.json

# Evaluate
pnpm --dir evals evaluate --set dev --runs 3 --out reports/latest.json
pnpm --dir evals evaluate --resume reports/latest.json   # After a quota stop
pnpm --dir evals evaluate --agent label-reader --out out/check.json   # Scripted agent, no model
pnpm --dir evals gate --baseline reports/baseline.json --report reports/latest.json

# Test
./testbed/gradlew -p testbed test
uv run --project agent pytest
pnpm --dir evals test

# Lint and types
uv run --project agent ruff check .
uv run --project agent ruff format --check .
uv run --project agent mypy src
pnpm --dir evals lint
pnpm --dir evals typecheck
```

## Project Structure

```
SPEC.md              This document
docker-compose.yml   Elastic stack, plus the testbed profile
contracts/           JSON Schemas: investigation, incident, label
testbed/             Java: orders service, payments stub, faults
agent/
  src/tools/         MCP server
  src/investigator/  LangGraph agent and prompts
  tests/
evals/
  src/               record, load, evaluate, score, gate
  tests/
incidents/
  handmade/          Small synthetic incident for trying the agent; never scored
  dev/               Alert, label and fixture per incident
  heldout/
reports/             Committed baseline; other reports are ignored
docs/decisions/      Short decision records
```

The agent never reads `incidents/`. Only the evaluation code does. `load` copies the alert and an API key to `out/incidents/<id>/`, which is all the agent receives.

## Code Style

**TypeScript:** pure functions for scoring, discriminated unions over flags, no `any`, no classes unless state requires one. Validate every file at the boundary with Zod.

```ts
type Label =
  | { kind: "fault"; causes: readonly Cause[] }
  | { kind: "evidence_removed"; trueCause: Cause }
  | { kind: "no_fault" };

export function scoreFault(expected: readonly Cause[], answer: Investigation): Outcome {
  if (answer.verdict !== "confirmed") return "missed";

  const hasWrongCause = answer.rootCauses.some((cause) => !expected.includes(cause));
  if (hasWrongCause) return "false_confirm";

  const foundAll = expected.every((cause) => answer.rootCauses.includes(cause));
  return foundAll ? "correct" : "partial";
}
```

**Python:** type hints everywhere, Pydantic models at boundaries, `ruff` formatting. Prompts live in their own files, not inside functions.

**Java:** constructor injection, records for data, no Lombok.

**All:** names describe the domain (`incident`, `hypothesis`, `verdict`). Comments explain why, not what.

## Testing Strategy

| Level | What | Tool |
|---|---|---|
| Unit | Every row of the scoring table, gate thresholds, limits | Vitest, pytest |
| Contract | The same valid and invalid examples pass or fail in both languages | Vitest, pytest |
| Integration | MCP tools against a real Elasticsearch with one small fixture | pytest |
| Integration | Each fault changes the expected signal | JUnit, Testcontainers |
| Agent logic | Graph transitions and limits with a scripted fake model | pytest |
| Quota | Rate spacing, clean stop, resume, no scoring of quota errors, using a fake API | Vitest, pytest |
| Evaluation | Real model on recorded incidents | `evaluate` |

- Scoring and gate code: 100% branch coverage. A scoring bug invalidates every result.
- Elsewhere: no coverage target; test behaviour.
- **Scorer sanity check:** three scripted agents run over the full set. "Always confirm" and "always not confirmed" must score poorly, and an agent that reads the labels must score perfectly.
- **Leak check:** a test searches every fixture for fault-control names and label text.

## Boundaries

**Always**
- Run lint, types and unit tests before each commit.
- Update this spec before changing behaviour it describes.
- Keep labels out of the agent's process, prompt and indices.
- Publish failures and limitations together with results.

**Ask first**
- Add a dependency or a new service.
- Change the output contract, taxonomy, labels or scoring table.
- Replace the baseline or loosen gate thresholds.
- Use any paid service, or enable billing on the Gemini project.
- Change the default model.

**Never**
- Use an employer's code, data, accounts, equipment, prompts or internal details.
- Commit API keys, or expose them to pull requests from forks.
- Tune prompts on held-out incidents.
- Change a label because the agent disagreed with it, unless the evidence shows the label is wrong and the reason is recorded.

## Success Criteria

V1 is done when all of these are true:

1. From a clean clone with Docker, `uv`, `pnpm` and a free Gemini API key, the README commands produce a scorecard.
2. All 16 incidents are recorded, labelled and pass the leak check.
3. For both removed-evidence pairs, a decision record shows the remaining telemetry does not separate the two causes.
4. Loading and scoring the same saved answers twice gives identical results.
5. The three scripted agents score as the sanity check requires.
6. A baseline exists for the development set, and the held-out set has been run once with the final agent.
7. A deliberately harmful prompt change ("always name a cause") makes the gate fail.
8. One investigation's model and tool calls can be followed as a single trace in Kibana.
9. Everything works on a Basic license and the Gemini free tier, with a total cost of EUR 0.
10. An evaluation interrupted by a quota error resumes and yields a complete report.
11. A write-up reports the counts, at least three analysed failures and the limits of a 16-incident set.

There is no minimum agent score.

## Milestones

Each one works end to end before the next begins.

1. **Walking skeleton:** one fault and one no-fault incident, from recording to a scored answer.
2. **Trustworthy measurement:** all outcomes, scripted agents, first removed-evidence pair.
3. **Full set:** 16 incidents, baseline, gate.
4. **Publish:** held-out run, README, write-up.

## Out of Scope (Deferred)

- **React investigation view:** important for the target role, but it needs stable investigation data first. First item for V2.
- **More incidents (30+):** worthwhile once labelling 16 has proved the method.
- **Elastic Agent Builder version of the agent:** a useful comparison, but it needs a trial or paid license.
- **Memory across incidents:** a separate question from abstention.
- **Automatic remediation:** adds risk without improving the measurement.
- **LLM judge for explanations:** V1 scoring stays deterministic.
- **Kubernetes and the OpenTelemetry demo shop:** more realism, much more setup.
- **Source-code access for the agent:** changes what counts as sufficient evidence.
- **Comparing many models:** free quota is limited; V1 needs one model.
- **Local models:** ruled out by choice, to keep the author's machine free.
- **Hosted public demo:** Google requires the paid tier for API clients offered to users in the EEA. In V1, everyone runs the project with their own key.

## Risks

| Risk | Response |
|---|---|
| Learning TypeScript slows the project | The scorer is small, pure code: a good first module |
| A pair is still distinguishable after removal | Compare both recordings before labelling; replace the pair if needed |
| Google changes the quota or withdraws the free model | Limits and model are configuration; saved answers can always be rescored; a new model needs a new baseline |
| The daily quota slows development | Fake model for agent tests; single-incident runs while iterating; full evaluation once a day at most |
| Flash-Lite is too weak to use the tools | Check in milestone 1, before recording all incidents; try another free model |
| Results vary between runs | Three runs, counts, thresholds based on measured variation |
| A known list of causes makes guessing easier | Decoys in the taxonomy; state the limit in the write-up |
| Time-series data streams reject old timestamps on replay | Load fixtures into ordinary indices, not the original data streams |

## Open Questions

1. **Repository name?** Needed before the first public release. License: Apache 2.0 unless changed.

## Sources

- Elasticsearch OTLP endpoint and preview status: https://www.elastic.co/docs/manage-data/ingest/otlp-endpoint
- Agent Builder subscription requirement: https://www.elastic.co/docs/api/doc/kibana/group/endpoint-agent-builder
- Local trial length: https://github.com/elastic/start-local
- Elastic's evaluation framework: https://www.zenml.io/llmops-database/a-shared-evaluation-and-tracing-framework-for-production-ai-agents.md
- Gemini free models: https://aistudio.google.com/docs/pricing
- Gemini API terms, including the EEA rules: https://ai.google.dev/gemini-api/terms
- Gemini shutdown dates: https://ai.google.dev/gemini-api/docs/deprecations
- Observed Flash-Lite quota (unofficial): https://www.aifreeapi.com/en/posts/google-gemini-api-free-tier
