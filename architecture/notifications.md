# Notifications

A job that commits can wake the workers of its installation: triggers of the job table send a PostgreSQL notification, and a worker that listens starts a claim cycle instead of waiting for its next poll.

A notification is a hint: PostgreSQL decides what a claim takes, no job needs a notification to run, and the poll of each worker finds the jobs that notifications miss ([Accepted limitations](#accepted-limitations)).
An installation sends none until `migrateJobs` turns them on, since they cost its producers ([decision](../decisions/notifications/opt-in.md)).

## Triggers

The migration `0011_job_notifications` creates the trigger function `notify_job` and two row triggers of the job table, and disables both triggers in its transaction, so that no write fires them before an installation turns them on.

- `notify_job` sends `pg_notify('kern_jobs', TG_TABLE_SCHEMA)`.
- `job_notify_insert` fires after an insert of a pending job.
- `job_notify_update` fires after an update of `state`, `run_at`, or `queue` that leaves the job pending and has returned it to pending, moved its run time earlier, or changed its queue.

Enabled, they fire when a write makes a job claimable sooner: an insert, also by the SQL functions and the transfer, a return to pending by fail, requeue, the reaper, or a retry, a run time that moves earlier, such as by `replace` or a batch that fills, and a change of the queue.
They do not fire for a claim, a heartbeat, a complete, a terminal failure without a failure job, a delete, a `keep`, a raise of the priority, or a run time that moves later, such as by a debounce: the statement sets none of the three columns, or the condition is false.

- PostgreSQL delivers a notification when its transaction commits, drops it at a rollback, also of a savepoint, and folds the notifications of a transaction that have the same channel and payload into one, so an enqueue of many jobs sends one.
- The triggers send it rather than each statement of the core, so that the rule holds for every writer of the table ([decision](../decisions/notifications/triggers.md)).
- `notify_job` runs as the role of the write, which must have `EXECUTE` on `pg_notify`, as `PUBLIC` has by default.
- A migration that changes the triggers must keep their modes: it changes `notify_job` by `replaceFunction`, which leaves the triggers, and one that recreates a trigger must restore its mode.

## Channel

The channel is `kern_jobs` in every installation, `notificationChannel` of `worker/notifications.ts`, and the payload is the PostgreSQL schema of the job table, so it follows a rename of the schema; a worker ignores a payload that is not its schema ([decision](../decisions/notifications/one-channel.md)).

- An application must not use the channel `kern_jobs` for notifications of its own: its listeners would get those of kern-jobs, and a notification of its own with the schema of an installation as its payload would wake the workers.
- A worker treats nothing in a notification as a fact about a job, so a notification that another role sends costs a claim cycle.

## Setting of an installation

`notifications` of [`migrateJobs`](migrations.md#migratejobs) sets whether the jobs of the schema notify, on every call: `true` turns the notifications on, and `false`, `undefined`, or a call without the option turns them off ([decision](../decisions/notifications/set-by-migrate-jobs.md)).

- Every call of `migrateJobs` for a schema must pass the same value, since the latest call decides: a call without the option turns off the notifications that another call turned on.
- A value other than a boolean or `undefined` throws `TypeError` before a statement runs.
- After the migrations, also when none was pending, `setNotifications` of `migration/migrate.ts` reads the modes of the two triggers by `readTriggerModes` of kern-migrations, which reads the catalog alone and takes no lock, and sends nothing more when they are as the call asks.
- Otherwise it sets the modes that differ in one `ALTER TABLE` of `buildTriggerModesSql`, which names only these triggers, so the triggers of the application on the job table keep their modes.
  - `true` enables a trigger that is disabled or fires for replicas only, and keeps one that fires for ordinary writes, so a trigger that the owner set to `ALWAYS` stays so.
  - `false` disables every trigger that is not disabled.
  - `true` rejects with an `Error` that names a trigger that the job table lacks, such as one that was dropped, before it locks or alters the table: a worker listens only when both fire, so the other alone would cost the producers and wake no worker.
  - `false` skips a trigger that the job table lacks, which sends nothing.
- Before the `ALTER TABLE`, it locks the job table in `SHARE ROW EXCLUSIVE` mode, the lock of that statement, and reads the modes again, so that calls at once with the same value alter the table once, and a mode that another session set meanwhile is kept.
  The lock waits for the transactions that write the table and blocks those that follow until its transaction ends, which is why a call that changes nothing takes none.
  This holds for a call whose second read sees what committed before it, as over a driver and in a transaction at `READ COMMITTED` ([Accepted limitations](#accepted-limitations)).
- It reads and alters on the database of the target of `migrateJobs`, in its current transaction, if any, so the setting commits or rolls back with a transaction of the application, as the migrations do; over a driver, it runs in a transaction of its own after the migrations have committed.
- The role of the call must own the job table to change the setting, as it must to migrate.
- PostgreSQL keeps the mode with the trigger, also in a dump.

A worker reads the setting once, with [the check of its schema](migrations.md#check-of-a-worker): the jobs notify when both triggers fire for ordinary writes, enabled or `ALWAYS`.
So after a change of the setting, the workers must restart to follow it: one that started with the notifications off polls until then, and one that listens keeps its subscription, which gets nothing once they are off.

## Subscription of a worker

Once the check of its schema passes and tells that the jobs notify, a worker that has tasks and has not begun to stop subscribes to the channel by `listen` of its driver ([Drivers](drivers.md#connections-of-the-worker)).

- A driver that cannot listen throws `ListenNotSupportedError`, and the worker polls without a report.
- Any other error that `listen` throws, and every error that the driver reports to the subscription, such as of a lost connection or a failed reconnection, is the event `listen-error`, which `startWorker` gives `onError` with the source `listen`; the worker keeps its claims and polls, and neither `ready` nor `state` changes.
  The driver tries again after an error that it reports, and the worker does not call `listen` again after one that it throws.
- The driver owns the listening connection and its reconnection; the worker never closes the driver.
- Each time the subscription takes effect, after its first `LISTEN` and after a reconnection, the worker reports `listening` and wakes its claim loop at once, which finds the jobs that committed before the subscription or while its connection was lost.
- While the subscription is in effect, the claim loop sleeps the listening poll interval, and an error of the subscription in effect wakes it ([Worker](worker.md#poll-intervals-by-the-subscription)).
- A notification whose payload is the schema of the worker wakes the claim loop by the [spacing](#spacing).
- When `stop` begins, also one that is forced, the worker closes the subscription within the call and cancels the wake that the spacing has set.
- A worker without tasks, a worker of an installation that has the notifications off, and a runtime without a check of its schema do not subscribe.

## Spacing

Every wake goes through the claim loop of `worker/loop.ts`, which runs one round at a time and starts one more round after a wake during a round, so no source runs a cycle of its own, and a round keeps its checks of the free slots, the heartbeat, and the stop.

`createNotificationWake` of `worker/notifications.ts` paces the wakes of notifications, by a spacing of 50 ms, `defaultNotificationSpacing` of `worker/runtime.ts`, which is an option of the runtime and not of `startWorker` ([decision](../decisions/notifications/spacing.md)):

- A round that a notification started and that claimed nothing starts a spacing, which lasts 50 ms from the start of that round.
- A round that another source started and that claimed nothing keeps the spacing as it is: it starts none, so a poll delays no notification by itself, and ends none, so while no round claims, the notifications start at most one round per spacing, whatever the other sources start.
- A round that claimed a job ends the spacing, whatever started it.
- A notification that arrives while the loop sleeps starts a round at once, unless a spacing lasts; then one wake is set for the end of the spacing, and the notifications until then add none.
- A notification that arrives while a round runs waits for its end, since only then the worker knows whether it claimed a job: the next round starts at once, or at the end of the spacing that lasts then.
  It is not dropped, since its job may have committed after the snapshot of the statements of the round.
- A round that another source starts serves the notifications that wait, since its first statement reads what they committed, so it cancels the wake that is set.
- A freed slot, a subscription that takes effect, a recovered heartbeat, the [next run time](claiming.md#next-run-time) that the round before read, and the poll interval start a round whatever the spacing.
- A round that fails, or that sends no claim statement, such as without a free slot, counts as one that claimed nothing.

## Costs

What turning the notifications on costs an installation, which the user documentation states:

- PostgreSQL takes a lock at the commit of a transaction that sent a notification and holds it until the commit ends, so such commits run one at a time across the cluster ([source](https://github.com/postgres/postgres/blob/REL_18_4/src/backend/commands/async.c)).
- A transaction in which a trigger sent a notification cannot be prepared for a two-phase commit, which PostgreSQL rejects after `NOTIFY`.
- A session that listens and stays in a transaction keeps the queue of notifications from being trimmed, and a full queue fails the commits that notify, with the writes of the application in them; the listening connection of a driver runs no transaction.
- Each driver whose workers listen holds one more connection, outside its pool, which the workers of a process on that driver share.
- Every listening worker of the database gets every notification, and runs a claim cycle for each one of its schema that the spacing does not fold, also for a job of a task that it does not implement.

## Accepted limitations

The poll finds these:

- The next job of a queue whose active job ends, when the worker that ran it does not claim it, such as one that implements another set of tasks or stops: a complete sends no notification.
- A due job that a producer held locked while a cycle passed it, when the producer leaves it due without moving it earlier, such as by `keep`.
- The notifications sent while the listening connection is lost, until the subscription listens again and wakes the worker; without `pollInterval`, a worker polls every 30 seconds until its driver reports the loss, such as of a connection that the network dropped without closing it.
- The jobs of an installation whose notifications were turned on while a worker ran, until that worker restarts, and of one whose notifications were turned off while a worker listened, which without `pollInterval` polls every 30 seconds until it restarts.
- A job due later behind 50 run times of other tasks of its priority and class, due before it or at the same time, which the [read of the next run time](claiming.md#next-run-time) does not take; without `pollInterval`, it waits up to 30 seconds between the polls of a worker that listens.

Other limitations:

- Calls of `migrateJobs` for a schema must not run at once with different values, so one deployment changes the setting: they leave either value, whatever the order of their commits.
- A call in a transaction of the application at `REPEATABLE READ` or `SERIALIZABLE` that has run a statement reads the modes of the snapshot of the transaction, also after the lock.
  So after another session has changed the setting, it may change nothing, lock and alter the table again for the value that the other has set, which leaves that value, or alter a trigger that another session has altered meanwhile.

## Tests

- `sql/job-notifications.test.ts` checks which writes send a notification, on the schema of the history, by a subscription of its own: `recordNotifications` of `test-harness/notifications.ts` tells that a write sent none by a notification that it sends after the write and waits for, since notifications arrive in the order of their commits.
  On a private cluster with `max_prepared_transactions`, it checks that a transaction that enqueued can be prepared and committed after the notifications were turned off, and cannot be prepared while they are on.
- `migration/migrate.test.ts` checks the setting, and `worker/notifications.test.ts` the spacing.
- `worker/runtime.test.ts` checks the subscription and the wakes on a driver that `watchDriver` of `worker/test-harness.ts` wraps, with a poll interval of 30 seconds, which tells a wake of a notification or of a run time from the poll, and the poll intervals by the subscription, also through a proxy that refuses the reconnection of the listening connection.
- `worker/faults/restart.test.ts` checks that a worker listens again after a restart of the server, and that a job that commits while it is idle then starts long before its poll.
- `tests/worker.test.ts` checks through the public API, on each driver, that a job that commits starts long before the poll, also on a worker of a role that cannot alter the job table, and the peeks of idle workers without `pollInterval`, the next job of a queue that another worker ran, and a delayed job, while they listen.
- `worker/notifications.bench.ts` measures the delay of dispatch, the claim cycles of idle workers by the spacing, and the commits a second of producers with the triggers disabled and enabled.

## Open questions

- The cost of the notifications to producers is measured only on one virtual machine and one version of PostgreSQL, whose virtual disk commits about 150 times a second from one connection; a disk with a faster flush raises the rate that the commits that notify share.
