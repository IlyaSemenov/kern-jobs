# Backlog

Work not done yet, ideas, and research, one file per item, in buckets by importance.
Within Next and Later, items run roughly from the most important; the order is a loose hint, not a plan.

## Next

- [Worker events](worker-events.md): public events of the worker beside `onError`.
- [Testing helpers](testing-helpers.md): reading and running the pending jobs of a test in its transaction.
- [Administration](administration.md): check a key, and act on many jobs at once.
- [Values in error messages](values-in-error-messages.md): a value that `String` cannot convert turns the documented error of a check into `TypeError`.

## Later

- [Claiming with many queues](claiming-with-many-queues.md): the cost of a queue per entity and of finding a ready job behind queues of other tasks.
- [Plain peek](plain-peek.md): the peek of a claim cycle without recursion, once the minimum version is PostgreSQL 18.
- [Levels without claimable heads](levels-without-claimable-heads.md): a claim cycle scans the queues at each priority whose due jobs wait behind the heads of their queues.
- [Administration of scopes](administration-of-scopes.md): whether workers should skip the jobs of a scope that is ending.
- [Shared heartbeat connection](shared-heartbeat-connection.md): one heartbeat connection for the workers of a process.
- [Enqueue in an explicit transaction](enqueue-in-an-explicit-transaction.md): `jobs.using(client).enqueue(…)`.
- [Placement of the job table](placement-of-the-job-table.md): a table in a schema of the application or of each tenant, and partitions by scope.
- [Workers across tenant schemas](workers-across-tenant-schemas.md): durable discovery of tenant-local jobs and restoring one tenant while others run.
- [Spacing of notifications under more load](notification-spacing-under-load.md): 64 idle workers, and a stream of jobs that are due at once.
- [Transactional handlers](transactional-handlers.md): writes of a handler commit with the completion of its job.
- [Strict FIFO queues](strict-fifo-queues.md): a failed head blocks its queue.
- [Accumulating payloads](accumulating-payloads.md): items that a batch keeps once, and batches of thousands of items.
- [Partial failures of batches](partial-failures-of-batches.md): failed items that fail for good at once or retry after a given delay, and their errors as data.
- [Payload validation](payload-validation.md): by a Standard Schema of the task.
- [Retention](retention.md): deleting failed jobs after a configured time, and keeping completed jobs for a configured time.
- [Published benchmarks](published-benchmarks.md): throughput and latency on stated hardware, against pg-boss and Graphile Worker on the same workload, and the "high-performance" positioning that waits for them.
- [Autovacuum of the job table](autovacuum-of-the-job-table.md): whether vacuum keeps up with sustained enqueues, claims, retries, and completions with the pending-task index.
- [Generic plan of the claim of jobs without a queue](generic-plan-of-claim-plain.md): a sequential scan of the table under a generic plan.

## Without a use case

Ideas that wait for an application that needs them, or that are not planned.

- [Rate limits](rate-limits.md): a limit of starts per period.
- [Group concurrency and batches](group-concurrency-and-batches.md): several active jobs per scope or queue, and batch handlers.
- [Job dependencies and workflows](job-dependencies-and-workflows.md): jobs that wait for other jobs.
- [Dashboard](dashboard.md): a user interface over administration.
- [Schedule extensions](schedule-extensions.md): time zones, recurrence rules, schedules added at run time, bounded multi-occurrence recovery, cheaper checks, lag monitoring, and scoped batch tasks.
- [Slots reserved by priority](slots-reserved-by-priority.md): slots that only urgent jobs take.
- [Priority within a queue](priority-within-a-queue.md): a shorter wait of an urgent job behind the background jobs of its queue, which still run one at a time.
- [Transfer from pg-boss](transfer-from-pg-boss.md): moving the pending jobs of pg-boss into kern-jobs, as from Graphile Worker.
- [Notifications off for one transaction](notifications-off-for-a-transaction.md): a bulk load or a prepared transaction in an installation that has the notifications on.
- [Preparing the claim peek](prepared-claim-peek.md): measure per-statement preparation if an application profile shows that `claim:peek` accounts for a substantial share of database time.

## Keeping the backlog

- Give each item a file of its own with its preliminary decisions and open questions, and list it in this index under the bucket of its importance with a short summary.
- In Next and Later, add a new item where its importance roughly fits, without reordering other items to place it exactly.
  In Without a use case, add it at the end.
- Delete an item, its file and its line in this index, once it is done, moving its lasting contracts to [architecture/](../architecture/README.md), or once it is decided against, moving the decision to [decisions/](../decisions/README.md).
