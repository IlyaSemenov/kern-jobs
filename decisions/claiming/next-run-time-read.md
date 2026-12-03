# The next run time by a read of its own, by an index of the task

A claim cycle that ends with free slots reads the delay to the next run time of the pending jobs of the tasks of the worker in a statement of its own after the peek that found no ready level, and the worker sleeps until that time, at most its poll interval.
For each task of the worker, the read takes the first run time after the time of the first peek of the cycle and within the poll interval from the partial index `job_pending_task_idx` on `(task, run_at)` of the pending rows, and then the earliest of them.

```sql
select min((select run_at from job
            where state = 'pending' and task = w.task
              and run_at > $due_after and run_at <= now() + $within
            order by run_at limit 1))
from unnest($tasks) as w(task)
```

Every installation has the index, also one with the notifications off, whose workers sleep by the read too.
So the jobs of other tasks, of any priority and class, neither hide a job of the worker from the read nor wake an idle worker at their run times; only the notification of their commit wakes a worker that listens.

The measurements of this decision, other than those of the wake at the 50th run time and of the peek, below, ran in a KVM virtual machine with 4 virtual CPUs of an Intel Core i7-7700 and 7.8 GiB of memory, with the data directory on tmpfs and `fsync`, `synchronous_commit`, and `full_page_writes` off, and on PostgreSQL 18 also on a virtual disk with all three on and the notifications on.
PostgreSQL and the benchmarks, on Bun 1.4.4 and postgres.js without prepared statements, shared 3 of the 4 virtual CPUs.
Throughputs are medians of the ratios of 15 pairs of rounds, alternating which design ran first.
They compared the code of commit `bff7ead`, without the index, which read the first 50 run times of each priority and class, as [below](#the-first-50-run-times-of-each-priority), with the same code with the index and the read above.
A count of buffers counts every access, also a repeated one to the same buffer, and a delay ends at the claim of the job.

What the index saves:

- One transaction enqueued 50 jobs of another task of the same priority and class, due 0.1 seconds before a job of the worker due 2.45 seconds later, which sent one notification to a listening worker of the default poll interval of 30 seconds: on PostgreSQL 15 and 18, the bounded read did not take the job of the worker, which waited for the poll and was claimed about 27.6 seconds after its run time, and with the index within 30 ms after it; 200 jobs of other tasks due at the same time as the job of the worker gave the same.
- Beside 100,000 deferred jobs of another task, the read accessed 5 buffers on PostgreSQL 15 to 19, under custom and generic plans; reading until the first job of the worker by the indexes of the priorities accessed 1,825, and beside deferred jobs across 100 priorities and both classes, the bounded read about 101,500.
- Beside 100,000 ready jobs of a task whose handler stopped and a stream of about 190 jobs of other tasks a second, 8 idle workers that listened and their producer took together 6.6 times less CPU of PostgreSQL on version 18 than with the bounded read, and the peeks and reads of the workers accessed 16 times fewer buffers.
- In a stream of 6,400 jobs of other tasks beside the same ready jobs, the 95th percentile of the delay from the run time to the claim of 64 jobs of the worker, due about 0.45 seconds after their enqueues, was 6.6 times shorter with 8 listening workers on version 18, and 7.4 times shorter with one.

What it costs:

- An insert of a pending job, a return to pending, such as of a retry, and a change of `run_at` of a pending row write one more index entry, about 76 bytes more of WAL for each job, 532 rather than 456 for the insert of one job by an enqueue; a claim and a complete write as much WAL as without it.
- `enqueueMany` of 40,000 jobs ran 5.4%, 5.1%, and 9.2% slower on PostgreSQL 15, 18, and 19 on tmpfs, and 10.5% slower on version 18 on the disk; enqueues of one job ran from 7.1% slower to 3.8% faster by version and concurrency.
  An insert of rows of distinct run times by one statement of SQL ran about 22% slower, and an update of the run time of every pending job 16% to 21% slower.
- A worker of 3,000 jobs of empty handlers ran 3.1%, 1.8%, and 0.7% slower at 1, 8, and 32 slots on version 18.
- The index took 0.63 MiB for 100,000 pending rows of mostly equal keys, and 3.03 MiB for 100,000 distinct run times of one task.
- A probe for each task of the worker also reads the index for its tasks without pending jobs: with 128 tasks in the manifest and the deferred jobs of only one of them, the read accessed 386 buffers, where the bounded read accessed 14.

The index also serves statements that the read does not run, by plans that depend on the statistics:

- The deletion of 100 pending jobs of one task from 100,100 by a filter of the task accessed 204 buffers rather than 1,630.
- Beside 100,000 ready jobs of another task, a custom plan of the peek of a worker of one task accessed 10 buffers rather than 1,517; a generic plan kept the scan of the priorities.

On PostgreSQL 15.20, a worker with 16 tasks and one free slot claimed a job with 100,000 jobs of another task spread across 500 queues.
Each cycle filled the slot before it needed to read the next run time.
The table gives median times for the whole cycle across 15 paired rounds with alternating run order.

| Queue contents                                                                                                                          | Without the task index | With the task index |
| --------------------------------------------------------------------------------------------------------------------------------------- | ---------------------: | ------------------: |
| The 100,000 jobs are deferred. The worker's only ready job is in the 501st queue.                                                       |               13.14 ms |            19.56 ms |
| The 100,000 jobs are ready. The worker's only ready job is in the 501st queue.                                                          |               80.58 ms |            18.23 ms |
| Each of the 500 queues also holds two ready jobs of the worker, with the lower-priority job at its head. The 100,000 jobs are deferred. |               17.68 ms |            17.99 ms |

With the worker's job in the 501st queue, the custom plan of `claimQueued` used the task index to look up the head of each candidate queue.
When the other jobs were deferred, this raised buffer accesses from 3,804 to 18,862, and the cycle took longer in 14 of 15 pairs.
When the other jobs were ready, the same lookup reduced buffer accesses from 104,119 to 18,851.

## The first 50 run times of each priority

The read can visit every priority of the pending rows of each class, by the indexes of the priorities, and take of each the first 50 run times of any task after the time of the first peek of the cycle and within the poll interval, and the first of a task of the worker among them.

```sql
(select min(s.run_at)
 from (select run_at, task from job
       where state = 'pending' and queue is null and priority = $priority
         and run_at > $due_after and run_at <= now() + $within
       order by run_at limit 50) s
 where s.task = any($tasks))
```

It needs no index of its own, so it costs the writes nothing.
But a job of the worker behind 50 run times of other tasks of its priority and class waits for a later cycle, such as of the poll, up to 30 seconds after its run time for a worker that listens, and the read touches rows of each priority, more with more priorities, as measured above.
The bound of 50 keeps the run times of other tasks from waking an idle worker, since the cycles of such wakes would claim nothing.

### A short check when the 50 run times are of other tasks

The bounded read can also take the 51st run time, which tells that the 50 may hide a job of the worker, and check again soon when the 51st comes before the earliest run time of the worker that the read found, or the read found none.
It needs no index either, but beside 100,000 ready and 20,000 deferred jobs of another task, 8 idle workers that listened ran 7.5 cycles a second together, where the bounded read and the index both ran 0.24.
In the transaction of 50 jobs of another task above, the job of the worker was claimed about 0.6 seconds after its run time.

### A wake at the 50th run time to read on

Without a job of the worker among the 50, the read can give the 50th run time, at which the worker wakes and the next read starts after it, so a job of the worker behind other tasks also starts at its run time.
But the cycles of these wakes, which claimed nothing in the stream below, run a peek that rereads the ready jobs of other tasks that it passes before a job of the worker, which pile up while their handlers are stopped or behind.
Beside a worker of another task that ran 10,000 jobs with run times 5 ms apart, each idle worker ran 3.8 cycles a second, one for 50 run times, with a poll interval of 1 or 30 seconds, where polling ran 1 and 0.03; the statements of 16 idle workers took together about 0.3 times the time of those of the worker that ran the jobs, and at a poll interval of 30 seconds about 25 times what their polls took.
A larger bound only lowers the rate of these wakes, which a denser stream raises again, and makes each cycle of a notification read more rows.
Without these wakes, beside the same stream, each of 16 idle workers ran 0.99 and 0.02 cycles a second at the poll intervals of 1 and 30 seconds, as polling, and at 1 second their statements took about 1.04 times the time of the peeks of polling alone.

## Reading until the first job of the worker

The bounded read without its bound, with the task in the condition of the probe of each priority, finds the first job of the worker behind any number of jobs of other tasks by the indexes of the priorities, and costs the writes nothing.
But it reads every deferred job of other tasks before the first one of the worker within the poll interval, on every idle cycle of every worker: 1,825 buffers rather than 5 beside 100,000 deferred jobs of another task, and the 95th percentile of its delays in the stream above on PostgreSQL 18 was 7 times that of the index with 8 workers and 4.6 times with one.

## An index of the jobs deferred at their enqueue

A partial index on `(task, run_at)` of only the pending rows with `run_at > created_at` keeps the writes of the jobs that an enqueue makes due at once as without the index.
But it writes as much as the full index for every deferred job, and it misses a job that an enqueue makes due at once after the first peek of the cycle, which the read must still find by the bounded read of the priorities: the 95th percentile of the delay in the stream above was 9 times that of the full index with 8 workers, and the idle workers beside ready jobs of other tasks saved little.

## The next run time in the peek

The measurements of this section and of the [wake at the 50th run time](#a-wake-at-the-50th-run-time-to-read-on) ran on the bounded read, in a KVM virtual machine with 4 virtual CPUs of an Intel Core i7-7700 and 8 GB of memory, which PostgreSQL 18.7 and the benchmark on Bun 1.4.4 shared, with the data directory on tmpfs and `fsync`, `synchronous_commit`, and `full_page_writes` off.
They ran claim cycles on one connection of postgres.js, which the driver of kern-db uses without preparing its statements, and on one that prepares each statement, whose reuse `pg_prepared_statements` showed: about 31,000 executions of the peek by a generic plan and 18 by a custom one.

The peek can compute the next run time in a `CASE` that reads it only when neither class has a ready level, so a cycle that fills its slots never executes it, and a cycle with free slots sends no statement more.
But PostgreSQL plans the whole statement at every execution of an unprepared statement, and the planning took about 2.5 times that of the peek alone, which every peek pays, also on the path that fills the slots.
These measurements ran with `jit = off`, on an earlier read of its own that also gave the 50th run time of other tasks, which a cycle that fills its slots does not run; prepared, the connection prepared each of its statements, also the claims:

| Cycle, unprepared                  | Peek with the read, to the peek alone | Read of its own, to the peek alone |
| ---------------------------------- | ------------------------------------- | ---------------------------------- |
| 8 slots that a ready backlog fills | 1.65                                  | 1.00                               |
| Same beside 100,000 deferred jobs  | 1.48                                  | 0.97                               |
| Idle, beside 100,000 deferred jobs | 3.3                                   | 2.4                                |

Prepared, the peek with the read cost 1.06 times the peek alone in the busy cycle, and an idle cycle cost about as much as with the read of its own, both about 3 times the peek alone.
So the peek with the read matches the read of its own only by prepared statements, which the drivers of kern-db do not send, and a read of its own adds no statement to the busy cycle, only the time column of the peek.
A worker of one slot with a ready backlog, in 15 rounds against the worker without the read, ran a median of 333 jobs a second against 347, slower in 14 of the rounds; at 8 slots 1193 against 1232, and at 32 about the same, by measurements that did not tell what costs the difference.

A second measurement ran the peek with the read and the read of its own as above, with no statement prepared or with only the peek prepared, whose reuse `pg_prepared_statements` showed; the median time of a cycle, to that of the read of its own unprepared:

| Cycle                              | Peek with the read, unprepared | Peek with the read, peek prepared | Read of its own, peek prepared |
| ---------------------------------- | ------------------------------ | --------------------------------- | ------------------------------ |
| Empty queue                        | 1.02                           | 0.19                              | 0.69                           |
| 8 slots that a ready backlog fills | 1.65                           | 0.73                              | 0.61                           |

So with a prepared peek, the peek with the read costs an idle cycle less than the read of its own, one statement rather than two, and a cycle that fills its slots more.

With the default `jit = on`, the estimated cost of the peek with the read crossed `jit_above_cost` beside 100,000 deferred jobs with statistics, and its compilation took about twice that of the peek alone, in every unprepared execution; the read of its own stays far below the threshold.

## The next run time of any task

`min(run_at)` of the pending rows of each priority reads one index entry per priority.
But every idle worker would wake at each run time of a job of another worker's task: with 16 idle workers, 16 cycles for each such job, where polling sends 16 a second.
