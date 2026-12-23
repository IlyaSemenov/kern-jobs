# Claiming with many queues

[Keys](../docs/tasks/keys.md#while-a-job-of-the-key-runs) suggests a queue per entity beside its key to run the jobs of an entity one at a time, which gives an application as many queues as entities, such as 100,000 queues of one or two jobs each.
The queue scan of `claimQueued` visits the queues in order from the cursor of the worker until it finds a free one, so its cost grows with the busy queues before the first free one.
`queueBacklog` of `src/worker/db/operations.bench.ts` measures `claimQueued` over 100,000 ready rows in a given number of queues, with all of them free and with one of them busy, and the claim cycles of 8 workers of 4 slots over them.
Its priority benchmarks include a cycle over 500 queues, of which 450 run a job and 50 have a head that a producer holds, which took about 55 statements and 50 to 60 ms: each held head takes a statement that returns `busy`.

- Measure `claimQueued` and the claim cycle with many queues, most of them busy, and with many queues of one ready job each.
- Open question: past which count of busy queues the claim slows down, and whether the scan should skip busy queues by the active rows rather than visit them.
- Once measured, keep or change the advice of a queue per entity in Keys.

## Queues of other tasks

Even when every queue is free, the worker may visit hundreds of queues before it finds a ready job of one of its tasks.
On PostgreSQL 15.20, with 16 tasks in the manifest and the worker's only ready job in the 501st queue, `claimQueued` used `job_pending_task_idx` to look up each candidate queue's head.
With 100,000 deferred jobs of another task in the first 500 queues, adding the index raised median cycle time from 13.14 to 19.56 ms over 15 paired rounds.
With the same jobs ready, it reduced cycle time from 80.58 to 18.23 ms.
Both cycles filled the worker's one slot before the next-run-time read. [Plans and measurements](../contributing/decisions/claiming/next-run-time-read.md)

- Compare any change to the queue-head lookup on both distributions with the index installed, and include queues of the worker's own tasks as a control.
  An experiment that used `OFFSET 0` to read each queue in `(run_at, id)` order before filtering by task helped with deferred jobs and lost much of the gain with ready jobs.
- Measure the whole cycle and inspect `EXPLAIN (ANALYZE, BUFFERS)` for `claim:queued`, including the index used for the head, its loop count, and buffer accesses.
  Keep the current query unless a change improves the deferred case while preserving the gain with ready jobs and the queue's claim order.
