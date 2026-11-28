# Priority

Claiming ready jobs by priority, so that a burst of background jobs does not delay the jobs that need low latency.

## Problem

A worker claims ready jobs by `run_at`, round-robin over queues, and nothing else decides the order.
When a burst of background jobs becomes ready, it takes every slot of the worker until it drains, and the other jobs wait behind all of it.

Cases of a multi-tenant application, with a scope per tenant and a worker of 4 slots:

- A daily recalculation per tenant: at the change of the date, each of 100 tenants enqueues a heavy recalculation, and a small job enqueued right after, such as a rating after a like, waits about 100 × T / 4, where T is the duration of one recalculation.
- A mass re-embedding: a change of the embedding model enqueues one slow job per idea of every tenant, thousands of them, which hold every other task for hours.

A concurrency limit per task would also protect the other jobs, but it leaves slots idle when nothing else waits; priorities use the whole capacity and only change the order.

## Contract

- A job has a priority, an integer from −32768 to 32767, where a higher value is more urgent and the default is `0`.
- When capacity frees, a job of a higher priority that the worker can claim is claimed before a job of a lower priority.
- Within one priority, the claim keeps its order: jobs without a queue by `run_at`, queues round-robin, and the slots split between the two classes.
- A priority does not preempt a running job, does not start a job before the jobs ahead of it in its queue, and does not shorten a delay, a debounce, or a backoff.
- A queue is as urgent as its head: the job that it starts next, by `(run_at, id)` among the ready jobs of the tasks of the claiming worker, whatever the priorities of the jobs behind it.
- A pending job that takes over the events of another job of its key gets the higher of the two priorities: in every key mode of an enqueue, in an append to a batch, and in the merge of a fail or a requeue.
  No enqueue lowers the priority of a pending job.
- A retry, a requeue, a return by the reaper or by a worker at its start, and `retry` of the administration keep the priority of the row.
- A failure job gets the priority of the job that failed.
- Existing rows and enqueues without a priority have priority `0`, and claim in the order they have without priorities.

## Out of scope

- Preemption of running jobs.
- Concurrency limits per task.
- Fairness across scopes at one priority ([Group concurrency and batches](group-concurrency-and-batches.md)).
- A queue that takes the urgency of the jobs behind its head, and a mutex that starts its jobs by priority rather than in order; file them as backlog items when this one is done ([Follow-ups](#follow-ups)).
- Raising the minimum version of PostgreSQL, a claim statement per version of PostgreSQL, and an option that chooses a claim algorithm.

## API

- `priority` is an option of an enqueue beside `queue` and `maxAttempts`, in `CommonEnqueueOptions` of `task/options.ts`: `defineTask`, the function of `withOptions`, the overrides of `jobs.enqueue` and `jobs.enqueueMany`, and the `enqueue` of a schedule take it, and the layers merge it as every other option.
- `jobs.enqueueItems` takes `priority` beside `key` in `BatchEnqueueOverrides`, the one exception to its rule of a key only: by the rule of the higher priority, an urgent append raises the batch that takes its items, and the new jobs of its items get it.
  `checkBatchOverrides` and its messages change with it.
- The check throws `RangeError` for a value that is not an integer of the range, before the client is called; give the rule a function of its own, as `checkCount` is for counts.
- `EnqueueParams` of `sql/enqueue.ts` takes `priority`, and `toEnqueueParams` passes it; an absent one enqueues `0`.
- `JobInfo` gets `priority`, so that a handler enqueues the jobs that it fans out with its own priority, such as `{ priority: job.priority }`; `claimedJobColumns` and `toJobInfo` carry it, and `runJob` of `kern-jobs/testing` resolves it as it resolves `maxAttempts`.
  The `job` of a `JobFailure` gets it too, from `jobFailureSql`.
- `createTestJobs` records `priority` in the options of a call when a layer gave it, as it records the other options; it records what the enqueue asked, not the priority of the pending job after a merge, since the double keeps no options of its pending jobs.
- The SQL functions `enqueue` and `enqueue_items` take `priority`, `int`, NULL for `0`, as their last input parameter, so that the positional calls of the previous version keep their meaning.
  `check_enqueue` rejects a value outside the range with `22023` and a message of the jobs API under the name of the argument.

## Schema

Migration `0008_priority`:

- Add `priority smallint not null default 0` to `job`; a column with a constant default rewrites no rows.
- Replace `job_plain_ready_idx` by one on `(priority desc, run_at)` of the same rows, pending without a queue.
- Add `job_queue_priority_idx` on `(priority desc, run_at)` of pending rows with a queue, which only the peek uses.
- Keep `job_queue_ready_idx`, which serves the queue scan and the head.
- Drop `enqueue`, `enqueue_items`, and `check_enqueue` before the column is added and create them after it, with the new parameter: `enqueue` depends on every column through `excluded`, and a new parameter is a new signature.
  The rollback needs their definitions of `0005_enqueue_function` and `0007_batches`: export those of `0007_batches` from its module without changing their SQL, as `0005_enqueue_function` exports its own.
- `retry` needs no change: it names its columns and leaves `priority` alone.

Declare the column in `worker/db/tables/job.ts`.

The changeset is `minor` and tells users to stop the workers of the previous version before `migrateJobs`, as the changeset of batch tasks did: on the migrated schema they ignore priorities and claim jobs without a queue through an index of another order.
Check whether dropping and creating the functions loses grants that an application gave on them, and say so in the changeset if it does.

## Enqueue

- The statement of one job, that of many jobs, and that of a job in each of many scopes insert `priority`, and `mergeIntoPendingJob` sets `priority = greatest(j.priority, excluded.priority)` in every key mode, also `keep`, which already writes a row version.
- `enqueue_items` sets the same `greatest` on the open batch that takes items, and gives its priority to the jobs that it inserts.
  An open batch of another `max_items`, which it seals without giving it items, keeps its priority.
- The function `enqueue` copies the statement of the core, and the test that compares the two covers priorities.

## Settlement

In `returnOnce` of `worker/db/settlement.ts`, for a fail and a requeue alike:

- With a competitor of key mode `keep`, which is deleted, the row returns to pending with the higher priority of the two.
- With a competitor of key mode `replace` or `debounce`, which supersedes the row, the competitor is raised to the priority of the row when it is lower, by an update of the row that the transaction already locked.
- A row that returns without a merge, such as a batch job or a row that loses its key, keeps its priority.

`insertFailureJobsSql` gives a failure job the priority of its source row.
The reaper and the return of the jobs of an ended worker never merge, and change no priority.

## Claiming

The cycle fills its slots level by level, where a level is one priority.
It needs the levels whatever the version of PostgreSQL: jobs without a queue and queued jobs are claimed by different statements and share the slots in halves, so a claim of each class in its own order of priority would give half of the slots to background jobs of one class while urgent jobs of the other wait.

```text
below = 32768
while slots remain:
  top = peek(below)            -- the highest ready priority of each class under the bound
  level = max(top.plain, top.queued), or stop when neither class has one
  fill the slots at `level`    -- the cycle of today, with `priority = level` in each claim
  below = level
```

- The peek is one statement, labeled `claim:peek`, of two scalar subqueries, one per class, each a loose index scan of the priorities of its pending rows that ends at the first one with a ready job of a known task:

  ```sql
  with recursive levels(priority, ready) as (
    (select p.priority, <ready at p.priority>
     from (select priority from job
           where state = 'pending' and queue is null and priority < $below
           order by priority desc limit 1) p)
    union all
    select n.priority, <ready at n.priority>
    from levels l, lateral (
      select priority from job
      where state = 'pending' and queue is null and priority < l.priority
      order by priority desc limit 1) n
    where not l.ready
  )
  select priority from levels where ready
  ```

  where `<ready at x.priority>` is one fragment of the template:

  ```sql
  coalesce((select true from job r
            where r.state = 'pending' and r.queue is null and r.priority = x.priority
              and r.run_at <= $now and r.task = any($tasks)
            order by r.run_at limit 1), false)
  ```

  - It jumps from one priority to the next through the index and probes each with an equality, so its cost grows with the priorities that it passes, not with the deferred jobs of each.
  - The recursion goes on only from a priority that is not ready, so it ends at the first ready one, and at most one row is ready: the result depends neither on the order in which a recursive query returns its rows, which PostgreSQL does not promise, nor on a `limit` over them.
  - The probe is a scalar subquery with `order by run_at limit 1`, not `exists`, and its order is load-bearing: with statistics of the table, `exists`, and the same subquery without the order, were planned as a sequential scan of the table, which expects a match of an average priority early and finds none for a priority of deferred jobs, 5,650 buffers and 37 to 93 ms in the measurement below.
    The order matches the index under the equality, so the planner keeps the index scan, with and without statistics, on PostgreSQL 15 and 18.
  - The bound is an `int` parameter, since 32768, for no bound, is outside `smallint`, and always a value rather than `$below is null or …`, so that it stays an index condition under a generic plan.

- The fill of a level is the claim cycle of today: the halves between the classes, the share of a class without jobs given to the other, the retries of `23505`, the skip of busy queues, `onClaim`, and `proceed` before each statement after the first of the cycle, which the peek now is.
  A class whose top priority is not the level takes no statement at that level.
- `claimPlain` adds `priority = $level` and keeps `order by run_at`.
- `claimQueued` keeps its queue scan and its index, and replaces the check that a queue has a ready job of a known task by the check that its head has the priority of the level:

  ```sql
  and (select h.priority from job h
       where h.state = 'pending' and h.scope = c.scope and h.queue = c.queue and h.run_at <= $now and h.task = any($tasks)
       order by h.run_at, h.id limit 1) = $level
  ```

  The head and its lock stay as they are; the recheck after the lock needs no priority, since the priority of a pending row only rises.

- The state that the cycle keeps between cycles is per level, `Map<number, { plainFirst: boolean; cursor: QueueRef | null }>` in place of the two fields of `ClaimState`:
  - one cursor for all levels would start a lower level after the queue that a higher level served last, and starve the queues before it;
  - one `plainFirst` for all levels flips by the fills of the other levels, so a level that gets one slot in each cycle, or a slot in every second cycle, could give it to the same class every time.

  A fill flips `plainFirst` of its own level only.
  When a peek under `below` returns a level, drop the state of every level strictly between the two, and of every level under `below` when it returns none: the peek found no ready job of either class there, so the map holds only levels that had ready jobs at their last visit, and a level that the cycle did not reach keeps its state.

- The cycle peeks anew at each step and keeps no level between cycles.
  A job that becomes ready above a level that the cycle already left waits for the next cycle, which a freed slot or the poll interval starts; a cycle claims no more jobs than it has free slots.

### Cost

Measured on one machine under a generic plan, with 100,000 deferred jobs without a queue at priority 0 above 100,000 ready ones at −1, and the same shape of 50,000 and 50,000 queued jobs in 500 queues:

- The peek reads 6 to 30 buffers on PostgreSQL 15 and 18 alike, in 0.01 to 0.04 ms on 18 and 0.05 to 0.11 ms on 15 in a container, whatever the number of deferred jobs, with and without statistics of the table.
- With 200 priorities of deferred jobs above the ready one, it reads 2,476 buffers, about 12 for each priority that it passes, in 0.7 ms on 18 and 1.7 ms on 15.
- With 100,000 ready jobs of a task that the worker does not implement at a priority above its own ready jobs, it reads about 820 buffers more, in 6 ms on 18 and 14 ms on 15: the probe reads every ready job of the priority to find none of a known task.
- The claim of a level takes 0.03 to 0.05 ms on both.

These are measurements of the peek and of one claim alone; no whole cycle is measured yet.

Statements per cycle, to confirm by the benchmark: an idle cycle takes one, the peek, where it takes two today; a cycle that fills its slots at one level takes the peek and the claims of today; each further level adds a peek and its claims.

### PostgreSQL 18

The recursion stands in for the skip scan of PostgreSQL 18, which answers the plain form of each subquery from the same indexes:

```sql
select priority from job
where state = 'pending' and queue is null and run_at <= $now and task = any($tasks) and priority < $below
order by priority desc limit 1
```

- On PostgreSQL 18 the plain form reads 17 buffers where the recursion reads 30, and 55 where it reads 2,476 with 200 priorities of deferred jobs.
- On PostgreSQL 15, which has no skip scan, it reads the index entries of every deferred job above the top ready priority, 582 buffers in 3.2 ms in the same measurement, about 20 times the recursion, and an idle poll reads those of all deferred jobs, also in an installation that uses no priorities.

So the recursion serves every supported version, and the plain form replaces it once the minimum version is 18:

- Say in `architecture/postgresql.md` that the peek is recursive for the versions without a skip scan, with a link to the decision.
- Add to [development/supported-versions.md](../development/supported-versions.md) the instruction to replace the peek by the plain form when the minimum version becomes 18, and to run the benchmark on the new minimum before that.
- File the replacement as a backlog item ([Follow-ups](#follow-ups)).

### Accepted limitations

Record in `architecture/claiming.md`:

- The peek counts due jobs, not jobs that the worker can claim: while an urgent job waits behind the head of its queue, in a busy queue, or under the lock of a producer, each cycle that has free slots scans the queues at its level and finds none before it goes on to the next level.
  With many such levels, a cycle scans the queues once for each of them, which the benchmark measures.
- The peek probes each priority of pending jobs above the first ready one, so its cost grows with the distinct priorities of deferred jobs.
- The probe of a priority reads its ready jobs in the order of `run_at` until one of a known task, so a ready backlog of the tasks of other workers costs the peek a read of all of it, as it costs a claim of jobs without a queue today.
- The peek and the claims are separate statements, so the order holds within the snapshot of each peek.

## Monitoring

Migration `0009_job_priority_summary`, a commit of its own, required before the release of priorities:

- A view `job_priority_summary` with a row for each priority that has pending or active jobs: `priority`, `due`, `oldest_due_seconds`, and `running`, with the conditions, types, and units of the same columns of `job_summary`.
- Its columns and its grouping are a public contract, under the rule of `job_summary` in [Migrations](../architecture/migrations.md#history): a later migration only appends columns.
- `job_summary` does not change: its rows are per `(scope, task)`, which is its contract.
- The user documentation shows starvation by it: `oldest_due_seconds` of a low priority that grows while higher priorities have due jobs.
  It says that `due` counts the jobs that wait for their queue too, so a growing age shows a delay and not by itself a defect of the order.

## User documentation

Read [development/user-documentation.md](../development/user-documentation.md) first.

- A page of its own under Tasks, in the sidebar after Sequential Queues, that covers:
  - how to set a priority on a task and on one enqueue, with the two cases above as examples;
  - a few levels, such as −1, 0, and 1, rather than a computed value, since each priority with pending jobs adds work to a claim;
  - when to use a priority and when a queue: a queue runs jobs one at a time, a priority orders the jobs that wait for a slot;
  - that a priority does not interrupt running jobs, so an urgent job still waits for a slot;
  - that a job in a queue waits for the jobs ahead of it at their priority, so jobs of different urgency should not share a queue unless they must run one at a time;
  - that a steady stream of urgent jobs starves the less urgent ones, with a link to the monitoring section;
  - that an enqueue on the key of a pending job only raises its priority;
  - that a handler passes `job.priority` to the jobs that it enqueues for its own work.
- `docs/tasks/index.md`: the option; its example of `withOptions` has a payload field `priority` and a queue `search:priority`, which now mislead, so rename them.
- `docs/tasks/enqueue.md`: the parameter of the SQL functions.
- `docs/tasks/keys.md`: the rule of the higher priority, also for batches and `enqueueItems`.
- `docs/tasks/queues.md`: a queue starts its head whatever the priorities behind it.
- `docs/testing/index.md` and `docs/workers/handlers.md`: the recorded option and `job.priority`.
- `docs/comparison.md`: priorities leave the list of what kern-jobs lacks.

## Architecture, decisions, comparison

Update the files of the [map](../architecture/README.md#map) for each module: data model (column, indexes, invariants, the second view), claiming, enqueue, producer, settlement, failure jobs, testing, worker, and PostgreSQL.

Decisions to record, each with its alternatives:

- `claiming/`: the cycle fills its slots level by level, after a peek by a loose index scan.
  - One claim of each class in the order of `(priority desc, run_at)` is one statement less, but splits the slots between the classes before the priority, so background jobs of one class start while urgent jobs of the other wait.
  - The plain peek is a few lines, and the faster one on PostgreSQL 18, but on PostgreSQL 15 to 17 it reads every deferred job above the first ready priority, also in an installation that uses no priorities; it replaces the recursion once the minimum version is 18.
  - One statement that reads every level with ready jobs saves the peeks of the further levels, but probes every priority of the table in each cycle, also when the top level fills the slots, and the claims of its last levels act on the oldest snapshot.

  Record the counts of buffers and the ratios of the benchmark.

- `claiming/`: a queue is as urgent as its head.
  - A queue as urgent as its most urgent ready job, a priority inheritance, starts an urgent job that waits behind background jobs of its queue sooner, but one urgent job raises every job ahead of it, and the scan needs an index by priority and queue.
- `enqueue/`: a merge keeps the higher priority.
  - The rule of the other options, where `replace` takes the new value and `keep` leaves the old one, lets a later background enqueue of a key lower a pending urgent job, and makes the priority depend on the order of the events.
    The cost of the chosen rule is that no enqueue lowers a priority: the application deletes the pending job and enqueues again.

Keep in architecture/, with a reason of one clause: an integer rather than named levels, the direction of the order, the range, and the priority as a column of the row rather than a setting of the task that the worker reads, which no index could order.

Record in [comparison/](../comparison/README.md) how the projects of its list order jobs by priority, at their listed versions, with links to their sources: the type and the range of a priority, which direction is more urgent, how it combines with their queues or groups, and what a merge of a deduplicated job does with it.
`comparison/queues.md` already cites the claim orders of Graphile Worker, pg-boss, BullMQ, and Oban; check each fact in the sources rather than recall it.

## Tests

Place each beside its module, as [development/testing.md](../development/testing.md) describes, with virtual time.

- `task/options.test.ts` and its type test: the layers merge `priority`; the range check, with −32768 and 32767 accepted and −32769 and 32768 rejected; `enqueueItems` takes `priority` and still rejects the other overrides.
- `sql/enqueue.test.ts`: the insert; the higher priority in `replace`, `keep`, and `debounce`, in `enqueueMany`, in each scope of `enqueueInScopes`, and in an append to a batch; the jobs of an overflow; a sealed batch of another capacity keeps its own.
- `sql/enqueue-function.test.ts`: the functions against the core on the same sequences, the default of NULL, and `22023` outside the range.
- `sql/retry-function.test.ts` and `producer/administration.test.ts`: a retry keeps the priority.
- `sql/job-table.test.ts`: the default of the column for a row inserted without it.
- `worker/db/claim.test.ts`:
  - 100 ready jobs at −1, then one at 0: the next free slot takes the one at 0, for each pair of classes of the two;
  - urgent jobs of one class take every slot before a background job of the other;
  - the halves and the round-robin within one level;
  - with two levels served in every cycle, the lower of which gets one slot, that slot alternates between the classes, and the queues of the lower level take turns;
  - jobs at −32768 and at 32767 are claimed, the latter first, so the bound of the first peek passes the highest priority;
  - the peek passes a priority that has only deferred jobs, or only jobs of another task, and its state of a level is dropped once the level has no ready job;
  - a queue whose head is at −1 with a job at 1 behind it starts the head at level −1, and the jobs of a queue start in their order whatever their priorities;
  - a due job at a level that the worker cannot claim, in a busy queue, behind a head, locked by a producer, or of another task, does not keep the levels below it from being claimed;
  - jobs of one priority claim in the order of today.
- `worker/db/settlement.test.ts`: both merges of a fail and of a requeue, and a retry and a requeue without a merge.
- `worker/db/lease.test.ts`: a reaped job and a job returned at the start of a worker keep their priority.
- `worker/db/failure.test.ts`: the priority of a failure job.
- `worker/db/schedule.test.ts` and `schedule/schedule.test.ts`: the override of a schedule.
- `testing/`: the recorded option, and `job.priority` of `runJob`.
- `migration/`: the history verifies, with the rollback of the functions.
- `worker/fuzz.test.ts` with several seeds, since the change touches claiming and settlement; give its jobs random priorities of a few levels.
- `test:package`: `JobInfo` and the options are public types.

## Benchmark

Extend `worker/db/operations.bench.ts`, and run it on PostgreSQL 15 and 18; measure whole claim cycles with their count of statements, beside the plans of the peek and of each claim.

- A large ready backlog at −1 and a few ready jobs at 0, of each class.
- A large deferred backlog at 0 above ready jobs at −1.
- Every job deferred: the idle cycle.
- Three levels and a hundred levels with ready jobs.
- Many queues, most of them busy or with a head locked, and an urgent job behind a background head.
- 500 queues with heads at −1 and, behind the heads, jobs of 3 and of 100 higher priorities, so that a cycle scans the queues at each of these levels before it claims.
- 200 priorities of deferred jobs above the ready one: the cost of the peek for each priority that it passes.
- A large ready backlog of a task that the worker does not implement, above and at the priority of the ready jobs of its own task.
- Several workers with concurrent enqueues.
- The benchmarks of today, `claimBacklog`, `queueBacklog`, and `idleCycle`, before and after the change, with every job at priority 0.

Compare the peek with its plain form on both versions, for the decision.
Print the plan of the peek on a table with statistics in which one priority has only deferred jobs, and fail the benchmark if it scans the table sequentially: such a table is too large for a test, and the plan of a small one proves nothing.

If on either version a cycle of the benchmarks of today, with every job at priority 0, is slower than before the change beyond its one more statement, or the statements per cycle grow in a common case, stop and report before changing the design.

## Commits

1. Priorities: the migration, the enqueue, the settlement, the claim, the API, the test double, the tests, the benchmark, the documentation, the decisions, the comparison, and the changeset.
2. `job_priority_summary`, its tests, its documentation, and its changeset.

Delete this file and its line of the index with the second commit.

## Follow-ups

File these as backlog items when this one is done:

- Priority within a queue: a queue as urgent as its most urgent ready job, or a mutex of a group that starts its jobs by priority rather than in order, for an application whose urgent and background jobs of one entity must not run at once.
- The plain peek in place of the recursive one, once the minimum version of PostgreSQL is 18 ([PostgreSQL 18](#postgresql-18)).
