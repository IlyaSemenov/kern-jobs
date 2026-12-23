# Backlog

Work not done yet, ideas, and research, one file per item, in buckets by importance.
Within Next and Later, items run roughly from the most important; the order is a loose hint, not a plan.

## Next

- [Worker events](backlog/worker-events.md): public events of the worker beside `onError`.
- [Testing helpers](backlog/testing-helpers.md): reading and running the pending jobs of a test in its transaction.
- [Administration](backlog/administration.md): check a key, and act on many jobs at once.
- [Values in error messages](backlog/values-in-error-messages.md): a value that `String` cannot convert turns the documented error of a check into `TypeError`.

## Later

- [Claiming with many queues](backlog/claiming-with-many-queues.md): the cost of a queue per entity and of finding a ready job behind queues of other tasks.
- [Plain peek](backlog/plain-peek.md): the peek of a claim cycle without recursion, once the minimum version is PostgreSQL 18.
- [Levels without claimable heads](backlog/levels-without-claimable-heads.md): a claim cycle scans the queues at each priority whose due jobs wait behind the heads of their queues.
- [Administration of scopes](backlog/administration-of-scopes.md): whether workers should skip the jobs of a scope that is ending.
- [Shared heartbeat connection](backlog/shared-heartbeat-connection.md): one heartbeat connection for the workers of a process.
- [Enqueue in an explicit transaction](backlog/enqueue-in-an-explicit-transaction.md): `jobs.using(client).enqueue(…)`.
- [Placement of the job table](backlog/placement-of-the-job-table.md): a table in a schema of the application or of each tenant, and partitions by scope.
- [Workers across tenant schemas](backlog/workers-across-tenant-schemas.md): durable discovery of tenant-local jobs and restoring one tenant while others run.
- [Spacing of notifications under more load](backlog/notification-spacing-under-load.md): 64 idle workers, and a stream of jobs that are due at once.
- [Transactional handlers](backlog/transactional-handlers.md): writes of a handler commit with the completion of its job.
- [Strict FIFO queues](backlog/strict-fifo-queues.md): a failed head blocks its queue.
- [Accumulating payloads](backlog/accumulating-payloads.md): items that a batch keeps once, and batches of thousands of items.
- [Partial failures of batches](backlog/partial-failures-of-batches.md): failed items that fail for good at once or retry after a given delay, and their errors as data.
- [Payload validation](backlog/payload-validation.md): by a Standard Schema of the task.
- [Retention](backlog/retention.md): deleting failed jobs after a configured time, and keeping completed jobs for a configured time.
- [Published benchmarks](backlog/published-benchmarks.md): throughput and latency on stated hardware, against pg-boss and Graphile Worker on the same workload, and the "high-performance" positioning that waits for them.
- [Settings of worker connections](backlog/settings-of-worker-connections.md): the isolation level and the check of a lost client that the worker could set itself.
- [Untested environments](backlog/untested-environments.md): failover, timeouts of connections, PgBouncer, partitioned tables, postgres.js 3, and rolling deployments.
- [Unmeasured loads](backlog/unmeasured-loads.md): many deferred jobs, a table without statistics, a small pool, a run of several hours, and notifications on a fast disk.
- [Autovacuum of the job table](backlog/autovacuum-of-the-job-table.md): whether vacuum keeps up with sustained enqueues, claims, retries, and completions with the pending-task index.
- [Generic plan of the claim of jobs without a queue](backlog/generic-plan-of-claim-plain.md): a sequential scan of the table under a generic plan.

## Without a use case

Ideas that wait for an application that needs them, or that are not planned.

- [Rate limits](backlog/rate-limits.md): a limit of starts per period.
- [Group concurrency and batches](backlog/group-concurrency-and-batches.md): several active jobs per scope or queue, and batch handlers.
- [Job dependencies and workflows](backlog/job-dependencies-and-workflows.md): jobs that wait for other jobs.
- [Dashboard](backlog/dashboard.md): a user interface over administration.
- [Schedule extensions](backlog/schedule-extensions.md): time zones, recurrence rules, schedules added at run time, bounded multi-occurrence recovery, removal of retired schedules, a timeout of the function of the scopes, cheaper checks, lag monitoring, and scoped batch tasks.
- [Slots reserved by priority](backlog/slots-reserved-by-priority.md): slots that only urgent jobs take.
- [Priority within a queue](backlog/priority-within-a-queue.md): a shorter wait of an urgent job behind the background jobs of its queue, which still run one at a time.
- [Transfer from pg-boss](backlog/transfer-from-pg-boss.md): moving the pending jobs of pg-boss into kern-jobs, as from Graphile Worker.
- [Removing the schema](backlog/removing-the-schema.md): an API that drops the schema of kern-jobs.
- [Heartbeat options](backlog/heartbeat-options.md): the heartbeat interval and the abort margin as options of the worker.
- [Notifications off for one transaction](backlog/notifications-off-for-a-transaction.md): a bulk load or a prepared transaction in an installation that has the notifications on.
- [Preparing the claim peek](backlog/prepared-claim-peek.md): measure per-statement preparation if an application profile shows that `claim:peek` accounts for a substantial share of database time.
