# Generic plan of the claim of jobs without a queue

Under a generic plan, `claimPlain` of `src/worker/db/claim.ts` scans the job table sequentially rather than reading `job_plain_ready_idx`, also before priorities.
`src/worker/db/operations.bench.ts` explains each statement of a cycle under `plan_cache_mode = force_generic_plan`: with 100,000 to 150,000 rows and statistics, the claim read 1,500 to 4,000 buffers in 11 to 32 ms on PostgreSQL 15 and 18, while the same cycles under the plans that the drivers got took a few milliseconds.

A driver that prepares its statements, such as postgres-js by default, may run a generic plan once PostgreSQL finds it no costlier than the custom plans of the first executions, under the default `plan_cache_mode`, so a worker could switch to the sequential scan after a few cycles.

- Find which condition makes the generic plan prefer the sequential scan, such as the estimate of `run_at <= $now` or of `task = any($tasks)` without values.
- Check whether a long-running worker on postgres-js reaches the generic plan, by `generic_plans` and `custom_plans` of `pg_prepared_statements` in the sessions of its pool.
- Keep the claim an index scan under both plans, as the peek does by its order under an equality, and fail the benchmark when a claim scans the table sequentially, as it fails for the peek.
