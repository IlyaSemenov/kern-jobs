# Wakeup without polling

Waking workers at the earliest run time of the pending jobs, and, in an installation that turns notifications on, when a job commits, by LISTEN/NOTIFY, with polling as the fallback.

The work is three changes, each a commit of its own that is useful without the next:

1. [The earliest run time](#1-the-earliest-run-time), in kern-jobs: a worker starts a job that it has seen at its run time rather than at the next poll.
2. [`listen` of the drivers of kern-db](#2-listen-of-the-drivers-of-kern-db), in the kern-orm repository, released before the third.
3. [Notifications](#3-notifications), in kern-jobs: a committed job wakes the workers of an installation that turned them on.

A change deletes its section here when it is done, with its line of this list and the links to it, and the third deletes this item, moving [what is left for later](#left-for-later) to items of their own.

## Preliminary decisions

### Hints and the fallback

- A notification and the earliest run time are hints: PostgreSQL decides what a claim takes, and no job needs a hint to run.
- `pollInterval` is the longest sleep of the claim loop, from the end of a round to the start of the next one of a worker that has a free slot and a healthy heartbeat; its default stays 1 second, and a longer default is [left for later](#left-for-later).
- It bounds neither the delay from a commit nor the delay from a run time to the start of a handler.
  Both delays include time spent running claim statements, waiting for a pool connection, and waiting for the event loop or [notification spacing](#spacing-after-a-fruitless-cycle).
  The delay from a run time also includes the time that the transaction of the enqueue stays open after it.
  The documentation promises no deadline, and states the delays that the [measurements](#measurements) give apart from the guarantees.
- The poll finds the jobs that the hints miss, which [Accepted misses](#accepted-misses) lists.

### One claim loop

Every source of a wake calls `wake` of the claim loop of `worker/loop.ts`, and none runs a cycle of its own.
The loop already runs one round at a time, starts one more round after a wake during a round, and checks the wake and starts its sleep in one synchronous step, so no wake is lost between them.

The sources are the start of the worker, a freed slot, a recovered heartbeat, which exist, and a notification, a subscription that starts to listen, and the earliest run time, which this work adds; the poll interval is the longest sleep of the loop.
A round of a worker without a free slot sends no claim statement, whatever woke it.

### The earliest run time comes from the database

The peek that finds no ready job also returns the seconds from its time to the next run time that it reads among the pending jobs after the time of the first peek of its cycle, and the round sleeps the shorter of it and the poll interval.

- The server computes the delay, `run_at` minus the time of the statement, so the clocks of the worker and the server are never compared, and the worker waits it by a timer.
- The sleep is at most the poll interval, so a far run time needs no timer in steps, and a deleted or postponed job costs one cycle that finds nothing and reads the next time.
- The peek reads at most 50 of the next run times of each priority, and takes the first of a task of the worker among them, or else the last of them when there are 50, at which time the next peek reads on.
  No index has the task, so reading until the first job of the worker would read every deferred job of other tasks, on every idle cycle.
  Taking the next run time of any task would wake each idle worker for each run time of a job of another worker's task: with 16 idle workers, 16 peeks for each such job, where polling sends 16 a second.
  The bounded read wakes a worker at the run time of its own job when that is among the 50, and otherwise once for 50 run times of other tasks of a priority.
  A probe on PostgreSQL 18.4 read the first 50 rows of each of 3 priorities twice, once by each of its two subqueries, under a generic plan, among 100,000 deferred jobs of another task and 50,000 failed ones, in 0.07 ms.
- The bound is the time of the first peek of the cycle rather than of the last one: a job that became due during the cycle at a level that the cycle had left is after the bound, so its delay is zero or negative and the next cycle starts at once; a job that was due before the cycle and that the cycle could not claim, such as behind the active job of its queue or under the lock of a producer, is before the bound and arms no timer, so it causes no loop.
- A notification carries no run time: a notification of a job that is due later makes an idle worker peek once, which reads the new earliest time.
  A payload with the run time would save that peek, but payloads that differ do not fold within a transaction, so an enqueue of many jobs would send a notification for each, and the worker would have to compare its clock with the server's.

### An installation turns the notifications on

The migration creates both notification triggers and disables them in its one transaction, so that no transaction of a producer finds them enabled, and an installation enables them: a migrated installation changes nothing for its producers until then, and its workers wake by the poll and the earliest run time.

A trigger sends the notifications of ordinary sessions when PostgreSQL has it enabled as origin or always, `O` or `A` of `pg_trigger.tgenabled`, and sends none of them when it is disabled, `D`, or enabled for replicas only, `R`.

- `migrateJobs` takes `notifications`: `true` enables both triggers, `false` disables them, and a call without it leaves them as they are, so that two applications of one installation, of which only one passes it, do not undo each other; another value throws `TypeError` before a statement runs.
  `true` enables a trigger that is `D` or `R` and leaves one that is `O` or `A`, so it keeps an `ALWAYS` that the owner set; `false` disables a trigger of any other state than `D`.
- After the migrations, it reads the state of the two triggers and alters the table only for those whose state it changes, by their names, in one statement, since `ALTER TABLE` waits for the transactions that write the table and holds those that follow; it never uses `DISABLE TRIGGER USER`, which would disable the triggers of the application on the table.
- It reads and alters on the database of its target, so inside a transaction of the application, the state commits or rolls back with it, as the migrations do.
- Processes that call it at once with the same value may each alter the table, and the later ones change nothing; a call that finds the state that it asks for alters nothing.
  Of calls at once with different values, either may come last, so the state that they leave is not determined.
- When the alter fails after the migrations committed, `migrateJobs` rejects, the migrations stay applied, and the next call that passes `notifications` sets the state.
- A process whose history is older than the schema applies no migration and still sets the state that it asks for.
- PostgreSQL keeps the state with the trigger, also in a dump.
  A later migration keeps it: it changes `notify_job` by `replaceFunction`, which leaves the triggers, and one that recreates a trigger restores its state.
- A worker reads the state once, with the check of its schema, and subscribes only when both triggers are `O` or `A`, so an installation without notifications opens no connection for them.
  After the notifications are turned on, or between a failed alter and its repeat, the workers that run poll until they restart, so they must restart to listen.
  After they are turned off, the triggers send nothing at once, and the workers go on by the poll and the earliest run time without a restart; a worker that listens keeps its subscription until it restarts.
- A disabled trigger sends nothing, so kern-jobs adds no NOTIFY to a transaction of an installation without notifications.

What turning them on costs, which the decision and the user documentation state:

- PostgreSQL takes a lock at the commit of a transaction that sent a notification and holds it until the commit ends, so such commits run one at a time across the cluster ([source](https://github.com/postgres/postgres/blob/REL_18_4/src/backend/commands/async.c)), and concurrent producers no longer share a flush of the log.
  With the triggers enabled on a workstation, 16 clients that each committed one insert reached 19,200 commits a second against 66,900 without them, and 48 clients 17,000 against 74,100; one client reached the same 10,600 either way.
- A transaction in which a trigger sent a notification cannot be prepared for a two-phase commit, which PostgreSQL rejects after NOTIFY: one that inserted a job or moved one earlier, and not one whose enqueues only merged by `keep`.
- A session that listens and stays in a transaction keeps the queue of notifications from being trimmed, and a full queue, 8 GB by default, fails the commits that notify, with the writes of the application in them.
- Each driver whose workers listen holds one more connection, outside its pool.
- The trigger function runs as the producer, which needs `EXECUTE` on `pg_notify`, as `PUBLIC` has unless the installation revoked it.

The alternatives: notifications on in every installation, as in Graphile Worker, which makes every installation pay these costs at the migration, in the transactions of its application; notifications of a task or a queue, as in pg-boss, which a trigger cannot tell without reading a setting for each row.

### Triggers send the notifications

Two row triggers of the job table call one function, which sends a notification:

```sql
create function notify_job() returns trigger language plpgsql set search_path = pg_catalog, pg_temp as $$
begin
  perform pg_notify('kern_jobs', TG_TABLE_SCHEMA);
  return null;
end $$;

create trigger job_notify_insert after insert on job
  for each row when (new.state = 'pending') execute function notify_job();

create trigger job_notify_update after update of state, run_at, queue on job
  for each row
  when (new.state = 'pending' and (old.state <> 'pending' or new.run_at < old.run_at or new.queue is distinct from old.queue))
  execute function notify_job();

alter table job disable trigger job_notify_insert, disable trigger job_notify_update;
```

- Enabled, they fire when a write makes a job claimable sooner: an insert, a return to pending by fail, requeue, the reaper, or a retry, a run time that moves earlier, such as by `replace` or a batch that fills, and a change of the queue.
- They do not fire for a claim, a heartbeat, a complete, a delete, a `keep`, a raise of the priority, or a run time that moves later, such as by a debounce: the condition is false, or the statement sets none of the three columns.
- PostgreSQL delivers a notification when its transaction commits and drops it at a rollback, also of a savepoint, and folds the notifications of one transaction that have the same channel and payload into one, so an enqueue of many jobs sends one.
- Triggers rather than `pg_notify` in each statement: the rule holds for every writer, also the SQL functions, the transfer, a statement added later, and the producers of the previous version during a deploy, where about ten statements and three functions would each have to send it, and one statement of the owner turns them on and off for all of them.
- Row triggers with `WHEN` rather than statement triggers: a claim queues no trigger event, while a statement trigger would call a function for every claim statement and needs transition tables to tell an insert from a merge.

Checked on PostgreSQL 18.4, on a table of the columns that the triggers read, by statements written for the probe rather than those of kern-jobs: an insert of 3 rows delivered one notification; `INSERT … ON CONFLICT DO UPDATE` that moved `run_at` later delivered none, and earlier one; an update to `active`, of `lease_until` alone, and of `priority` alone delivered none; a return to `pending` delivered one; a rolled-back insert and a rolled-back savepoint delivered none.
An insert of 40,000 rows took 100 to 150 ms with the triggers enabled and 90 to 120 ms without, in three noisy runs each.

### One channel, the schema as the payload

The channel is `kern_jobs` in every installation, and the payload is the name of the PostgreSQL schema of the job table, which the trigger reads as `TG_TABLE_SCHEMA`, so it follows a rename of the schema; a worker ignores a payload that is not its schema.

- The channel must not be one that the application uses: a listener of the application would get notifications that it does not expect, and its notifications would wake the workers.
- A channel named as the schema, which fits an identifier as the schema name does and needs no payload, breaks that for a schema with a common name, such as `jobs` or `events`.
- A channel of a prefix and the schema name keeps it, but a schema name of up to 63 bytes leaves no room for a prefix, so it needs a hash, computed alike in SQL and in the worker.
- One channel costs an installation the notifications of the other installations of its database, which its workers drop by the payload, and, from PostgreSQL 19, which wakes only the backends that listen to a notification, the wakes of their backends; before it, a notification wakes most of the listening backends of its database, whatever their channels ([release notes](https://www.postgresql.org/docs/19/release-19.html)).
- A worker treats nothing in a notification as a fact about a job, so a notification that another role sends with its schema costs a peek.

### kern-db gives the subscription

A driver of kern-db hides its client, so without a change of kern-db, kern-jobs would need a listener of its own over each client, with its reconnection and tests, and a second argument of `startWorker` to take it.
[The second change](#2-listen-of-the-drivers-of-kern-db) gives the drivers `listen`.

- The driver owns the connection of its subscriptions, outside its pool, and keeps it alive, so the workers of a process on one driver share one connection without a registry in kern-jobs, and a pool needs no connection for it.
- A driver without `listen`, such as a custom one, makes the worker poll.
- `startWorker` has no separate option for listening: the state of the triggers decides it, and a driver through a pooler in transaction mode is not supported for a worker in any case, since the lock of its id needs a session.

### Spacing after a fruitless cycle

A cycle is started by a notification when a notification has arrived that no earlier cycle served; a cycle serves the notifications that arrived before it started, since its first peek reads what they committed.
After such a cycle that claimed nothing, the wake of a notification waits until the spacing has passed since that cycle started; a cycle that another source starts sooner serves the notification.

- A notification that arrives while the loop sleeps starts a cycle at once, unless the latest cycle that a notification started claimed nothing and started less than the spacing ago; then one wake is set for the end of that spacing, and the notifications until then add none.
- A notification that arrives while a cycle runs is remembered, and the decision waits for the end of that cycle, since only then the worker knows whether it claimed a job: the next cycle starts at once after a cycle that claimed one, and otherwise as for a notification that arrives during the sleep.
  Waking the loop at once would start a cycle after every cycle for as long as notifications arrive, and dropping the notification would miss a job that committed after the snapshot of the peek.
- A cycle that starts for another reason serves the notifications that wait, so it cancels the wake that is set.
- A freed slot, the earliest run time, a subscription that starts to listen, a recovered heartbeat, and the poll interval start a cycle whatever the spacing, and `stop` cancels the wake that is set.
- A cycle that fails counts as one that claimed nothing.

What it is for: every listening worker gets every notification, so a job that one worker claims costs each other idle worker a cycle that claims nothing, and so does every enqueue of a job that is due later; without the spacing, an idle worker runs such cycles one after another for as long as notifications arrive.

The spacing is an option of the runtime and not of `startWorker`, 50 ms until the [measurements](#measurements) of 0, 10, 25, 50, and 100 ms choose it.

### Accepted misses

The poll finds these, and the third change records them as accepted limitations:

- The next job of a queue whose active job ends, when the worker that ran it does not claim it: it implements another set of tasks, its free slot went to a job of a higher priority, or it stops.
  A complete sends no notification, since it would wake every idle worker at each completion of a queued job, mostly for a job that the completing worker claims itself.
- A due job that a producer held locked while a cycle passed it, when the producer leaves it due without moving it earlier, such as by `keep`.
- A job whose run time a producer moves later in a transaction that is still open when the earlier time passes: the worker that woke then found it locked, and no notification follows the commit.
- Notifications sent while the subscription reconnects; the cycle that the subscription starts when it listens again finds their jobs.

## 1. The earliest run time

A worker starts a job that an earlier cycle saw at its run time: a delayed job, a retry after its backoff, a debounced job.
A job that commits after the last cycle, with a run time before the next one, still waits for the next cycle, which the poll starts at the latest, until the notifications of the third change.

- `peekLevels` of `worker/db/claim.ts` takes `dueAfter`, the time of the first peek of its cycle, which the first peek omits and reads as its own time, and returns its own time and `nextDueDelay`: the seconds from its time to the earliest of the run times that the bounded read gives for each priority of both classes, or `null` without one.
  `dueAfter` must not be later than the time of the first peek; an earlier one, such as truncated to milliseconds, only adds a cycle.
- The statement computes `nextDueDelay` only in a peek that returns no ready level of either class: a `CASE` over a subquery, which PostgreSQL does not execute for another branch.
  It computes the two levels once, in a subquery that `OFFSET 0` fences, which the select list and the `CASE` both read.
  So a cycle that fills its slots never computes it, and a cycle that claims with a slot left computes it once, in the peek that ends it.
- The subquery is a loose index scan over the priorities of the pending rows of each class, as `topLevelSql` is, that visits every priority and reads of each at most 50 rows after `dueAfter` in the order of `run_at`, by `job_plain_ready_idx` or `job_queue_priority_idx`: the first of a task of the worker, or else the 50th; a plain `min(run_at)` would read every deferred row, since the priority leads both indexes.
  The bound is a constant of `worker/db/claim.ts`.

  ```sql
  with recursive levels(priority, run_at) as (
    (select p.priority, <next run time of p.priority>
     from (select j.priority from job j where <pending of the class> order by j.priority desc limit 1) p)
    union all
    select n.priority, <next run time of n.priority>
    from levels l, lateral (
      select j.priority from job j where <pending of the class> and j.priority < l.priority order by j.priority desc limit 1) n
  )
  select min(run_at) from levels
  ```

  where the next run time of a priority is

  ```sql
  coalesce(
    (select s.run_at
     from (select r.run_at, r.task from job r
           where <pending of the class> and r.priority = <priority> and r.run_at > <dueAfter>
           order by r.run_at limit 50) s
     where s.task = any(<tasks>)
     order by s.run_at limit 1),
    (select r.run_at from job r
     where <pending of the class> and r.priority = <priority> and r.run_at > <dueAfter>
     order by r.run_at offset 49 limit 1))
  ```

- `claimCycle` passes the time of its first peek to the later ones, and reports `nextDueDelay` of the peek that ends it without a ready level through a new option, `onIdle`, beside `onClaim`; its result stays the array of claims that its callers read.
  A cycle that fills its slots, or that `proceed` ends, calls no `onIdle`.
- The round of the claim loop of `worker/runtime.ts` returns one of three:
  - nothing, when `onIdle` was not called or got `null`, as in an installation without a pending job, so the loop sleeps the poll interval;
  - zero, for a `nextDueDelay` that is not positive;
  - otherwise the shorter of the poll interval and `nextDueDelay`, rounded up to a millisecond, since a timer that fires early costs a cycle.

Tests:

- `worker/db/claim.test.ts`, on virtual time: `nextDueDelay` is the delay of the earliest job of the tasks of the worker across priorities and classes; it skips a job of another task before it among the first 50 of its priority, and of two jobs of the worker among them takes the earlier; with 50 jobs of other tasks first, it is the delay of the 50th, and with fewer and no job of the worker, `null`; it is `null` without a pending job after `dueAfter`, and zero or negative for a job between `dueAfter` and the time of the peek; a due job that the cycle cannot claim, behind the active job of its queue, gives none.
- `claimCycle` calls `onIdle` when it ends with free slots and not when it fills them; with a pause at `claim_plain`, a job inserted due at a higher priority after the first peek makes `onIdle` get a delay that is not positive.
- `worker/runtime.test.ts`, with a poll interval of 30 seconds and a window of a few seconds, which tells the timer from the poll: a job due in a fraction of a second that exists at the start begins within the window; a retry begins within the window after the end of its backoff; in an installation without a job, and with a due job behind the active job of its queue, the driver of the test, which counts the statements labeled `claim:peek`, sees none within the window after the peek that ended the first cycle.

Checks and their criteria:

- The tests, and `src/worker/fuzz.test.ts` with several seeds.
- The plans of the whole peek, generic and custom, by `EXPLAIN (ANALYZE, BUFFERS)`, for a cycle that fills its slots and for a cycle that claims one job with two free slots, among 100,000 deferred jobs of the tasks of the worker and of other tasks, at 1 and at 100 priorities, beside 100,000 failed jobs: the subquery is `never executed` in a peek with a ready level, each level is computed once, and each of the two reads of the subquery takes at most 50 rows of each priority and class.
  If a plan reads more, stop and report it.
- The comparison of revisions of [development/testing.md](../development/testing.md#benchmarks), for `src/worker/worker.bench.ts` and the peek of `src/worker/db/operations.bench.ts`: compare the medians of the rounds, which interleave the two revisions, report the range of each, and investigate a change for the worse that repeats when the comparison is run again: a lower median of the jobs a second of `worker.bench.ts`, and a higher median of the time of the peek, whose buffers tell a change of its plan.
- Workers of different tasks: 1 and 16 idle workers of one task beside a worker of another that runs 10,000 jobs with run times 5 ms apart, enqueued before the measurement.
  Count the cycles of the idle workers, which should be about one for 50 run times each, and the time of the database that their statements take together.
  If it is more than the time that the statements of the worker that runs the jobs take, stop and report the numbers.
  The candidates then are a partial index of the pending rows on `(task, run_at)`, which gives the run time of each task by one probe, and one on `run_at`, which bounds the read across the priorities; add neither without a comparison of what it adds to an enqueue, a claim, a settlement, and the size of the indexes of the table.

Documentation: the claim cycle and its limitations in `architecture/claiming.md`, the slots, the claiming, and the option `pollInterval` in `architecture/worker.md`, the JSDoc of `pollInterval` of the options of `startWorker`, the sentence of the poll in `docs/workers/index.md`, a decision for the bounded read of the run times against the next run time of any task and against an index with the task, and a changeset.

## 2. `listen` of the drivers of kern-db

A change of kern-db in the kern-orm repository, released with kern-orm before the third change.

```ts
interface Driver {
  /**
   * Subscribes to the notifications of a channel on a connection that the driver keeps for its subscriptions, outside its pool.
   * Throws `TypeError` for a channel that is not a well-formed string of 1 to 63 bytes in UTF-8 without U+0000.
   */
  listen?(channel: string, handlers: ListenHandlers): Subscription
}

interface ListenHandlers {
  /** Receives the payload of each notification, the empty string for one without a payload. */
  onNotification(payload: string): void
  /** Called each time the subscription starts to receive notifications: after its first LISTEN, and after each LISTEN that follows a lost connection, when it may have missed notifications. */
  onListening?(): void
  /** Receives the error of a connection or a LISTEN that failed, when the driver learns of it; the driver tries again. */
  onError?(error: unknown): void
}

interface Subscription {
  /** Stops the subscription at once: no handler is called after the call. */
  close(): void
}
```

- `listen` returns at once, and the driver connects and subscribes in the background; after a failed first LISTEN or a lost connection, it tries again after a delay, until `close`.
  Where the driver sets the delay, it grows to a bound; postgres.js sets the delay of its reconnections by `backoff` of the client, which may be constant.
- `listen` rejects a channel that PostgreSQL would not listen to as given, before it connects: an empty one, one with U+0000 or a lone surrogate, which encoding as UTF-8 replaces, and one longer than 63 bytes, which PostgreSQL truncates, while a client matches a notification by the name as given.
- `onListening` is called for each subscription when it starts to receive notifications, also for one of a channel that the driver already listens to.
- `close` returns at once and never throws, also before the first LISTEN completes and while the connection is lost: the driver stops calling the handlers and trying again, and ends the LISTEN on the server when its connection allows; a second `close` does nothing.
- What a closed subscription leaves to finish, such as a LISTEN in flight or the UNLISTEN of its channel, must not end or disturb a later subscription of the same channel.
- The subscriptions of a driver share one connection, which the driver opens for the first; it may keep the connection after the last subscription closes, and closes it at `close` of the driver, which closes every subscription.
- A driver without a subscription does not keep the process alive by that connection, and sets no timer of its own.
  A delay of a reconnection that postgres.js set before the last subscription closed runs out, since `sql.listen` gives no handle of its timer, and `close` of the driver ends it.
- A handler that throws breaks neither its subscription nor the others.
- The contract promises no report of a failed reconnection: `onError` gets what the driver learns of.
- The driver of postgres.js maps it to `sql.listen`, which keeps a connection of its own until the client ends, also after the last `unlisten`, when it no longer keeps the process alive, and subscribes again after a loss without reporting a failure; the driver retries the first LISTEN itself, since `sql.listen` rejects it without a retry and gives no `unlisten` before it completes.
- The driver of node-postgres opens a client of the constructor and the options of its pool, as the pool does, with TCP keepalive, listens on it, and reconnects by itself at `error` and `end` of the client.
  It passes the options of the pool as they are, or a copy with their property descriptors: the pool keeps `password` non-enumerable, so a spread of the options loses it, and the key of `ssl` non-enumerable, so a spread of `ssl` loses that; a `password` that is a function is called at each connection.
  `connectionTimeoutMillis` of the options bounds an attempt only when it is positive, and it is 0 by default, so `close` of the driver ends an attempt in flight by itself.
  The types of `pg` omit `Client` of a pool, so the driver relies on it as an implementation detail and states so, and neither `onConnect` of the options of the pool nor its `connect` event runs for this client, which the documentation of the driver states.
- The contract tests of the drivers, on Node.js and Bun: a notification after `onListening`, its payload and the empty one, only committed ones, two subscriptions of a channel, each with its `onListening`, and of two channels, a channel that needs quoting and the channels that it rejects, also one with a lone surrogate, a handler that throws, `close` of one subscription of a channel while another stays, a second `close`, `close` before the first LISTEN completes, after it, during a reconnection, and with a server that refuses connections, a subscription closed before its LISTEN completes and another of the same channel opened before it does, which then receives, `close` of the driver with open subscriptions and with a connection attempt in flight that no timeout bounds, a process that ends by itself after its last subscription closes with a live server, and after `close` of its driver during a reconnection, a new `onListening` and delivery after `pg_terminate_backend` of the listening backend, also when it ends the first LISTEN, and `onError` with a server that refuses connections; for node-postgres, a pool with a password, with a password function, and with TLS.

kern-migrations has no helpers of triggers; `createTrigger`, `dropTrigger`, and one that enables or disables a trigger would replace the steps of SQL of the migration of the third change, which writes them as SQL until then.

## 3. Notifications

- A migration creates `notify_job` and the two triggers, and disables them, as [Triggers send the notifications](#triggers-send-the-notifications) writes, with a `down` that drops them; the map of `architecture/README.md` names them.
  The function names no object of the schema, so it fixes its search path, as [the rule of migrations](../architecture/migrations.md#history) asks.
- `migrateJobs` takes `notifications` and sets the state of the triggers by the contract of [An installation turns the notifications on](#an-installation-turns-the-notifications-on), on the database that `getTargetDatabase` of kern-migrations gives for its target.
- `checkJobSchema` of `migration/migrate.ts` also reads whether both triggers are enabled, by one more statement, and resolves to it; the runtime takes it from `checkSchema`, and a runtime without one, as in its tests, from an option.
- The worker subscribes with `listen` of its driver after the await of that check, in the step that starts its reaper and its schedules and under the same check that `stop` has not begun, when the triggers are enabled, it has tasks, and its driver has `listen`; when `stop` begins, it closes the subscription and cancels the wake of the spacing.
- `onNotification` with the payload of its schema wakes the claim loop by [the spacing](#spacing-after-a-fruitless-cycle); `onListening` wakes it at once, which finds the jobs committed before the subscription and while it was lost.
- The runtime reports `listen` when the subscription starts to listen and `listen-error` for its failures, which `startWorker` gives `onError` with the source `listen`; neither changes `ready` or `state`, and a worker whose subscription fails keeps its claims and polls.
- The dependency on kern-orm rises to the release with `listen`.

Tests:

- The migration leaves both triggers disabled; `migrateJobs` with `notifications: true` enables both and with `false` disables both, a call without it keeps either state, a call that changes nothing sends no `ALTER TABLE`, and a trigger of the application on the job table stays enabled through all of them.
  A value that is not a boolean throws before a statement; a transaction of the application that rolls back restores the state; two calls at once with the same value both resolve and leave it; a call after one whose alter failed sets it; a call on a schema that has every migration of the history and one more, whose key is after the last of them, sets it.
  with one trigger `A` and the other `R`, `true` leaves the first `A` and makes the second `O`, and `false` disables both; a worker of an installation with one trigger enabled and one disabled does not listen.
- The triggers, enabled, in `src/sql/` on the schema of the history, by a subscription of the test: each write of the lists of [Triggers send the notifications](#triggers-send-the-notifications) sends one notification or none, through the statements of the core, the SQL functions `enqueue`, `enqueue_items`, and `retry`, the settlements, the reaper, and the transfer; one statement of many jobs sends one; a rollback and a rolled-back savepoint send none; the payload is the schema, also of a name that needs quoting and after a rename; a producer role with the privileges that the documentation asks for enqueues.
  A test tells that a write sent none by a notification of its own that it sends after the write and waits for, since notifications arrive in the order of their commits.
- The triggers, disabled: an enqueue sends none, and in the temporary cluster of `src/worker/faults/`, started with `max_prepared_transactions`, a transaction that enqueued is prepared and committed.
- The runtime, listening, with a poll interval of 30 seconds and a window of a few seconds: a committed enqueue starts its job within the window, an open transaction starts none until it commits, and a rollback none; a job enqueued with a delay after the start begins within the window after its run time; an earlier job moves the wake, a job replaced to a later time does not run early, and deleting the earliest job leaves the next one on time; a payload of another schema sends no `claim:peek`.
- The spacing, with a long one: twenty notifications of deferred jobs that all arrive before its end send two peeks, the second not before its end; a second notification that arrives while the first cycle is paused at `claim_peek` sends its peek at the end of the spacing; after a cycle that claimed a job, a notification sends a peek at once; a freed slot and a run time within the spacing are not delayed; `stop` leaves no wake.
- A lost notification: with a ready, subscribed, and idle worker, a short poll interval, and a driver of the test that drops one `onNotification`, a job that commits then starts at the next poll, with no subscription that starts to listen, freed slot, or run time in between.
- The subscription: a worker of an installation without notifications, a worker without tasks, and a worker whose driver has no `listen` call no `listen` and poll; the test of a stop during the check of the schema also sees that `listen` is not called; a stop and a forced stop close the subscription once, and no handler runs after it; after `pg_terminate_backend` of the listening backend, the worker reports `listen` again, and a job committed meanwhile starts within the window.
- One test of the runtime on the driver of node-postgres, a test of `startWorker` on each driver in `tests/worker.test.ts`, and the restart scenario of `src/worker/faults/`: the worker listens again after the restart of the server.

Checks: the tests, `src/worker/fuzz.test.ts` with several seeds, the `types` and `test:package` scripts, and [the measurements](#measurements).

Documentation:

- `architecture/`: the wake sources, the spacing, and the errors in `worker.md`; `listen` and the connection of the subscriptions in `drivers.md`; the triggers in `data-model.md` and the map; `notifications` of `migrateJobs` with its contract, the read of `checkJobSchema`, and the rule that a migration keeps the state of a trigger in `migrations.md`; the commit that notifies in `enqueue.md`; the lock of the commit, two-phase commit, and the queue of notifications in `postgresql.md`; the misses as accepted limitations.
- `decisions/`: notifications that an installation turns on against ones on in every installation; the triggers against `pg_notify` in each statement; one channel with the schema as the payload; the spacing against none; the default poll interval of 1 second against a longer one.
- `comparison/`: a topic of the wakeup, with the scenario of [Scenarios to compare](../comparison/README.md#scenarios-to-compare), from the sources of the listed versions, and its summary in `docs/comparison.md`, whose list of what kern-jobs lacks names LISTEN/NOTIFY.
- `docs/`: turning the notifications on by `migrateJobs`, what it costs the transactions of the application, and the restart of the workers that turning them on needs, in `docs/operations/updating-kern-jobs.md`, which says that `migrateJobs` changes nothing in a schema that is up to date or newer and must except the notifications that a call asks for, and in `docs/tasks/enqueue.md`, with the privilege on `pg_notify`; how a worker wakes, what `pollInterval` is, the connection of the subscription, and poolers in `docs/workers/index.md`; a card of `docs/index.md`, which says that the notifications are turned on, with a number only if it is measured.
- `backlog/published-benchmarks.md`, which keeps the latency of dispatch out of the positioning until this item.
- A changeset.

## Measurements

What the third change must pass, by benchmarks beside their modules and the comparison of revisions of [development/testing.md](../development/testing.md#benchmarks): with the notifications off, the enqueues a second of 1, 16, and 48 producers that each commit one write of a table of the application and one enqueue, `enqueueMany` of 1,000 and of 40,000 jobs, and `src/worker/worker.bench.ts` have medians that are not lower than those of the revision before, over rounds that interleave the two.
Report the range of each; a lower median that repeats when the comparison is run again is a regression to investigate, whatever the ranges.

What it reports, for the decisions and the user documentation, with the notifications off and on apart:

- The cost of turning them on, with PostgreSQL on a disk with `fsync` and `synchronous_commit` on, since the cost is the flush under the lock, which differs from the comparison of revisions: the commits a second and the median and the 95th and 99th percentiles of the time of a commit of those producers, with and without listening sessions, beside producers whose transactions only write the table of the application; a sample of the wait events of `pg_stat_activity` during a run, which shows the lock.
- The delay of dispatch: the time at which the handler of a job starts minus the time at which its producer gets the answer to the commit of its enqueue, paired by the id of the job and read by the processes of one host from a clock with a common origin.
  A handler can start before its producer gets that answer, so a delay can be negative: keep such values, and say so beside the percentiles.
  With 1 and with 16 idle workers, its median and its 95th and 99th percentiles with the notifications on, and with them off at poll intervals of 1,000, 100, 50, and 10 ms, each with the claim statements a second of the idle workers.
- The spacing of 0, 10, 25, 50, and 100 ms, with 16 and with 64 idle workers, under two loads:
  - 200 enqueues a second of jobs due in an hour, with a due job enqueued among them once a second on average, at an offset within each second that a seeded sequence gives, the same for every spacing: the claim statements a second of the idle workers, and the delay of dispatch of the due jobs, which shows what the spacing costs a job that follows fruitless cycles;
  - 200 due jobs a second with handlers that return at once: the claim statements a second, and the delay of dispatch.

  Stop with these numbers for the choice of the default, or of no spacing if 0 costs little, before the documentation states it.

- The cost of turning them on, again, on the minimum and the newest supported versions of PostgreSQL, so that the documentation states it for both.

The published comparison with other queues stays in [Published benchmarks](published-benchmarks.md).

## Left for later

Items to add when this one is deleted:

- A longer poll interval by default, which needs the misses of [Accepted misses](#accepted-misses) closed first, such as a notification when a queue frees whose next job its worker does not claim, and a measurement of what an idle worker costs at 1 second.
- Turning the notifications off for one transaction, such as a bulk load or one that is prepared for a two-phase commit, in an installation that has them on.

## Open questions

- Whether `notifications` of `migrateJobs` is how an installation turns them on, as proposed, or a function of its own of `kern-jobs/migrations`, which a deploy calls apart from the migrations.
- Whether the subscription of kern-db keeps its connection until the driver closes, and lets a delay of a reconnection of postgres.js run out after its last subscription closes, as proposed, or the last `close` must end both, which the driver of postgres.js could do only over a client of its own.

## Other queues

- Graphile Worker wakes its workers on a new job by LISTEN/NOTIFY, and finds jobs that become due later by polling, every 2 seconds by default ([docs](https://github.com/graphile/worker/blob/v0.18.0/website/docs/faq.md?plain=1#L22-L33)).
  Its function `add_jobs` sends the notification before it inserts, so also for a job that only updates the job of its key, on the channel `jobs:insert` of every schema, with a random number in the payload, which keeps the notifications of a transaction from folding, and the count of the jobs ([source](https://github.com/graphile/worker/blob/v0.18.0/sql/000020.sql#L136)); `add_job` calls it, except in the mode `unsafe_dedupe`, where it notifies only of a job that it inserts ([source](https://github.com/graphile/worker/blob/v0.18.0/sql/000020.sql#L7-L87)).
  A pool of workers listens on a client of its pool, wakes as many of its idle workers as the count, and after a lost connection subscribes again with a delay that grows to 60 seconds ([source](https://github.com/graphile/worker/blob/v0.18.0/src/main.ts)).
- pg-boss wakes the workers of a queue by LISTEN/NOTIFY when the instance has `useListenNotify` and the queue has `notify: true` ([docs](https://github.com/timgit/pg-boss/blob/12.38.1/docs/api/workers.md#low-latency-dispatch-with-listen-notify)).
  It notifies only of a job that is ready at once, and finds delayed jobs by polling ([docs](https://github.com/timgit/pg-boss/blob/12.38.1/docs/api/workers.md?plain=1#L313)).
- BullMQ on PostgreSQL sends a notification with the name of the queue, on one channel for all queues, in the statement of each enqueue.
  An idle worker reads when the next delayed job is due, listens on a connection of its own, and wakes when a notification arrives, when that job is due, or after `drainDelay`, 5 seconds by default, whichever comes first ([docs](https://github.com/taskforcesh/bullmq/blob/v6.7.5/docs/gitbook/guide/postgresql.md?plain=1#L275-L279), [source](https://github.com/taskforcesh/bullmq/blob/v6.7.5/src/postgres/postgres-queue-backend.ts#L2186-L2287)).
