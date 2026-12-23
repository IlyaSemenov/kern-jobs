# Priority within a queue

A queue is as urgent as its head and starts its jobs in their order whatever their priorities ([Claiming](../contributing/architecture/claiming.md#priorities)), so an urgent job behind background jobs of its queue waits for them at their priority.
An application whose urgent and background jobs of one entity must not run at once has no way to shorten the wait of the urgent one while keeping them apart.

- A queue as urgent as its most urgent ready job, which raises every job ahead of it ([decision](../contributing/decisions/claiming/queue-urgency-of-head.md)).
- A mutex of a group that starts its jobs by priority rather than in order, as Graphile Worker and BullMQ with a concurrency of 1 do, and pg-boss under its `singleton` and `stately` policies, except that of several jobs of one key that a fetch reads it keeps an arbitrary one ([comparison](../contributing/comparison/priority.md#priority-within-and-across-queues)).
- Open question: whether either needs an index by priority within each queue, and its cost for the claim of the queues that do not use it.
