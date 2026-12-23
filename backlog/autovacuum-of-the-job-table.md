# Autovacuum of the job table

Can autovacuum keep up with a steady flow of jobs entering and leaving the pending state, and what does maintaining `job_pending_task_idx` cost while workers and producers are active?
The [next-run-time measurements](../contributing/decisions/claiming/next-run-time-read.md) cover the size of the index and its write cost.
The benchmark disabled autovacuum on the job table, rescheduled 20,000 pending jobs, deleted half, and ran `VACUUM (INDEX_CLEANUP ON)`.
On PostgreSQL 18.7 on disk with durability and notifications enabled, the median paired throughput of that manual vacuum was 17.5% lower with the index, with wide variation across 15 pairs.

- Compare the same job workload with and without the index on durable storage, with autovacuum enabled in both runs.
  Keep the rate of enqueues, job mix, worker concurrency, and vacuum settings the same.
  Include completions, retries that return jobs to pending, and changes of `run_at`.
- Run through several automatic vacuums and checkpoints after warm-up.
  Track the live backlog, estimated dead tuples, table and index sizes, and the duration and frequency of autovacuum alongside WAL volume, throughput, and p95 claim lag.
- Determine whether dead tuples and relation sizes settle into a stable range at comparable load, and whether vacuum activity coincides with slower claims or enqueues.
  Use the result to decide whether operators need guidance for high-turnover installations.
