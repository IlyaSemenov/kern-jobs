# Preparing the claim peek

Revisit per-statement preparation if an application profile shows that `kern-jobs:claim:peek` accounts for a substantial share of database time.
With the ordinary driver, a listening worker defaults to a 30-second fallback poll and reads its next run time through the pending-task index.
In an [earlier single-connection benchmark](../contributing/decisions/claiming/next-run-time-read.md#the-next-run-time-in-the-peek), preparing only the peek reduced median cycle time by 31% with an empty queue and 39% when a ready backlog filled eight slots.
That benchmark used the older, bounded next-run-time read.

- Before trying preparation on postgres.js, verify on the intended driver version that a prepared statement which raises SQLSTATE `26000` during execution runs only once. [postgres.js issue 1377](https://github.com/porsager/postgres/issues/1377)
- Compare the identical current `claim:peek` SQL prepared and unprepared, keeping the indexed `claim:next-due` separate and every other statement unprepared.
  Exercise listening idle workers, busy workers, and a backlog of other tasks.
  Verify reuse on the executing connection through `pg_prepared_statements`, inspect custom and generic plans, and measure database time, claim lag, and throughput. [Generic plan of claimPlain](generic-plan-of-claim-plain.md)
- If the gain holds on the application's workload, request per-statement support in kern-db for this one caller.
