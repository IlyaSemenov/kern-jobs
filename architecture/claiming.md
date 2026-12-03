# Claiming

A worker claims ready jobs of the tasks it implements in claim cycles.
Each claim statement runs in its own autocommit transaction.

A claim makes a pending job active with a new claim id, increments `attempts`, sets `lease_until` to now plus the lease of its task, from a map of task leases that the worker passes, and overwrites `failure_max_attempts` of the row, the stamp of its failure job, from a map of the budgets of tasks that the worker passes, with null for a task without one ([Failure jobs](failure-jobs.md#stamps)).
A claim of a batch job seals it, so it never takes items again ([Data model](data-model.md#states)).
It returns the claim lag, the claim time minus `run_at`, so that late claims are visible.

A claim does not check `attempts` against `max_attempts`, so a job whose budget a `replace` lowered below its spent attempts runs once more instead of staying pending forever.

## Jobs without a queue

The worker claims a batch of the earliest ready jobs of one priority with `FOR UPDATE SKIP LOCKED`, skipping rows that producers or other workers hold.

## Queues

A queue keeps the [invariants of queues](data-model.md#invariants): one active job per `(scope, queue)`, started in the order of `(run_at, id)` among the jobs ready in the snapshot of the claim.
A retry gets a new `run_at` and waits in the queue by it.
The unique index on active rows enforces the mutex ([decision](../decisions/claiming/queue-mutex-index.md)).

One statement claims the head of one free queue:

1. A loose index scan visits the distinct `(scope, queue)` of pending rows, starting after the cursor of the worker ([decision](../decisions/claiming/queue-scan.md)).
2. A queue passes when its head, the earliest of its ready jobs of a known task by `(run_at, id)`, has the priority of the claim, the queue has no active job, and it is not skipped in this cycle.
   These filters run in a subquery fenced by `OFFSET 0`, and `pg_try_advisory_xact_lock` runs outside it under `LIMIT 1`, so the statement holds at most one advisory lock under any plan.
3. The head is selected without a lock, and then only the head is locked with `FOR UPDATE SKIP LOCKED`, rechecking `state`, `run_at`, and the queue, so a head that a producer moved into the future or into another queue after the snapshot does not start before its turn; the priority needs no recheck, since that of a pending row only rises.
4. When another transaction holds the head, or the recheck rejects it, the statement returns `busy`, and the cycle skips the queue until its end instead of starting a later job of it ([decision](../decisions/claiming/busy-queue-head.md)).

A stale snapshot can still pick a job of a queue whose other job became active meanwhile; the unique index rejects the claim with `23505`, and the cycle retries, at most three times.

The advisory lock is held until the end of the transaction, so a claim statement inside an explicit transaction would keep other workers away from its queue until the commit: claim statements must run in autocommit.

## Priorities

A job has a priority, an integer from −32768 to 32767, where a higher value is more urgent and the default is `0` ([Data model](data-model.md#columns)).
When capacity frees, a worker claims a job of a higher priority that it can claim before a job of a lower priority.

- A priority does not preempt a running job, and does not shorten a delay, a debounce, or a backoff.
- A queue is as urgent as its head: the job that it starts next, by `(run_at, id)` among the ready jobs of the tasks of the claiming worker, whatever the priorities of the jobs behind it ([decision](../decisions/claiming/queue-urgency-of-head.md)).
  A priority never starts a job before the jobs ahead of it in its queue.
- Within one priority, the claim keeps the order of the [claim cycle](#claim-cycle).

A peek, one statement labeled `claim:peek`, finds the highest priority below a bound of the ready jobs of the tasks of the worker of each class, jobs without a queue and queued jobs ([decision](../decisions/claiming/priority-levels.md)):

- Each class is a scalar subquery of a loose index scan over the distinct priorities of its pending rows, which probes each priority in turn for a ready job of a known task and ends at the first that has one.
- The recursion goes on only from a priority without a ready job, so at most one row is ready, and the result depends neither on the order of the rows of a recursive query nor on a `limit` over them.
- The probe orders by `run_at` under the equality of the priority, which keeps it an index scan: as `exists`, or without the order, it was planned as a sequential scan of a table with statistics.
- The bound is an `int` parameter, 32768 for none, and always a value, so that it stays an index condition under a generic plan.

## Claim cycle

A cycle fills the free slots of the worker level by level, where a level is one priority:

1. A peek under the level of the previous step, or without a bound at the first step, gives the top priority of each class, and the higher of the two is the level; the cycle ends when neither class has one, and then reads the [next run time](#next-run-time) for a worker that sleeps by it.
2. The cycle fills its slots at the level, and goes on with the next peek while slots remain.

At each level:

- The slots are split in halves between jobs without a queue and queued jobs, and the larger half alternates between the fills of the level.
- A class whose top priority is not the level takes no statement there, and leaves its share to the other, as does a class that runs out of ready jobs.
- Queues are visited round-robin from the cursor of the worker at the level, which wraps around once per cycle.

The worker keeps the split and the cursor of each level between cycles, since state shared by the levels would let the fills of one level decide the order of another: a lower level would start after the queue that a higher level served last, and a level that gets one slot per cycle could give it to the same class every time.
A peek drops the state of the levels that it passed without ready jobs, so the worker keeps only the levels that had ready jobs at their last visit.

Under a continuous inflow above capacity at one level, neither class nor any queue of the level starves ([decision](../decisions/claiming/slot-split.md)); a steady inflow at a higher level starves the lower ones, as the order requires, and the [summary of each priority](data-model.md#summary-of-each-priority) shows the age of the oldest due job of each level.

The cycle keeps no level between cycles: a job that becomes ready above a level that the cycle already left waits for the next cycle.
For a job whose run time comes during the cycle, the next cycle starts at once when the cycle ends with free slots and the read of the next run time finds that job among the run times that it reads; for one that commits during the cycle with a run time before its first peek, it starts at a freed slot, the poll interval, or, for a worker that listens, the [notification](notifications.md#spacing) of that job.

A cycle hands each claim to the worker as soon as its statement returns: the claim is committed, and if a later statement of the cycle failed, it would otherwise stay active until its lease expires.
Before each statement after the first, the peek, the cycle asks the worker whether to go on, so that a worker whose heartbeat failed meanwhile claims nothing more.

## Next run time

A cycle that ends with free slots reads the delay from its time to the next run time of the pending jobs, by which the worker sleeps until the next cycle ([Worker](worker.md#slots)):

- It is a statement of its own, `peekNextDue`, labeled `claim:next-due`, after the peek that found no ready level, so a peek that finds a level, as in a cycle that fills its slots, does not plan it ([decision](../decisions/claiming/next-run-time-read.md)).
  A cycle that `proceed` ends sends none.
  A read that fails goes to `onError` of `nextDue`, and the cycle ends as one that read no run time rather than failing, since the read only tells when to check again.
- The server computes the delay, `run_at` minus its time at the end of the read, so the clocks of the worker and the server are never compared and the time of the read does not add to the sleep.
  It also returns the `run_at` itself, exact in microseconds, by which the worker tells reads of one run time from reads of two.
- It reads only the run times after the time of the first peek of the cycle, `dueAfter`, which every peek returns: a job that was due before the cycle and that the cycle could not claim, such as behind the active job of its queue or under the lock of a producer, gives no delay, so it causes no loop, while a job that became due during the cycle at a level that it left gives a delay that is not positive when it is among the run times that the read takes, and the next cycle starts at once.
  The peek returns its time truncated to milliseconds, so a job that was due within that millisecond before the peek can add a cycle, and takes a place among the run times that the read takes.
- It reads only the run times at most `within` seconds after its time, the poll interval of the worker in the state of its subscription, which bounds its sleep anyway, so deferred jobs due later cost one index entry of each priority.
- It is a loose index scan over every priority of the pending rows of each class, as the peek is, which reads of each priority the first 50 run times of any task in their order and takes the first of a task of the worker among them; the delay is that of the earliest of them.
  No index orders the pending jobs of a task by `run_at`, so a read until the first job of the worker would read every deferred job of other tasks, and the next run time of any task would wake an idle worker for each of them.
  A job of the worker behind 50 run times of other tasks, due before it or at the same time, gives no delay rather than a wake at the 50th to read on: the cycle of each such wake would claim nothing, and its peek would reread the ready jobs of other tasks that it passes, so an idle worker beside deferred jobs of other tasks runs no more cycles than its poll and its notifications start.
- The statement writes the bound of 50 as a literal: under a generic plan, PostgreSQL estimates a limit of a parameter as a tenth of the rows, which can raise the estimated cost above the default `jit_above_cost`.

## Accepted limitations

- A reaped queued job gets `run_at` now and waits behind the jobs already ready in its queue.
- The head of a queue is chosen among the tasks that the claiming worker implements, so workers with different task sets on one queue do not guarantee the order between tasks.
- The order is that of the claim snapshot: a head that a producer moves after the snapshot to a later run time that is still due starts before a job that is now earlier, and the head starts before a job that a producer inserts or moves before it after the snapshot.
- A producer transaction that holds a due row delays only that row, and producers that hold it at every poll delay it indefinitely; the claim lag shows the delay.
- The peek counts due jobs, not jobs that the worker can claim: while every due job of a level waits behind the head of its queue, in a busy queue, or under the lock of a producer, a cycle that reaches the level with free slots claims nothing there before it goes on to the next one, and scans the queues there, finding no head that it can claim, when the level has due queued jobs.
  With many such levels, a cycle scans the queues once for each of them: with 500 queues whose heads are below jobs of 3 higher priorities, a cycle took 13 statements and about 45 ms, and below jobs of 100 higher priorities, about 200 statements and 1.3 s.
- The peek probes each priority of pending jobs above the first ready one, so its cost grows with the distinct priorities of deferred jobs.
- The probe of a priority reads its ready jobs in the order of `run_at` until one of a known task, so a ready backlog of the tasks of other workers costs the peek a read of all of it, as it costs a claim of jobs without a queue.
- The peek and the claims are separate statements, so the order of priorities holds within the snapshot of each peek.
- A cycle that runs out of levels with slots still free ends with a peek that finds no ready job below the bound, and a worker that sleeps by the next run time sends one more statement after it.
- A job that a producer inserts or moves earlier after the first peek of the last cycle, with a run time before the next cycle, and that the rest of that cycle does not claim, such as at a level that it has left, waits for the next cycle, which a freed slot, the run time that the last cycle read, the poll interval, or, for a worker that listens, its notification starts.
- A job whose run time the last cycle read and that a producer deleted or postponed can cost a check more, a cycle at that run time, which reads the next run time.
- A job of the worker behind 50 run times of other tasks of its priority and class, due before it or at the same time, after the first peek of the cycle and within the poll interval, waits for a later cycle that reads it or claims it, such as of the poll, unless an earlier read took its run time.
- A worker whose jobs become due one after another runs a cycle at each run time, where the poll would claim those of a poll interval together.
- The read of the next run time visits every priority of the pending rows of both classes, so its cost grows with their distinct priorities: a probe for each priority, and at most 50 rows of each priority and class.

## Open questions

- The queue scan visits the queues in order until it finds a free one, and each queue whose head another transaction holds takes a statement that returns `busy`: with 500 queues, of which 450 had an active job and 50 a head locked by a producer, a cycle took about 55 statements; whether such loads need a cheaper skip is open.
- Whether many deferred pending jobs, such as 10,000 due in a day, slow the claim of ready ones is not measured.
- Without statistics of the table, such as before its first `ANALYZE`, the claim cycles of 200 steps of 20 queues with a growing backlog took about 10 times as long as after an `ANALYZE` on PostgreSQL 15; their plans are not examined.
