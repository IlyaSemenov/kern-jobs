# The next run time by a read of its own, bounded per priority

A claim cycle that ends with free slots reads the delay to the next run time of the pending jobs in a statement of its own after the peek that found no ready level, and the worker sleeps until that time, at most its poll interval.
The read visits every priority of the pending rows of each class and takes of each the first 50 run times of any task after the time of the first peek of the cycle and within the poll interval, in their order by the index of the priorities of the class, and the first of a task of the worker among them.

```sql
(select min(s.run_at)
 from (select run_at, task from job
       where state = 'pending' and queue is null and priority = $priority
         and run_at > $due_after and run_at <= now() + $within
       order by run_at limit 50) s
 where s.task = any($tasks))
```

It wakes a worker at the run time of its own job when that is among the 50 of its priority and class; a job of the worker behind 50 run times of other tasks waits for a later cycle, such as of the poll, so the run times of other tasks never wake an idle worker.

The measurements ran in a KVM virtual machine with 4 virtual CPUs of an Intel Core i7-7700 and 8 GB of memory, which PostgreSQL 18.7 and the benchmark on Bun 1.4.4 shared, with the data directory on tmpfs and `fsync`, `synchronous_commit`, and `full_page_writes` off.
They ran claim cycles on one connection of postgres.js, which the driver of kern-db uses without preparing its statements, and on one that prepares each statement, whose reuse `pg_prepared_statements` showed: about 31,000 executions of the peek by a generic plan and 18 by a custom one.

## The next run time in the peek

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

## A wake at the 50th run time to read on

Without a job of the worker among the 50, the read can give the 50th run time, at which the worker wakes and the next read starts after it, so a job of the worker behind other tasks also starts at its run time.
But the cycles of these wakes, which claimed nothing in the stream measured below, run a peek that rereads the ready jobs of other tasks that it passes before a job of the worker, which pile up while their handlers are stopped or behind.
Beside a worker of another task that ran 10,000 jobs with run times 5 ms apart, each idle worker ran 3.8 cycles a second, one for 50 run times, with a poll interval of 1 or 30 seconds, where polling ran 1 and 0.03; the statements of 16 idle workers took together about 0.3 times the time of those of the worker that ran the jobs, and at a poll interval of 30 seconds about 25 times what their polls took.
A larger bound only lowers the rate of these wakes, which a denser stream raises again, and makes each cycle of a notification read more rows.
Without these wakes, beside the same stream, each of 16 idle workers ran 0.99 and 0.02 cycles a second at the poll intervals of 1 and 30 seconds, as polling, and at 1 second their statements took about 1.04 times the time of the peeks of polling alone.

## The next run time of any task

`min(run_at)` of the pending rows of each priority reads one index entry per priority.
But every idle worker would wake at each run time of a job of another worker's task: with 16 idle workers, 16 cycles for each such job, where polling sends 16 a second.

## Reading until the first job of the worker

The same read without the bound of 50 finds a job of the worker behind any number of jobs of other tasks.
But no index orders the pending jobs of a task by `run_at`, so it reads every deferred job of other tasks before the first one of the worker, on every idle cycle of every worker.

## No bound by the poll interval

Without the bound, the read takes the 50 run times of each priority whatever their time, which the sleep, at most the poll interval, cannot use: at 20 priorities of deferred jobs due a minute later, the read with the bound of 30 seconds read 163 buffers where the one without it read 456.

## An index with the task

A partial index of the pending rows on `(task, run_at)` gives the next run time of each task of the worker by one probe, and one on `run_at` bounds the read across the priorities.
Either is one more index that an enqueue, a retry, and a change of the run time of a pending job write, and that vacuum cleans of the rows that leave the pending state, for a read that only idle workers run; what it costs is not measured yet ([backlog](../../backlog/next-run-time-by-task-index.md)).

BullMQ on PostgreSQL wakes an idle worker when the next delayed job of its queue is due, and a worker there serves one queue ([docs](https://github.com/taskforcesh/bullmq/blob/v6.7.5/docs/gitbook/guide/postgresql.md?plain=1#L275-L279), [source](https://github.com/taskforcesh/bullmq/blob/v6.7.5/src/postgres/postgres-queue-backend.ts#L2186-L2287)).
