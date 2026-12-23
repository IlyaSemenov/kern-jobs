# The transfer keeps a pending job that it did not insert

`transferGraphileWorkerJobs` inserts a job of Graphile Worker unless its key has a pending job in kern-jobs, and leaves that job unchanged, with its payload, run time, queue, attempts, priority, and key mode; it merges a job only into a pending job that an earlier enqueue of the same call inserted.
The items of a batch task still append to the open batch of their key, since an append drops no event.

A pending job of the key that the call did not insert can carry a later event, such as an enqueue of the application after it switched to kern-jobs.
For example, a reminder of a deadline keyed `task:42` that the application rescheduled after the switch carries the current deadline, and the job of Graphile Worker the old one.

```ts
// replace task: before, the pending job took the payload and the run time of Graphile Worker
await transferGraphileWorkerJobs(driver, { tasks: [remindTask] })
// report: { created: 0, merged: 0, kept: 1, ... }, the pending job keeps the current deadline
```

## Merging as any enqueue

Merging every job into the pending job of its key by the mode of its enqueue needs no state in the transfer, and a job of a `replace` task that Graphile Worker got after an earlier call, while the old version of the application still added jobs, replaces the payload of the job that the earlier call moved, as the later event.

But a `replace` task takes the older payload and run time of Graphile Worker over the later event of the application, and a `debounce` task the older payload, with a run time of its window.
The override `keyMode: "keep"` does not help: the merge keeps the payload and the run time but sets the key mode of the pending job to `keep`, so when a running job of the key fails and is retried, the [merge on failure](../settlement/merge-on-failure.md) deletes the later pending job and returns the running one with its older payload.

## A `keep` merge that leaves the key mode

A `keep` merge that leaves the key mode of the pending job, rather than setting its own, would fix the override for every enqueue, not only for the transfer, and the transfer would need no statement of its own.

But the key mode of the latest enqueue is a contract of its own: it decides the [merge on failure](../settlement/merge-on-failure.md) by the newest producer code during a rolling deploy, and an enqueue in another mode ends a [debounce window](../enqueue/debounce-window.md).
It would also need a migration that recreates the SQL function `enqueue`, and the merge would still raise the priority of the pending job.

## Merging a debounced job

A debounce merge never moves the run time of the window backwards, so it looks safe, but it takes the payload, the queue, and the attempt budget of the enqueue, as `replace` does, so it would overwrite the later event as well.
