# Implementation Plan: not-confirmed V1

Source spec: `SPEC.md`
Task details and checkboxes: `tasks/todo.md`

## Overview

26 tasks in four phases. This is a portfolio project, so the order aims for something worth showing early: **Checkpoint C (task 19) is a complete, publishable project on its own.** Phases 3 and 4 make the results stronger, but the project does not depend on them to be useful on a CV.

## Architecture Decisions

- **Test the model before building the testbed.** The biggest unknown is whether a free Flash-Lite model can use the tools. Tasks 4-6 answer that with a small handmade incident, before any Java is written.
- **The evaluator starts the agent as a separate process.** Python and TypeScript share only JSON files, so either side can be tested or replaced alone.
- **Input and label are separate files.** The agent process receives only the alert, time window and opaque id.
- **Replay from fixtures.** Faults are injected only while recording. Evaluations never need the Java services.
- **No production features.** No deployment, user accounts, high availability or alerting.

## Who writes what

The evaluation suite is where TypeScript is learned, and it will come up in interviews. Recommended: the author writes `evals/` personally, with AI for review and explanations. The testbed and agent use familiar languages, so more of that work can be delegated.

## Dependency overview

```
1 repo -> 2 contract -> 4 load -> 5 tools -> 6 agent ----+
  |                       |                              |
  |                       +--------> 10 record --------> 11 score -> 12 rules -> 13 scripted agents
  +-> 7 services -> 8 telemetry -> 9 fault --^                          |
                                   |                                    |
                                   +-> 17 leak fault -> 18 pair A <-----+
                                                            |
                                                     19 first release (CV)
                                                            |
                                    20-24 full set, gate, baseline -> 25-26 results
```

Can be done in parallel: 3 at any point after 2; 7-9 alongside 4-6; 14-16 in any order.

## Task Index

### Phase 1: Walking skeleton

One incident goes all the way from telemetry to a scored answer.

- Task 1: Create the repository and start Elasticsearch (M)
- Task 2: Define the investigation contract in both languages (M; after 1)
- Task 3: Run checks on every pull request (S; after 2)
- Task 4: Load an incident into Elasticsearch (M; after 2)
- Task 5: Give the agent read-only investigation tools (M; after 4)
- Task 6: Investigate one incident with Gemini (M; after 5)
- **Checkpoint A: is the free model good enough?**
- Task 7: Build the `orders` and `payments` services (M; after 1)
- Task 8: Send testbed telemetry to Elasticsearch (S; after 7)
- Task 9: Inject the first fault: `postgres.slow_query` (S; after 8)
- Task 10: Record an incident (M; after 4, 9)
- Task 11: Score both incidents (M; after 6, 10)
- **Checkpoint B: walking skeleton**

### Phase 2: A measurement you can trust

Ends with a first public version, good enough for the CV.

- Task 12: Complete the scoring rules (S; after 11)
- Task 13: Prove the scorer with scripted agents (S; after 12)
- Task 14: Survive the free quota (M; after 11)
- Task 15: Enforce the investigation limits (S; after 6)
- Task 16: Trace the agent itself (S; after 6)
- Task 17: Inject `orders.connection_leak` (S; after 9)
- Task 18: Build the first "not confirmed" pair (M; after 10, 12, 17)
- Task 19: Publish a first version (S; after 13, 14, 15, 16, 18)
- **Checkpoint C: ready for the CV**

### Phase 3: Full set and regression gate

Takes the project from four incidents to the 16 in the spec.

- Task 20: Inject `payments.latency` and `orders.bad_release` (S; after 17)
- Task 21: Complete the development set (M; after 18, 20)
- Task 22: Block regressions (S; after 12, 14)
- Task 23: Set the baseline (M; after 15, 21, 22)
- Task 24: Record the held-out set (M; after 21)
- **Checkpoint D: ready for the final run**

### Phase 4: Results

- Task 25: Run the held-out set once (S; after 23, 24)
- Task 26: Write up the results (S; after 25)
- **Checkpoint E: V1 done**

## Risks and Mitigations

| Risk | Impact | Mitigation |
|---|---|---|
| Flash-Lite cannot use the tools reliably | High | Checkpoint A, with other free Gemini models as a fallback |
| Free quota is lower than assumed | Medium | Read it at Checkpoint A; `--resume` spreads an evaluation over several days |
| Removed-evidence pair can still be told apart | High | Task 18 proves it before more pairs are recorded |
| Project is abandoned halfway | High | Publishable at task 19 |
| TypeScript is slow at first | Medium | Starts with small pure functions and clear tests |
| Too many tools for one laptop | Low | Testbed runs only while recording |

## Open Questions

- Final name: needed at Checkpoint C.
- Actual Flash-Lite quota: answered at Checkpoint A.
