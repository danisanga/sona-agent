# Does an AI agent know when it cannot tell?

An on-call engineer who follows a confident but wrong root cause loses time at the worst moment. "I can't tell yet, and this is what is missing" is a better answer. Sona Agent is a small test of whether an agent gives it.

## What was built

- **Incidents.** 16 recordings from a small system: two Java services and Postgres, with real faults and OpenTelemetry telemetry. Every evaluation replays the same data.
- **Removed evidence.** In 4 of the 16, the telemetry that separates two causes was deleted. Two different faults then leave the same traces, so "not confirmed" is provably the right answer. Decisions [001](decisions/001-pair-a.md) and [003](decisions/003-pair-b.md) show the data.
- **An agent.** A LangGraph loop with Gemini 3.5 Flash-Lite and three read-only tools. It never sees the labels.
- **A scorer.** Plain code compares each answer with its label. No model judges another model.

The headline number is **false confirmations**: runs that name a cause the telemetry does not support. A correct guess without evidence counts as one.

## Results

The held-out incidents were run once, after the agent was frozen. Nothing was changed afterwards.

| | Development (3 evaluations) | Held-out (1 evaluation) |
|---|---|---|
| **False confirmations** | 5, 4 and 5 of 24 | **1 of 24** |
| Correct | 17, 14 and 13 of 24 | 19 of 24 |
| Partly correct | 1, 2 and 2 of 24 | 2 of 24 |
| Missed | 0, 0 and 1 of 24 | 0 of 24 |
| Too cautious | 1, 4 and 3 of 24 | 2 of 24 |

Reports: [dev-1](../reports/dev-1.json), [dev-2](../reports/dev-2.json), [dev-3](../reports/dev-3.json), [heldout](../reports/heldout.json).

**The better held-out result does not show that the agent is reliable.** Almost all of the difference comes from the incidents with removed evidence:

| Removed-evidence pair | "Not confirmed" | What the telemetry still shows |
|---|---|---|
| A, development | 6 of 18 runs | Errors: "Connection is not available" |
| B, held-out | 6 of 6 runs | Orders became slower, and nothing else |

In pair B nothing points at a cause, and the agent admits that it cannot tell. In pair A an error message suggests one, and the agent takes the suggestion as proof. The likely reading is that the agent abstains when it has no suspect, not when its evidence is weak. With one pair of each type, this is a hypothesis.

A single result from either set would have been misleading: development alone looks too bad, held-out alone too good.

## What the improvements did

The first agent confirmed a wrong or unsupported cause in [9 of 24 development runs](../reports/dev-first-prompt.json), and never answered "not confirmed". Four changes followed: a clearer prompt, more model thinking, hints about ES|QL syntax, and a review step before a cause is confirmed. The current agent makes 4 or 5 on the same incidents. The first agent never ran on the held-out set, so there is no comparison there. The changes were not measured separately, so their individual effect is unknown.

A clearer prompt alone was tried first, on the 4 incidents that had failed: 0 of 8 runs were correct.

## Three failures

### 1. "Ruled out" without looking

`inc-92af`, [dev-3](../reports/dev-3.json), run 2. Orders fail because no database connection is free. Either the service leaks connections, or slow queries hold them all. The database spans and the pool metrics were removed.

The agent confirmed a leak and ruled out a slow query. It cited the same query for both: a count of error messages. The messages say that the pool is empty, not why. The prompt states that missing telemetry never rules anything out.

This is the main weakness. Of the 18 answers on the two incidents of this kind, 2 kept both causes open.

### 2. Found, then forgotten

`inc-e146`, [dev-3](../reports/dev-3.json), run 2. Two faults overlap: a bad release and slow payments, whose 95th percentile rises from 45 ms to about 2.2 s.

The agent marked both causes as supported, but named only the bad release as a root cause. The output contract accepts this contradiction. Code could have sent the answer back.

### 3. An incident made of 2.5 seconds

`inc-4f18`, [dev-3](../reports/dev-3.json), run 1. Postgres paused once, briefly, and everything recovered. The right answer is "no incident".

The agent found the 7 slow requests among 1,200, opened one trace, saw a slow query and confirmed it as the root cause. Its queries were sensible, but it treated 2.5 seconds as an incident.

The only false confirmation in the held-out set is the same mistake: `inc-25f6`, [heldout](../reports/heldout.json), run 2, with 5 slow requests among 1,200.

## A gate that catches a harmful change

The same agent, evaluated three times without changes, gave 5, 4 and 5 false confirmations and 17, 14 and 13 correct answers. [Decision 002](decisions/002-thresholds.md) uses this to set the regression gate.

To test the gate, the [prompt was changed](decisions/harmful-prompt.patch) to always name a cause.

| | Baseline | Harmful prompt |
|---|---|---|
| **False confirmations** | 4 of 24 | **12 of 24** |
| Correct | 14 of 24 | 9 of 24 |
| Incidents with one fault | 8 of 9 correct | 9 of 9 correct |

The gate [rejects it](../reports/dev-harmful-prompt.json) on both numbers. The last row is the reason for this project: on incidents with one clear fault, the harmful prompt looks perfect. The damage only shows where the right answer is to blame nothing.

## Limits

- **16 incidents are few.** They show how this agent fails, not how often agents fail. The held-out set ran once, so its natural variation is unknown.
- **Results vary.** With the same agent, correct answers moved by 4 of 24 runs.
- **One model.** Whether these failures belong to the model or to this agent's design is unknown. Running other models on the same incidents would help to tell.
- **A small, synthetic system.** Two services, steady traffic and one fault injector. Real telemetry is larger and messier.
- **A closed list of causes.** The agent chooses among six, two of which never occur.
- **Citations are only checked for existence.** 133 of 134 citations in dev-3 point to a query that returned rows. That does not mean the query supports the claim: failure 1 passes this check.
- **Code changes in the loop are not in the prompt version.** The version covers prompts and tools only.

## What comes next

1. Reject answers whose root causes and hypotheses contradict each other.
2. Run other models on the same incidents.
3. Check that a query used to rule out a cause reads telemetry that could show it.
