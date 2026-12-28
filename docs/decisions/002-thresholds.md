# 002. Baseline and gate thresholds

**Decision:** the baseline is the second evaluation (`reports/baseline.json`, a copy of `reports/dev-2.json`). The starting thresholds stay: the gate fails if `false_confirm` rises by more than 2 runs, or `correct` falls by more than 3.

## What was measured

The same agent (prompt `c0a9f6adf5fb`, Gemini 3.5 Flash-Lite, thinking level `high`) on the same 8 development incidents, 3 runs each:

| Report | False confirmations | Correct | Partly correct | Missed | Too cautious |
|---|---|---|---|---|---|
| [dev-1](../../reports/dev-1.json) | 5 of 24 | 17 of 24 | 1 | 0 | 1 |
| [dev-2](../../reports/dev-2.json) | 4 of 24 | 14 of 24 | 2 | 0 | 4 |
| [dev-3](../../reports/dev-3.json) | 5 of 24 | 13 of 24 | 2 | 1 | 3 |

False confirmations varied by 1 run. Correct answers varied by 4.

## Why the second evaluation

It has the middle number of correct answers. With the first as the baseline, the gate would reject the third, although nothing changed: correct fell from 17 to 13. With the second, both others pass.

## Why the thresholds stay

From this baseline, the unchanged agent moved by at most 1 false confirmation, and lost at most 1 correct answer. The thresholds leave some room beyond that. Three evaluations are too few to justify making them stricter.

## The gate catches a harmful change

With a [prompt that always names a cause](harmful-prompt.patch), false confirmations rose from 4 to 12 and correct answers fell from 14 to 9. The gate [rejected it](../../reports/dev-harmful-prompt.json).

## Limits

- Three evaluations show that results vary, not how often a given difference happens by chance. The gate is a simple margin, not a statistical test.
- The gate misses small regressions: up to 2 more false confirmations pass.
- `correct` is the noisier number, so a failure on it alone deserves a second evaluation.

## Check it

```bash
pnpm --dir evals gate --report reports/dev-1.json
pnpm --dir evals gate --report reports/dev-3.json
pnpm --dir evals gate --report reports/dev-harmful-prompt.json   # must fail
```
