# Generic plan of the claim of jobs without a queue

Under a generic plan, `claimPlain` of `src/worker/db/claim.ts` scans the job table sequentially rather than reading `job_plain_ready_idx`, also before priorities.
`src/worker/db/operations.bench.ts` explains each statement of a cycle under `plan_cache_mode = force_generic_plan`: with 100,000 to 150,000 rows and statistics, the claim read 1,500 to 4,000 buffers in 11 to 32 ms on PostgreSQL 15 and 18, while the same cycles under the plans that the drivers got took a few milliseconds.

The postgres.js driver in kern-db 0.22.0 sends worker statements through `unsafe` with `simple: false`, and postgres.js 4.1.0 defaults `unsafe` to `prepare: false`.
The generic plan matters for an executor that reuses a prepared `claimPlain` statement and for any proposal to prepare statements throughout a driver.

- Find which condition makes the generic plan prefer the sequential scan, such as the estimate of `run_at <= $now` or of `task = any($tasks)` without values.
- For an executor that prepares `claimPlain`, check whether PostgreSQL actually chooses the generic plan by reading `generic_plans` and `custom_plans` in `pg_prepared_statements` on the executing connection.
  The separate [prepared peek experiment](prepared-claim-peek.md) keeps `claimPlain` unprepared.
- Keep the claim an index scan under both plans, as the peek does by its order under an equality, and fail the benchmark when a claim scans the table sequentially, as it fails for the peek.
