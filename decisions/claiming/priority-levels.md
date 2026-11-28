# Claiming by levels after a peek

A claim cycle fills its slots level by level, where a level is one priority.
A peek, one statement, finds the highest priority of ready jobs of each class, jobs without a queue and queued jobs, under the level of the previous step, and the cycle claims at the higher of the two by the claims of one priority, with the halves between the classes and the round-robin over queues of that level:

```text
below = 32768
while slots remain:
  top = peek(below)            -- the highest ready priority of each class under the bound
  level = max(top.plain, top.queued), or stop when neither class has one
  fill the slots at `level`    -- priority = level in each claim
  below = level
```

Each class of the peek is a loose index scan over the distinct priorities of its pending rows, which probes each priority for a ready job of a known task and ends at the first that has one:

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

where `<ready at x.priority>` is a scalar subquery of `order by run_at limit 1` under `priority = x.priority`.

## One claim of each class by priority

A claim of jobs without a queue in the order of `(priority desc, run_at)`, and a scan of queues that takes the most urgent head first, would need no peek, one statement less per cycle.
But the cycle splits its slots between the classes before either claim runs, so with background jobs of one class and urgent jobs of the other, half of the slots would start background jobs while urgent ones wait.
The levels split the slots within one priority, where the split is fair.

Graphile Worker and GoodJob claim the jobs of all their queues by priority in one statement, which has no split between classes to keep.

## The plain peek

The plain form of each class is a few lines, and PostgreSQL 18 answers it by a skip scan of the same index:

```sql
select priority from job
where state = 'pending' and queue is null and run_at <= $now and task = any($tasks) and priority < $below
order by priority desc limit 1
```

The versions before 18 have no skip scan, so it reads the index entries of every deferred job above the top ready priority, also in an installation that uses no priorities, where every job is at 0.
The benchmark of `worker/db/operations.bench.ts`, on 150,000 deferred jobs at 0 above ready jobs at −1, read by the plans of both forms:

- PostgreSQL 15: 125 buffers for the plain form, 27 for the recursion; with every job deferred, the idle cycle, 121 against 17.
- PostgreSQL 18: 13 against 27, and 11 against 17.
- With 200 priorities of deferred jobs above the ready one, the recursion reads 2,281 buffers on both, about 11 for each priority that it passes, and the plain form 272 to 275.
- With 100,000 ready jobs of a task that the worker does not implement above its own, both read about 2,180 buffers, since each reads those jobs in the order of `run_at` to find none of a known task.

An earlier measurement of 100,000 deferred jobs under a generic plan gave the plain form 582 buffers on PostgreSQL 15, about 20 times the recursion.
The recursion serves every supported version; the plain form replaces it once the minimum is PostgreSQL 18.

The probe orders by `run_at` under the equality of the priority: with statistics of the table, `exists`, and the same subquery without the order, were planned as a sequential scan of the table, 5,650 buffers for a priority of deferred jobs, while the order keeps the index scan with and without statistics on both versions.

## One statement for every level

A statement that reads every level with ready jobs at once would save the peeks of the further levels, but it probes every priority of the table in each cycle, also when the top level fills the slots, and the claims of its last levels act on the oldest snapshot.

## A peek that tells whether a lower level has ready jobs

A cycle that runs out of levels with slots still free ends with a peek that finds no ready job below the bound.
A peek that also told whether any ready job lies below its level would save that statement, at the cost of one more probe in every peek, and of a result that no longer has at most one ready row per class.
The saving is one statement of a cycle that has free slots left, so the worker is not saturated then.

## Cost against claiming without priorities

The claim cycle by levels, with every job at priority 0, against the claim cycle before priorities, on PostgreSQL 15 and 18, medians of 100 cycles of 4 slots:

- An idle cycle takes 1 statement, the peek, instead of 2, in about half the time.
- 10,000 ready jobs without a queue beside 100,000 deferred ones: 2 statements instead of 3, 0.5 to 0.7 times the time, since the peek tells that no queued job is ready.
- 100,000 ready jobs in 3 queues, a cycle that claims 3 jobs of 4 slots: 7 statements instead of 6, 1.1 to 1.3 times the time on 15 and 1.3 to 1.7 on 18.
- 100,000 ready jobs in 1,000 queues: 5 statements either way, 1.1 to 1.25 times the time.
- 50,000 ready jobs without a queue and 50,000 in 100 queues: 4 statements instead of 3, about 1.25 times the time.
- 100,000 ready jobs of another task beside 10,000 of its own, at one priority, on PostgreSQL 18: about 0.8 times the time, since the peek reads the jobs of the other task where the first claim read them before.

Each claim statement costs what it cost before.
The additional time is that of a statement: under the custom plans of the drivers, planning the peek took about 0.7 ms and running it about 0.1 ms on PostgreSQL 18.

Each level that does not fill the slots adds a peek and its claims, and a level whose due jobs the worker cannot claim adds the scan of its queues:

- 500 queues whose heads are at −1, with jobs of 3 higher priorities behind them: 13 statements and about 45 ms per cycle on both versions, with a scan of the queues of about 3,000 buffers at each of the 3 levels.
- The same with 100 higher priorities: about 200 statements and 1.3 s per cycle.
- 500 queues, of which 450 run a job and 50 have a head that a producer holds, with an urgent job behind a background head: about 55 statements and 50 to 60 ms per cycle.
