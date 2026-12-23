# A queue is as urgent as its head

A queue takes part in the claims of the level of its head, the job that it starts next by `(run_at, id)` among the ready jobs of the tasks of the claiming worker, whatever the priorities of the jobs behind the head:

```sql
and (select h.priority from job h
     where h.state = 'pending' and h.scope = c.scope and h.queue = c.queue and h.run_at <= $now and h.task = any($tasks)
     order by h.run_at, h.id limit 1) = $level
```

The jobs of a queue start in their order, and a priority orders the queues against each other and against the jobs without a queue.
An urgent job behind background jobs of its queue waits for them, at their priority.

## A queue as urgent as its most urgent ready job

A queue could take the level of its most urgent ready job, a priority inheritance, and start its head at that level, so that an urgent job behind background jobs of its queue starts sooner.
But one urgent job then raises every job ahead of it in its queue above the background jobs of other queues and without a queue, which the application did not ask, and the scan of queues would need an index by priority within each queue to find that job.

A queue that starts its most urgent ready job next, rather than its head, would break the order of a queue, which its contract keeps.

Graphile Worker, BullMQ with a concurrency of 1, and pg-boss under its `singleton` and `stately` policies start the most urgent ready job of a queue or key next; pg-boss under `key_strict_fifo` orders only the heads of its keys by priority, as kern-jobs orders its queues.
