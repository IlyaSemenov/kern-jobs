# Priorities

To start urgent jobs ahead of background work while the workers are busy, give the background work a lower `priority`, or the urgent jobs a higher one.
When a worker has a free slot, it chooses the job of the highest priority among the due jobs that it can start.

For example, when every tenant recalculates its metrics at night, a rating that a like enqueues right after the recalculations waits until the workers have started all of them.
Give the recalculation a priority below the default, `0`:

```ts [src/tasks.ts]
export const recalculateMetricsTask = defineTask("metrics.recalculate", {
  scoped: true,
  key: true,
  priority: -1,
})

export const updateRatingTask = defineTask("posts.updateRating").withPayload<{ postId: string }>()
```

A rating then starts at the next free slot, ahead of the recalculations that have not started yet.

A priority is an integer from -32768 to 32767, where a higher value is more urgent, and `0` by default.
Jobs of one priority start in the order in which they would start without priorities.

## Priority of a payload or of an enqueue

Give a priority as any other [option of a task](./#options-of-a-task): in `defineTask`, from the payload in `withOptions`, or in the [overrides](./enqueue#overriding-options) of one enqueue, such as the `enqueue` of a [schedule](./schedules).

For example, when a change of the search index makes you index every product again, thousands of jobs would hold the other tasks for hours.
Enqueue them with a priority below that of the task:

```ts
await jobs.enqueueMany(
  indexProductTask,
  productIds.map(productId => ({ productId })),
  { priority: -1 },
)
```

The jobs that the edits of products enqueue meanwhile keep the priority of the task, `0`, and start before the rest of the reindex.

To compute the priority from the payload, return it from `withOptions`:

```ts
export const sendNotificationTask = defineTask("notifications.send")
  .withPayload<{ userId: string; kind: "alert" | "digest" }>()
  .withOptions(({ kind }) => ({ priority: kind === "digest" ? -1 : 0 }))
```

Use a few fixed levels, such as `-1` for background work, `0` for most jobs, and `1` for urgent ones, rather than a value computed from your data, such as from the size of an account: a worker looks for due jobs one priority at a time from the highest, so each priority that has pending jobs above the due ones, or that it reaches to fill its slots, adds work to its claims.

## Priorities and queues

A [queue](./queues) runs its jobs one at a time, and a priority orders the jobs that wait for a free slot.
Give jobs a queue when they must not run at the same time, such as the syncs of one account, and a priority when they can run at the same time but some of them should start first.

A job in a queue waits for the jobs ahead of it in the queue, whatever their priorities: the queue starts its next job, the one due earliest, at the priority of that job, so an urgent job behind it starts no sooner.
So do not put jobs of different urgency into one queue unless they must run one at a time.

## What a priority does not change

- A priority does not interrupt running jobs: while long background jobs take every slot, an urgent job waits until one of them ends.
  To keep slots for urgent jobs, run a worker whose [manifest](../workers/) has only their tasks.
- A priority orders only due jobs: it does not shorten a [delay](./enqueue#delays), a [debounce](./keys#debounce), or the [backoff](../workers/retries#backoff) of a retry.
- Each worker chooses among the jobs of the tasks in its manifest.
- A job keeps its priority when it [retries](../workers/retries) without a merge, and the [failure job](../workers/failure-handlers#the-failure-job) of a job that fails for good gets the priority of the failed job.

A steady stream of urgent jobs can keep every slot busy indefinitely, and the less urgent jobs wait all that time.
Keep the urgent jobs few and short enough for your workers to keep up with them, and [watch the age of the oldest due job of each priority](../operations/monitoring#watch-the-priorities) to catch that.

## Jobs of a key

An enqueue with the [key](./keys) of a pending job gives the pending job the higher of the two priorities, in every key mode, also `keep`, so an enqueue never lowers the priority of a pending job.
In the example of the reindex, with a key of each product, an edit of a product raises its pending job of the reindex to `0`, and the reindex at `-1` leaves the pending job of an edit at `0`.

The same rule applies when a running job [merges with the pending job of its key](./keys#while-a-job-of-the-key-runs) and to the items of a [batch task](./keys#batches).

## Jobs that a handler enqueues

To give the jobs that a handler enqueues for its own work the urgency of the job that asked for it, pass them `job.priority`:

```ts [src/worker/tasks/reindex-catalog.ts]
import { createJobs } from "kern-jobs"

import { sql } from "../../jobs"
import { indexProductTask, reindexCatalogTask } from "../../tasks"

export default reindexCatalogTask.implement(async (_payload, { job }) => {
  const productIds = await listProductIds()
  await createJobs(sql, { scope: job.scope }).enqueueMany(
    indexProductTask,
    productIds.map(productId => ({ productId })),
    { priority: job.priority },
  )
})
```
