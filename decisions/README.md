# Decisions

Trade-offs between designs of kern-jobs: what each decision chose, the alternatives it weighed, their measured costs, and the other projects that chose an alternative.
Architecture states the chosen designs and links each decision from the contract of its design.

Measurements come from one machine without network, so they compare designs rather than promise throughput.

## Enqueue

- [Keys unique per scope and task](enqueue/key-per-task.md).
- [A task is scoped, and the jobs API gives the scope](enqueue/scope-of-jobs-api.md): a string or a function of the current request.
- [`keep` locks the pending row](enqueue/keep-locks-pending-row.md): every `keep` writes a row version.
- [`replace` keeps attempts](enqueue/replace-keeps-attempts.md).
- [`maxWait` bounds the computed run time](enqueue/max-wait-bounds-run-at.md), not the claim.
- [A debounce window opens at its first debounce event, and its run time never moves backwards](enqueue/debounce-window.md).
- [`enqueueMany` takes the payloads of one task](enqueue/many-of-one-task.md), rather than items of several tasks.
- [A key at most once per `enqueueMany`](enqueue/distinct-keys-in-many.md), rather than the last item of a key winning.
- [`enqueueMany` inserts in the order of its items](enqueue/many-insert-order.md): concurrent calls with keys in different orders can deadlock.
- [The SQL function copies the statement of the core](enqueue/sql-function-copies-the-statement.md), which a test compares with it, rather than the core calling the function.
- [The SQL function binds its table at its creation](enqueue/sql-function-binds-its-table.md): a SQL-standard body, with its checks in a second function.
- [Items append by a function of the schema](enqueue/batch-function.md), which locks its key and reads the open batch in a snapshot of its own, rather than by one statement of the core.
- [`enqueueItems` enqueues the items of a batch task](enqueue/items-method.md), rather than `enqueue` of either kind resolving to an array.
- [Another `maxItems` seals the open batch](enqueue/resize-seals-open-batch.md), rather than rejecting the enqueue.
- [A batch job that takes no more items has `sealed` beside its state](enqueue/sealed-column.md), which the unique index of the open keys leaves out, rather than a state of its own.
- [A merge keeps the higher priority](enqueue/merge-keeps-higher-priority.md), so no enqueue lowers the priority of a pending job, rather than taking it by the key mode as the other options.

## Schedules

- [A durable cursor for each schedule](schedules/occurrence-cursor.md).
- [One job per recovery window](schedules/one-job-per-recovery-window.md).
- [One definition per schedule ID](schedules/one-definition-per-id.md): a changed definition takes a new ID.
- [A schedule gives the scopes of a scoped task](schedules/scopes-of-a-schedule.md), and enqueues in each of them under one cursor, rather than a dispatcher task of the application or a cursor per scope.
- [The function of the scopes runs outside the transactions of the check](schedules/scopes-outside-the-transaction.md): one decides under the lock that an enqueue is due, and one enqueues as of the time of the first.

## Claiming

- [Queue mutex by a unique index](claiming/queue-mutex-index.md).
- [A busy queue head skips the queue](claiming/busy-queue-head.md).
- [Queue scan by a loose index scan](claiming/queue-scan.md).
- [Slots split between jobs with and without a queue](claiming/slot-split.md).
- [Claiming by levels after a peek](claiming/priority-levels.md): a loose index scan finds the top priority of each class, and the cycle fills its slots one priority at a time, rather than claiming each class by priority.
- [A queue is as urgent as its head](claiming/queue-urgency-of-head.md), rather than as its most urgent ready job.
- [The next run time by a read of its own, by an index of the task](claiming/next-run-time-read.md): a cycle that ends with free slots reads the first run time of each task of the worker within the poll interval by an index on `(task, run_at)` of pending rows, rather than the first 50 run times of each priority, a short check or a wake at the 50th when they are of other tasks, a read until the first job of the worker, an index of deferred jobs only, the peek reading it, or the next run time of any task.

## Drivers

- [Typed table queries for simple worker mutations](drivers/worker-orm.md).
- [Hand-written worker statements are kern-orm templates](drivers/worker-templates.md), rather than SQL text with parameters cast from text.
- [Parameters and results as text](drivers/text-values.md).
- [A transaction owns its connection](drivers/transaction-connection.md): a worker needs a pool.
- [Enqueues through the client of the application](drivers/executor.md): its results are read by position, as text.
- [The worker runs on the drivers of kern-db](drivers/kern-db-drivers.md): kern-jobs exposes the drivers supplied by kern-orm through its own subpaths.
- [The worker takes a driver, not the database of the application](drivers/worker-takes-driver.md): its transactions stay out of those of the application.

## Migrations

- [kern-jobs applies its own migrations](migrations/own-history.md), on a driver of kern-db rather than on the client of the application.
- [The application calls `migrateJobs`, and a worker only checks](migrations/explicit-call.md): a worker does not migrate at its start.

## Notifications

- [An installation turns the notifications on](notifications/opt-in.md), rather than every installation paying for `NOTIFY` in the commits of its producers.
- [`migrateJobs` sets the notifications, and a call without the option keeps them](notifications/set-by-migrate-jobs.md), rather than every call setting them and one without the option turning them off.
- [Triggers send the notifications](notifications/triggers.md), for every writer of the job table, rather than `pg_notify` in each statement.
- [One channel, with the schema as the payload](notifications/one-channel.md), rather than a channel of each schema.
- [Notifications are spaced after a notification that finds no job](notifications/spacing.md) by 50 ms, which bounds the cycles of idle workers under the enqueues of other tasks.

## Settlement

- [Merge on failure by the key mode of the pending job](settlement/merge-on-failure.md).
- [The worker retries a settlement after connection loss](settlement/worker-retries-settlement.md): a job keeps its slot until then.
- [A job interrupted by stop returns without spending its attempt](settlement/requeue-on-stop.md): an error after the abort counts as an interruption unless it is a `TerminalError` or a `RetryError`.
- [When it gives up, stop leaves the jobs of running handlers to their leases](settlement/stop-timeout-leaves-claims.md), rather than failing or requeuing them at once.
- [A batch handler reports its failed items by a thrown error, recorded as text](settlement/partial-batch-failure.md), rather than a returned result of each item or a column of their errors.
- [A terminal failure inserts an ordinary job that runs `onFailure`](settlement/failure-jobs.md), stamped by the claim, rather than a callback in the worker, a table of deliveries, a state of the failed row, or a failure task that the application defines.

## Tasks

- [Static options in `defineTask`, options of a payload in `withOptions`](tasks/definition-shape.md).
- [The key of a payload comes from `withKey`](tasks/with-key.md), of a payload or of an item, rather than from `withOptions`, and a key of the enqueue replaces it.
- [The lease and the backoff are code of the task](tasks/worker-settings.md): the row stores neither.
- [Handlers decide terminal errors and retry delays by error classes](tasks/handler-errors.md).

## Transfer

- [A transferred job is enqueued anew](transfer/re-enqueue.md), with the options of its task, rather than copied with its attempts, key, queue, and priority.
- [The transfer deletes the jobs it moves and leaves the others](transfer/leave-unavailable-jobs.md), rather than rejecting while it runs a job; it drops the schema of Graphile Worker only by an option, once no job stays.
- [The transfer keeps a pending job that it did not insert](transfer/keep-pending-jobs.md), rather than merging into it as any enqueue does or changing how `keep` merges.

## Leases

- [Fencing by a claim id](leases/claim-id-fencing.md).
- [Heartbeats on a connection of their own](leases/heartbeat-connection.md).
- [Heartbeats skip locked rows](leases/heartbeat-skips-locked-rows.md): a busy claim is neither extended nor lost.
- [Ownership by the claim, not the lease](leases/ownership-by-claim.md).
- [The reaper detaches instead of merging](leases/reaper-detaches.md).
- [The reaper bounds its wait and leaves the blocked row](leases/reaper-bounds-its-wait.md).
- [A worker returns the jobs of its id under a lock of the id](leases/worker-id-lock.md): a worker that starts with the id of an ended worker returns its jobs without waiting for their leases.

## Administration

- [A retry keeps both jobs when a pending job of its key exists](administration/retry-keeps-both-jobs.md), in every key mode.
- [A retry gives a full budget of attempts](administration/retry-resets-attempts.md), and no backoff.
- [A retry updates the row in one statement on the client of the application](administration/retry-updates-the-row.md): an enqueue that adds a new pending job of the key at the same time can make it fail with `23505`.
- [An application deletes jobs from SQL by a statement of its own](administration/delete-from-sql.md), with a condition on their state, rather than by SQL functions of the schema: the columns of its conditions bind later migrations.
- [The scope of the jobs API limits administration](administration/scope-limits-administration.md): without a scope, to unscoped jobs; `ALL_SCOPES` reaches every scope.
- [Metrics read a summary view](administration/summary-view.md), not the columns of the job table.
- [A single-column index serves reads of one scope](administration/scope-index.md), saving space over `(scope, id)`, which also orders jobs by ID within a scope.

## Worker

- [A later signal forces the stop only once 2 seconds have passed since the first](worker/signal-window.md): a doubled Ctrl+C joins the stop, also during the cleanup of the application.
- [The default poll interval follows the subscription](worker/poll-interval-by-subscription.md): 30 seconds while the worker listens and a second otherwise, rather than by the setting of the installation, and a check a second later after a cycle that left ready jobs, rather than a notification when a queued job ends.

## Testing

- [The test double of the jobs API keeps its jobs in memory](testing/in-memory-double.md), not in the job table of the transaction of the test.

## Writing a decision

- Write each decision in a file of its own under its topic directory, such as `decisions/claiming/`, and list it in that topic's section of this index; add a topic only when none fits.
- Write in it the chosen design, the alternatives it weighs, their measured costs, and the other projects that chose an alternative.
- Mention another project only when its design is an alternative that the decision weighs, and name it as [comparison/README.md](../comparison/README.md#writing-a-record) describes.
- Add readable examples where they make the designs easier to compare, such as the SQL of each design.
- Record the ratios and counts that a decision relies on rather than absolute times.
- Link a decision from the contract of its design in architecture/, and keep there only that design and a reason of one clause; do not link decisions/ back to architecture/.
- In a comment beside the code of a decision, state its reason, with a measurement only when the reason rests on it.
