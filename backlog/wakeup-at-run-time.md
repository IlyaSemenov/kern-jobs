# Wakeup at the run time

Waking a worker at the earliest run time of the pending jobs that it has seen, so that a delayed job, a retry after its backoff, and a debounced job start at their run time rather than at the next poll after it.

## Preliminary decisions

### Hints and the fallback

- The earliest run time is a hint, as a [notification](../architecture/notifications.md) is: PostgreSQL decides what a claim takes, and no job needs a hint to run.
- `pollInterval` stays the longest sleep of the claim loop, from the end of a round to the start of the next one of a worker that has a free slot and a healthy heartbeat, 1 second by default.
- It bounds neither the delay from a commit nor the delay from a run time to the start of a handler: both include the time of the claim statements, of waiting for a pool connection, and of the event loop, and the delay from a run time also the time that the transaction of the enqueue stays open after it.
  The documentation promises no deadline, and states measured delays apart from the guarantees.

### One claim loop

The timer of the run time calls `wake` of the claim loop of `worker/loop.ts`, as every other source of a wake does, and runs no cycle of its own: the round of the loop returns the seconds until its next start, which the loop already takes.
The [spacing](../architecture/notifications.md#spacing) of notifications does not delay it.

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
  A payload with the run time would save that peek, but payloads that differ do not fold within a transaction, so an enqueue of jobs with different run times would send a notification for each run time, and the worker would have to compare its clock with the server's.

## The change

A worker starts a job that an earlier cycle saw at its run time: a delayed job, a retry after its backoff, a debounced job.
A job that commits after the last cycle, with a run time before the next one, waits for the next cycle, which its [notification](../architecture/notifications.md) starts in an installation that has them on, and the poll otherwise.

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
- `worker/runtime.test.ts`, listening, with a poll interval of 30 seconds: a job enqueued with a delay after the start begins within the window after its run time; an earlier job moves the wake, a job replaced to a later time does not run early, and deleting the earliest job leaves the next one on time; a run time within the spacing of notifications is not delayed.

Checks and their criteria:

- The tests, and `src/worker/fuzz.test.ts` with several seeds.
- The plans of the whole peek, generic and custom, by `EXPLAIN (ANALYZE, BUFFERS)`, for a cycle that fills its slots and for a cycle that claims one job with two free slots, among 100,000 deferred jobs of the tasks of the worker and of other tasks, at 1 and at 100 priorities, beside 100,000 failed jobs: the subquery is `never executed` in a peek with a ready level, each level is computed once, and each of the two reads of the subquery takes at most 50 rows of each priority and class.
  If a plan reads more, stop and report it.
- The comparison of revisions of [development/testing.md](../development/testing.md#benchmarks), for `src/worker/worker.bench.ts` and the peek of `src/worker/db/operations.bench.ts`: compare the medians of the rounds, which interleave the two revisions, report the range of each, and investigate a change for the worse that repeats when the comparison is run again: a lower median of the jobs a second of `worker.bench.ts`, and a higher median of the time of the peek, whose buffers tell a change of its plan.
- Workers of different tasks: 1 and 16 idle workers of one task beside a worker of another that runs 10,000 jobs with run times 5 ms apart, enqueued before the measurement.
  Count the cycles of the idle workers, which should be about one for 50 run times each, and the time of the database that their statements take together.
  If it is more than the time that the statements of the worker that runs the jobs take, stop and report the numbers.
  The candidates then are a partial index of the pending rows on `(task, run_at)`, which gives the run time of each task by one probe, and one on `run_at`, which bounds the read across the priorities; add neither without a comparison of what it adds to an enqueue, a claim, a settlement, and the size of the indexes of the table.

Documentation: the claim cycle and its limitations in `architecture/claiming.md`, the slots, the claiming, and the option `pollInterval` in `architecture/worker.md`, the JSDoc of `pollInterval` of the options of `startWorker`, the sentences of the poll and of the jobs that become due later in `docs/workers/index.md`, the limitation of a job that is due later in `architecture/notifications.md`, the row "Wake when a delayed job is due" of `docs/.vitepress/comparison/jobs.ts`, the scenario of `comparison/dispatch.md`, a decision for the bounded read of the run times against the next run time of any task and against an index with the task, and a changeset.
