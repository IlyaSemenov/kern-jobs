# Transfer from pg-boss

A transfer of the pending jobs of pg-boss into kern-jobs, as `transferGraphileWorkerJobs` does for Graphile Worker, waits for an application that moves from pg-boss.

## Preliminary decisions

- A subpath of its own, `kern-jobs/transfer/pg-boss`, with the shape of the transfer from Graphile Worker: the same target and transaction, `tasks` and `map`, re-enqueue with the options of the task, deletion of each moved job, and a report of the jobs left.
- No interface shared by the two transfers until the second one shows what they share.

## Open questions

- Which states of the table `job` of pg-boss are pending: `created` and `retry`, and whether an `active` job of a stopped instance waits for its expiration, as a lock of Graphile Worker waits for 4 hours.
- Which versions of the schema of pg-boss it reads, by the version that pg-boss records, and how the partitions of the table by queue in pg-boss 10 and later change the statements.
- Whether `start_after` becomes `runAt`, and whether `singleton_key` and the queue policies have a counterpart in the default enqueue.
