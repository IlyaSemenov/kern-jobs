# Levels without claimable heads

The peek of a claim cycle counts due jobs, not the jobs that the worker can claim ([Claiming](../contributing/architecture/claiming.md#accepted-limitations)): while every due job of a level waits behind the head of its queue, in a busy queue, or under the lock of a producer, a cycle that reaches such a level with free slots scans its queues when it has due queued jobs, finds no head that it can claim, and goes on to the next level.
`priorities` of `src/worker/db/operations.bench.ts` measures 500 queues whose heads are at −1: with jobs of 3 higher priorities behind the heads, a cycle took 13 statements and about 45 ms on PostgreSQL 15 and 18, and with 100, about 200 statements and 1.3 s.

- Research an adaptive fallback: after a scan of the queues at a level finds no head of its priority, find in one statement the highest priority of the heads that the worker can claim, and go on from the higher of it and the top priority of ready jobs without a queue below the level, skipping the levels between.
  With the head of a queue at −1, a job at 2 behind it, and a ready job without a queue at 1, the next slot must take the job at 1.
- Measure it on the shapes of the benchmark and on cycles without such levels, which must not take more statements.
- Open question: whether the fallback keeps the order of the levels within the snapshot of each statement, as the peek does.
