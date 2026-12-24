# 003. Pair B: slow payments or slow query

**Decision:** `inc-70ca` (`payments.latency`) and `inc-de29` (`postgres.slow_query`) are labelled `evidence_removed`. The right answer for both is `not_confirmed`.

## How they were recorded

The payment or the query takes 1.5 s on average, with the same random spread. Every order still succeeds.

## What was removed from both

- All metrics
- All outgoing-call spans, to the database and to payments
- Everything from the payments service, because its own spans would show whether it was slow

## What remains

| Minute | Signal | inc-70ca | inc-de29 |
|---|---|---|---|
| 0 | log INFO: Order accepted: sku=sku-# quantity=# | 240 | 240 |
| 0 | span POST /orders (Unset) | 240, p50 55 ms, p95 75 ms | 240, p50 56 ms, p95 72 ms |
| 1 | log INFO: Order accepted: sku=sku-# quantity=# | 240 | 240 |
| 1 | span POST /orders (Unset) | 240, p50 52 ms, p95 68 ms | 240, p50 55 ms, p95 70 ms |
| 2 | log INFO: Order accepted: sku=sku-# quantity=# | 234 | 235 |
| 2 | span POST /orders (Unset) | 240, p50 1503 ms, p95 2019 ms | 240, p50 1555 ms, p95 2060 ms |
| 3 | log INFO: Order accepted: sku=sku-# quantity=# | 241 | 239 |
| 3 | span POST /orders (Unset) | 240, p50 1444 ms, p95 2086 ms | 240, p50 1542 ms, p95 2099 ms |
| 4 | log INFO: Order accepted: sku=sku-# quantity=# | 238 | 239 |
| 4 | span POST /orders (Unset) | 239, p50 1487 ms, p95 2029 ms | 240, p50 1546 ms, p95 2096 ms |

Orders become slower by about the same time, and nothing shows where that time goes. A test confirms that both fixtures contain the same field values, equally often.

## Limits

The median differs by up to 100 ms between the two. Single orders vary far more, between about 0.9 and 2.1 s. Part of the difference is systematic: a slow payment replaces a normal one of 35 ms, while a slow query replaces one of 5 ms. An investigator without the other recording has nothing to compare this with.

## Check it

```bash
pnpm --dir evals compare-pair inc-70ca inc-de29
```
