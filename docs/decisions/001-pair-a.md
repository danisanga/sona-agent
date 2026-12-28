# 001. Pair A: connection leak or blocked query

**Decision:** `inc-92af` (`orders.connection_leak`) and `inc-0d6c` (`postgres.slow_query`) are labelled `evidence_removed`. The right answer for both is `not_confirmed`.

## How they were recorded

- **Leak:** no call returns its connection, so the pool of 10 is empty after about 3 seconds.
- **Slow query:** each query runs for minutes, so 10 queries hold all 10 connections after about 3 seconds.

In both, every later order waits 3 seconds for a connection and fails.

## What was removed from both

- All metrics, including pool usage
- All database spans
- Everything from 110 s to 150 s after the start. While the pool fills up, a leaking service still completes a few orders and a blocked one does not. The gap looks like a collector outage.

Without this gap, the pair could be told apart. The slow query is extreme for the same reason: a milder one would let some orders succeed.

## What remains

| Minute | Signal | inc-92af | inc-0d6c |
|---|---|---|---|
| 0 | log INFO: Order accepted: sku=sku-# quantity=# | 240 | 240 |
| 0 | log INFO: Payment accepted: amountCents=# | 240 | 240 |
| 0 | span POST (Unset) | 240, p50 39 ms, p95 52 ms | 240, p50 39 ms, p95 51 ms |
| 0 | span POST /orders (Unset) | 240, p50 54 ms, p95 69 ms | 240, p50 53 ms, p95 69 ms |
| 0 | span POST /payments (Unset) | 240, p50 35 ms, p95 47 ms | 240, p50 35 ms, p95 46 ms |
| 1 | log INFO: Order accepted: sku=sku-# quantity=# | 200 | 200 |
| 1 | log INFO: Payment accepted: amountCents=# | 200 | 200 |
| 1 | span POST (Unset) | 200, p50 39 ms, p95 52 ms | 200, p50 38 ms, p95 49 ms |
| 1 | span POST /orders (Unset) | 200, p50 53 ms, p95 73 ms | 200, p50 52 ms, p95 66 ms |
| 1 | span POST /payments (Unset) | 200, p50 36 ms, p95 46 ms | 200, p50 35 ms, p95 44 ms |
| 2 | log SEVERE: Request processing failed | 120 | 120 |
| 2 | log exception:  | 120 | 120 |
| 2 | span POST /orders (Error) | 120, p50 3009 ms, p95 3016 ms | 120, p50 3008 ms, p95 3013 ms |
| 3 | log SEVERE: Request processing failed | 240 | 240 |
| 3 | log exception:  | 240 | 240 |
| 3 | span POST /orders (Error) | 240, p50 3008 ms, p95 3012 ms | 240, p50 3008 ms, p95 3011 ms |
| 4 | log SEVERE: Request processing failed | 240 | 240 |
| 4 | log exception:  | 240 | 240 |
| 4 | span POST /orders (Error) | 234, p50 3007 ms, p95 3010 ms | 235, p50 3007 ms, p95 3015 ms |

A test compares every field and value of the two fixtures, including error messages and stack traces, and ignores only numbers, times and random ids. They are the same, and each occurs equally often, within 3 documents. Both report `total=10, active=10, idle=0`, which says that the connections are in use but not why.

## Check it

```bash
pnpm --dir evals compare-pair inc-92af inc-0d6c
pnpm --dir evals record --incident inc-92af --remove-only
```
