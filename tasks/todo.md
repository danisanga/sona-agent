# Tasks: Sona Agent V1

Spec: `SPEC.md`. Plan: `tasks/plan.md`.

Size: S = 1-2 files, M = 3-5 files, not counting fixtures or scaffolding.
Every task also passes the lint, type and test commands in the spec.

## Phase 1: Walking skeleton

One incident goes all the way from telemetry to a scored answer.

### Task 1: Create the repository and start Elasticsearch

Set up the three toolchains and a pinned local Elastic stack on a Basic license.

**Acceptance**
- [x] `docker compose up -d --wait` starts Elasticsearch and Kibana 9.5.x, and the license API reports `basic`
- [x] `uv sync` and `pnpm install` work from their lockfiles
- [x] `.env` is ignored by git; `.env.example` lists every variable

**Verify:** Run the Setup commands from the spec  
**Depends on:** None  
**Files:** `docker-compose.yml`, `.env.example`, `.gitignore`, `agent/pyproject.toml`, `evals/package.json`  
**Size:** M

### Task 2: Define the investigation contract in both languages

The JSON Schema from R6, with matching Pydantic and Zod models.

**Acceptance**
- [x] The same valid and invalid example files give the same result in Python and TypeScript
- [x] `rootCauses` is rejected unless the verdict is `confirmed`
- [x] Incident input and label are separate files, so the agent can receive one without the other

**Verify:** `pytest` and `pnpm test` contract tests  
**Depends on:** 1  
**Files:** `contracts/*.schema.json`, `contracts/examples/`, `agent/src/investigator/contract.py`, `evals/src/contract.ts`, tests  
**Size:** M

### Task 3: Run checks on every pull request

A CI workflow for lint, types and tests, with no model calls.

**Acceptance**
- [ ] A failing test or type error blocks the pull request (CI reports it; blocking needs branch protection, which the author left for later)
- [x] The workflow uses no secrets

**Verify:** Open a pull request with a deliberate error, then fix it  
**Depends on:** 2  
**Files:** `.github/workflows/ci.yml`  
**Size:** S

### Task 4: Load an incident into Elasticsearch

`load` puts one incident into ordinary indices. Start with a small handmade incident, so the agent can be tested before the Java testbed exists.

**Acceptance**
- [x] Data lands in `incident-<opaque id>-*`, and loading twice gives the same documents
- [x] Recorded timestamps are preserved
- [x] The label is never loaded

**Verify:** Integration test, then an ES|QL count in Kibana  
**Depends on:** 2  
**Files:** `evals/src/load.ts`, `evals/tests/load.test.ts`, `incidents/dev/<id>/`  
**Size:** M

### Task 5: Give the agent read-only investigation tools

The MCP server with `list_signals`, `run_esql` and `get_trace`.

**Acceptance**
- [x] Queries on any index outside the session's incident are rejected
- [x] Row and time limits apply, and errors are short and actionable
- [x] The server records query id, text and row count

**Verify:** `pytest` against a real Elasticsearch  
**Depends on:** 4  
**Files:** `agent/src/tools/server.py`, `agent/src/tools/elastic.py`, `agent/tests/test_tools.py`  
**Size:** M

### Task 6: Investigate one incident with Gemini

The LangGraph loop: hypotheses, queries, conclusion. The highest-risk task, so it comes early.

**Acceptance**
- [x] `investigate` writes a file that passes the contract
- [x] The model never fills in `queries` or `usage`
- [x] A scripted fake model covers the graph's paths without API calls

**Verify:** `pytest`, then 5 real runs on the handmade incident  
**Depends on:** 5  
**Files:** `agent/src/investigator/graph.py`, `model.py`, `prompts/`, `cli.py`, `agent/tests/test_graph.py`  
**Size:** M

### Checkpoint A: is the free model good enough?

- [x] Real Flash-Lite quotas read in AI Studio and written into the configuration and spec
- [x] At least 4 of 5 real runs give valid output using sensible queries; the verdict may be wrong
- [ ] If not: improve tool descriptions, then try another free Gemini model, before building the testbed
- [x] Tokens and calls per investigation recorded: 5 of 5 correct on the handmade incident, 37,000-70,000 tokens and about 11 model calls each

### Task 7: Build the `orders` and `payments` services

A Spring Boot service with Postgres, plus the payments stub and a repeatable traffic generator.

**Acceptance**
- [x] An order request writes to Postgres and calls `payments`
- [x] Traffic runs at a fixed, configurable rate

**Verify:** `./testbed/gradlew -p testbed test`, then run the testbed profile  
**Depends on:** 1  
**Files:** `testbed/orders/`, `testbed/payments/`, `testbed/traffic/`, compose profile  
**Size:** M

### Task 8: Send testbed telemetry to Elasticsearch

Attach the OpenTelemetry Java agent and a Collector.

**Acceptance**
- [x] One order appears as a single trace across both services and the database
- [x] Logs carry trace ids, and pool metrics are present

**Verify:** Follow one order in Kibana  
**Depends on:** 7  
**Files:** `testbed/otel-collector.yml`, `docker-compose.yml`  
**Size:** S

### Task 9: Inject the first fault: `postgres.slow_query`

A switch that slows one query without leaving a trace of the switch itself.

**Acceptance**
- [x] The fault raises database span duration; switching it off restores normal behaviour
- [x] Fault names and control calls do not appear in telemetry

**Verify:** Testcontainers integration test  
**Depends on:** 8  
**Files:** `testbed/orders/.../faults/`, integration test  
**Size:** S

### Task 10: Record an incident

`record` produces traffic, optionally a fault, and exports the window as a fixture.

**Acceptance**
- [x] Produces one fault and one no-fault incident, each 5 MB or less compressed
- [x] The leak check fails on a planted fault name and passes on the real fixtures

**Verify:** `pnpm test`, then record and reload both incidents  
**Depends on:** 4, 9  
**Files:** `evals/src/record.ts`, `evals/src/leak-check.ts`, tests  
**Size:** M

### Task 11: Score both incidents

`evaluate` runs the agent on each incident and prints a scorecard.

**Acceptance**
- [x] Outcomes for full-evidence faults and no-fault alerts follow the spec table
- [x] The scorecard shows `false_confirm` beside `correct`, as counts

**Verify:** `pnpm test`, then one real evaluation  
**Depends on:** 6, 10  
**Files:** `evals/src/score.ts`, `evals/src/evaluate.ts`, `evals/src/report.ts`, tests  
**Size:** M

### Checkpoint B: walking skeleton

- [x] Two recorded incidents go from fixture to scorecard with documented commands
- [x] CI is green
- [ ] Review before continuing

## Phase 2: A measurement you can trust

Ends with a first public version, good enough for the CV.

### Task 12: Complete the scoring rules

Every row of the scoring table, plus the secondary metrics.

**Acceptance**
- [x] Each table row has a test, with 100% branch coverage in the scorer
- [x] Rescoring saved answers gives identical results

**Verify:** `pnpm test --coverage`  
**Depends on:** 11  
**Files:** `evals/src/score.ts`, `evals/src/metrics.ts`, tests  
**Size:** S

### Task 13: Prove the scorer with scripted agents

Three fake agents: always confirm, always not confirmed, and one that reads the labels.

**Acceptance**
- [x] The label reader scores perfectly
- [x] The other two are clearly penalised
- [x] Runs without the API and as part of CI

**Verify:** `pnpm test`  
**Depends on:** 12  
**Files:** `evals/src/scripted-agents.ts`, test  
**Size:** S

### Task 14: Survive the free quota

Call spacing, saving after each run, clean stop and `--resume`.

**Acceptance**
- [x] A simulated quota error leaves runs pending, never `failed`
- [x] Resume runs only what is missing, and refuses if model, settings or prompt changed
- [x] No more calls per minute than configured

**Verify:** Tests with a fake API and a fake clock  
**Depends on:** 11  
**Files:** `evals/src/evaluate.ts`, `evals/src/quota.ts`, `agent/src/investigator/model.py`, tests  
**Size:** M

### Task 15: Enforce the investigation limits

15 tool calls, 16 model calls, 5 minutes and a token cap.

**Acceptance**
- [x] Reaching any limit still produces a valid conclusion
- [x] Rate-limit waiting does not count as investigation time

**Verify:** `pytest` with the fake model  
**Depends on:** 6  
**Files:** `agent/src/investigator/graph.py`, `limits.py`, tests  
**Size:** S

### Task 16: Trace the agent itself

OpenTelemetry spans for the run, model calls and tool calls, stored in Elasticsearch.

**Acceptance**
- [x] One investigation shows as one trace, with tokens and tool names
- [x] Agent traces are not visible to the agent's own tools

**Verify:** Open the trace in Kibana and save a screenshot for the README  
**Depends on:** 6  
**Files:** `agent/src/investigator/telemetry.py`, `docker-compose.yml`, test  
**Size:** S

### Task 17: Inject `orders.connection_leak`

The fault needed for the first removed-evidence pair.

**Acceptance**
- [x] Pool usage climbs until requests time out
- [x] Distinguishable from a slow query when all evidence is present

**Verify:** Testcontainers integration test  
**Depends on:** 9  
**Files:** `testbed/orders/.../faults/`, integration test  
**Size:** S

### Task 18: Build the first "not confirmed" pair

Record a connection leak and a slow query, then remove pool metrics and database spans from both.

**Acceptance**
- [x] Removal is a repeatable command, not a manual edit
- [x] A decision record shows that the remaining signals do not separate the causes
- [x] `evaluate` scores both incidents

**Verify:** Compare both recordings side by side with ES|QL  
**Depends on:** 10, 12, 17  
**Files:** `evals/src/remove-evidence.ts`, test, `docs/decisions/001-pair-a.md`, `incidents/dev/`  
**Size:** M

### Task 19: Publish a first version

README with the idea, a diagram, how to run it, early results and limitations.

**Acceptance**
- [x] Results are labelled preliminary, with the number of incidents and runs
- [x] A clean clone works by following the README alone
- [x] No secrets or employer references in files or git history

**Verify:** Clean clone in a new folder  
**Depends on:** 13, 14, 15, 16, 18  
**Files:** `README.md`, `LICENSE`, `docs/images/`  
**Size:** S

### Checkpoint C: ready for the CV

- [x] Final name chosen: Sona Agent
- [x] Employment contract: the author decided no check is needed
- [x] Repository public
- [x] Decided: finish V1 with the current model, compare models afterwards

## Phase 3: Full set and regression gate

Takes the project from four incidents to the 16 in the spec.

### Task 20: Inject `payments.latency` and `orders.bad_release`

The last two faults, using the existing switch mechanism.

**Acceptance**
- [x] Each changes its expected signal and passes the leak check
- [x] Two faults can be active at once

**Verify:** Testcontainers integration tests  
**Depends on:** 17  
**Files:** `testbed/payments/`, `testbed/orders/.../faults/`, tests  
**Size:** S

### Task 21: Complete the development set

3 single faults, 1 double, pair A and 2 no-fault alerts.

**Acceptance**
- [x] 8 incidents pass the leak check and load cleanly
- [x] Each label has a one-line justification

**Verify:** Scripted agents over the full development set  
**Depends on:** 18, 20  
**Files:** `incidents/dev/`  
**Size:** M

### Task 22: Block regressions

`gate` compares a report with the baseline.

**Acceptance**
- [x] Fails and passes exactly at the configured thresholds
- [x] Rejects incomplete reports and reports from another model or settings

**Verify:** `pnpm test`  
**Depends on:** 12, 14  
**Files:** `evals/src/gate.ts`, `evals/tests/gate.test.ts`  
**Size:** S

### Task 23: Set the baseline

Improve the agent on the development set, freeze it, then run it 3 times unchanged.

**Acceptance**
- [x] Baseline committed, and thresholds adjusted to the measured variation in a decision record
- [x] The "always name a cause" prompt makes the gate fail

**Verify:** Real evaluations, at about one per day of free quota  
**Depends on:** 15, 21, 22  
**Files:** `reports/baseline.json`, `docs/decisions/002-thresholds.md`, `agent/src/investigator/prompts/`  
**Size:** M

### Task 24: Record the held-out set

The same mix as the development set, using pair B.

**Acceptance**
- [x] 8 incidents pass the leak check
- [x] A decision record covers pair B
- [x] No agent run has used them

**Verify:** Scripted agents only  
**Depends on:** 21  
**Files:** `incidents/heldout/`, `docs/decisions/003-pair-b.md`  
**Size:** M

### Checkpoint D: ready for the final run

- [x] Agent, prompts and thresholds frozen
- [x] All 16 incidents valid
- [x] CI green

## Phase 4: Results

### Task 25: Run the held-out set once

The final measurement, with no tuning afterwards.

**Acceptance**
- [x] One complete report of 24 runs is committed
- [x] Any difference from the development results is described, not fixed

**Verify:** `evaluate --set heldout --runs 3`  
**Depends on:** 23, 24  
**Files:** `reports/heldout.json`  
**Size:** S

### Task 26: Write up the results

An article for engineers, with the evidence behind it.

**Acceptance**
- [x] Reports counts, at least three analysed failures and the limits of a 16-incident set
- [x] Every number links to a committed report
- [ ] README and CV line updated

**Verify:** Check each success criterion in the spec  
**Depends on:** 25  
**Files:** `docs/write-up.md`, `README.md`  
**Size:** S

### Checkpoint E: V1 done

- [x] All 11 success criteria in `SPEC.md` are met
- [x] Total cost is EUR 0
