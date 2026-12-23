# Decisions

Trade-offs between designs of kern-jobs: what each decision chose, the alternatives it weighed, their measured costs, and the other projects that chose an alternative.
Architecture states the chosen designs and links each decision from the contract of its design.

Measurements come from one machine without network, so they compare designs rather than promise throughput.

## Enqueue

- [Keys unique per scope and task](decisions/enqueue/key-per-task.md).
- [A task is scoped, and the jobs API gives the scope](decisions/enqueue/scope-of-jobs-api.md): a string or a function of the current request.
- [`keep` locks the pending row](decisions/enqueue/keep-locks-pending-row.md): every `keep` writes a row version.
- [`replace` keeps attempts](decisions/enqueue/replace-keeps-attempts.md).
- [`maxWait` bounds the computed run time](decisions/enqueue/max-wait-bounds-run-at.md), not the claim.
- [A debounce window opens at its first debounce event, and its run time never moves backwards](decisions/enqueue/debounce-window.md).
- [`enqueueMany` takes the payloads of one task](decisions/enqueue/many-of-one-task.md), rather than items of several tasks.
- [A key at most once per `enqueueMany`](decisions/enqueue/distinct-keys-in-many.md), rather than the last item of a key winning.
- [`enqueueMany` inserts in the order of its items](decisions/enqueue/many-insert-order.md): concurrent calls with keys in different orders can deadlock.
- [The SQL function copies the statement of the core](decisions/enqueue/sql-function-copies-the-statement.md), which a test compares with it, rather than the core calling the function.
- [The SQL function binds its table at its creation](decisions/enqueue/sql-function-binds-its-table.md): a SQL-standard body, with its checks in a second function.
- [Items append by a function of the schema](decisions/enqueue/batch-function.md), which locks its key and reads the open batch in a snapshot of its own, rather than by one statement of the core.
- [`enqueueItems` enqueues the items of a batch task](decisions/enqueue/items-method.md), rather than `enqueue` of either kind resolving to an array.
- [Another `maxItems` seals the open batch](decisions/enqueue/resize-seals-open-batch.md), rather than rejecting the enqueue.
- [A batch job that takes no more items has `sealed` beside its state](decisions/enqueue/sealed-column.md), which the unique index of the open keys leaves out, rather than a state of its own.
- [A merge keeps the higher priority](decisions/enqueue/merge-keeps-higher-priority.md), so no enqueue lowers the priority of a pending job, rather than taking it by the key mode as the other options.

## Schedules

- [A durable cursor for each schedule](decisions/schedules/occurrence-cursor.md).
- [One job per recovery window](decisions/schedules/one-job-per-recovery-window.md).
- [One definition per schedule ID](decisions/schedules/one-definition-per-id.md): a changed definition takes a new ID.
- [A schedule gives the scopes of a scoped task](decisions/schedules/scopes-of-a-schedule.md), and enqueues in each of them under one cursor, rather than a dispatcher task of the application or a cursor per scope.
- [The function of the scopes runs outside the transactions of the check](decisions/schedules/scopes-outside-the-transaction.md): one decides under the lock that an enqueue is due, and one enqueues as of the time of the first.

## Claiming

- [Queue mutex by a unique index](decisions/claiming/queue-mutex-index.md).
- [A busy queue head skips the queue](decisions/claiming/busy-queue-head.md).
- [Queue scan by a loose index scan](decisions/claiming/queue-scan.md).
- [Slots split between jobs with and without a queue](decisions/claiming/slot-split.md).
- [Claiming by levels after a peek](decisions/claiming/priority-levels.md): a loose index scan finds the top priority of each class, and the cycle fills its slots one priority at a time, rather than claiming each class by priority.
- [A queue is as urgent as its head](decisions/claiming/queue-urgency-of-head.md), rather than as its most urgent ready job.
- [The next run time by a read of its own, by an index of the task](decisions/claiming/next-run-time-read.md): a cycle that ends with free slots reads the first run time of each task of the worker within the poll interval by an index on `(task, run_at)` of pending rows, rather than the first 50 run times of each priority, a short check or a wake at the 50th when they are of other tasks, a read until the first job of the worker, an index of deferred jobs only, the peek reading it, or the next run time of any task.

## Drivers

- [Typed table queries for simple worker mutations](decisions/drivers/worker-orm.md).
- [Hand-written worker statements are kern-orm templates](decisions/drivers/worker-templates.md), rather than SQL text with parameters cast from text.
- [Parameters and results as text](decisions/drivers/text-values.md).
- [A transaction owns its connection](decisions/drivers/transaction-connection.md): a worker needs a pool.
- [Enqueues through the client of the application](decisions/drivers/executor.md): its results are read by position, as text.
- [The worker runs on the drivers of kern-db](decisions/drivers/kern-db-drivers.md): kern-jobs exposes the drivers supplied by kern-orm through its own subpaths.
- [The worker takes a driver, not the database of the application](decisions/drivers/worker-takes-driver.md): its transactions stay out of those of the application.

## Migrations

- [kern-jobs applies its own migrations](decisions/migrations/own-history.md), on a driver of kern-db rather than on the client of the application.
- [The application calls `migrateJobs`, and a worker only checks](decisions/migrations/explicit-call.md): a worker does not migrate at its start.

## Notifications

- [An installation turns the notifications on](decisions/notifications/opt-in.md), rather than every installation paying for `NOTIFY` in the commits of its producers.
- [`migrateJobs` sets the notifications, and a call without the option keeps them](decisions/notifications/set-by-migrate-jobs.md), rather than every call setting them and one without the option turning them off.
- [Triggers send the notifications](decisions/notifications/triggers.md), for every writer of the job table, rather than `pg_notify` in each statement.
- [One channel, with the schema as the payload](decisions/notifications/one-channel.md), rather than a channel of each schema.
- [Notifications are spaced after a notification that finds no job](decisions/notifications/spacing.md) by 50 ms, which bounds the cycles of idle workers under the enqueues of other tasks.

## Settlement

- [Merge on failure by the key mode of the pending job](decisions/settlement/merge-on-failure.md).
- [The worker retries a settlement after connection loss](decisions/settlement/worker-retries-settlement.md): a job keeps its slot until then.
- [A job interrupted by stop returns without spending its attempt](decisions/settlement/requeue-on-stop.md): an error after the abort counts as an interruption unless it is a `TerminalError` or a `RetryError`.
- [When it gives up, stop leaves the jobs of running handlers to their leases](decisions/settlement/stop-timeout-leaves-claims.md), rather than failing or requeuing them at once.
- [A batch handler reports its failed items by a thrown error, recorded as text](decisions/settlement/partial-batch-failure.md), rather than a returned result of each item or a column of their errors.
- [A terminal failure inserts an ordinary job that runs `onFailure`](decisions/settlement/failure-jobs.md), stamped by the claim, rather than a callback in the worker, a table of deliveries, a state of the failed row, or a failure task that the application defines.

## Tasks

- [Static options in `defineTask`, options of a payload in `withOptions`](decisions/tasks/definition-shape.md).
- [The key of a payload comes from `withKey`](decisions/tasks/with-key.md), of a payload or of an item, rather than from `withOptions`, and a key of the enqueue replaces it.
- [The lease and the backoff are code of the task](decisions/tasks/worker-settings.md): the row stores neither.
- [Handlers decide terminal errors and retry delays by error classes](decisions/tasks/handler-errors.md).

## Transfer

- [A transferred job is enqueued anew](decisions/transfer/re-enqueue.md), with the options of its task, rather than copied with its attempts, key, queue, and priority.
- [The transfer deletes the jobs it moves and leaves the others](decisions/transfer/leave-unavailable-jobs.md), rather than rejecting while it runs a job; it drops the schema of Graphile Worker only by an option, once no job stays.
- [The transfer keeps a pending job that it did not insert](decisions/transfer/keep-pending-jobs.md), rather than merging into it as any enqueue does or changing how `keep` merges.

## Leases

- [Fencing by a claim id](decisions/leases/claim-id-fencing.md).
- [Heartbeats on a connection of their own](decisions/leases/heartbeat-connection.md).
- [Heartbeats skip locked rows](decisions/leases/heartbeat-skips-locked-rows.md): a busy claim is neither extended nor lost.
- [Ownership by the claim, not the lease](decisions/leases/ownership-by-claim.md).
- [The reaper detaches instead of merging](decisions/leases/reaper-detaches.md).
- [The reaper bounds its wait and leaves the blocked row](decisions/leases/reaper-bounds-its-wait.md).
- [A worker returns the jobs of its id under a lock of the id](decisions/leases/worker-id-lock.md): a worker that starts with the id of an ended worker returns its jobs without waiting for their leases.

## Administration

- [A retry keeps both jobs when a pending job of its key exists](decisions/administration/retry-keeps-both-jobs.md), in every key mode.
- [A retry gives a full budget of attempts](decisions/administration/retry-resets-attempts.md), and no backoff.
- [A retry updates the row in one statement on the client of the application](decisions/administration/retry-updates-the-row.md): an enqueue that adds a new pending job of the key at the same time can make it fail with `23505`.
- [An application deletes jobs from SQL by a statement of its own](decisions/administration/delete-from-sql.md), with a condition on their state, rather than by SQL functions of the schema: the columns of its conditions bind later migrations.
- [The scope of the jobs API limits administration](decisions/administration/scope-limits-administration.md): without a scope, to unscoped jobs; `ALL_SCOPES` reaches every scope.
- [Metrics read a summary view](decisions/administration/summary-view.md), not the columns of the job table.
- [A single-column index serves reads of one scope](decisions/administration/scope-index.md), saving space over `(scope, id)`, which also orders jobs by ID within a scope.

## Worker

- [A later signal forces the stop only once 2 seconds have passed since the first](decisions/worker/signal-window.md): a doubled Ctrl+C joins the stop, also during the cleanup of the application.
- [The default poll interval follows the subscription](decisions/worker/poll-interval-by-subscription.md): 30 seconds while the worker listens and a second otherwise, rather than by the setting of the installation, and a check a second later after a cycle that left ready jobs, rather than a notification when a queued job ends.

## Testing

- [Tests on the sources](decisions/testing/package-tests-on-sources.md): the tests resolve the package name to `src/`, and the package tests check the packed package as a consumer installs it, rather than every test on the built package.
- [The test double of the jobs API keeps its jobs in memory](decisions/testing/in-memory-double.md), not in the job table of the transaction of the test.
