# Migrating from Graphile Worker

To switch an application from [Graphile Worker](https://worker.graphile.org/) to kern-jobs, define a task of kern-jobs for each task of Graphile Worker, replace the calls that add jobs with enqueues, and transfer the jobs that wait in Graphile Worker with `transferGraphileWorkerJobs`.

## Replace the API

Graphile Worker and kern-jobs have similar concepts, but their semantics differ, so check each task against the pages of kern-jobs that this list links:

- A task identifier becomes the name of a task of [`defineTask`](../tasks/), and `addJob` or `add_job` becomes [`jobs.enqueue`](../tasks/enqueue).
  In a migration of your application, call the SQL function [`enqueue`](../tasks/enqueue#enqueueing-from-sql) of kern-jobs instead of `graphile_worker.add_job`.
- A job key becomes a [key](../tasks/keys), which identifies a pending job within its task and scope rather than across all tasks.
  The mode `replace` becomes the default `keyMode: "replace"`, which also takes the payload and the run time of the latest event; to postpone the job by each event no further than a bound, use `keyMode: "debounce"`.
  kern-jobs has no mode that takes the new payload but keeps the run time, as `preserve_run_at` does.
- A named queue becomes a [queue](../tasks/queues), which starts its jobs in their order rather than its most urgent job first.
- A priority becomes a [priority](../tasks/priorities) of the opposite sign: a higher priority of kern-jobs starts first, a smaller one of Graphile Worker does.
- A crontab item becomes a [schedule](../tasks/schedules), which enqueues at most one job for the occurrences that it missed, while Graphile Worker can backfill each of them.

## Transfer the waiting jobs

`transferGraphileWorkerJobs` enqueues each job that waits in Graphile Worker in kern-jobs and deletes it from Graphile Worker, in one transaction.
Call it after `migrateJobs`, with your task definitions, such as in the script that applies your migrations.
Pass `migrateJobs` there the options of your deploy, such as [`notifications`](../workers/#start-jobs-as-soon-as-they-are-enqueued): a call without them turns the notifications off.

```ts [src/migrate.ts]
import { postgresJsDriver } from "kern-jobs/drivers/postgres-js"
import { migrateJobs } from "kern-jobs/migrations"
import { transferGraphileWorkerJobs } from "kern-jobs/transfer/graphile-worker"
import postgres from "postgres"

import { purgeExpiredSessionsTask, sendWelcomeEmailTask } from "./tasks"

const sql = postgres(process.env.DATABASE_URL!)
const driver = postgresJsDriver(sql)

await migrateJobs(driver)
const report = await transferGraphileWorkerJobs(driver, {
  tasks: [sendWelcomeEmailTask, purgeExpiredSessionsTask],
})
if (report.transferred > 0 || report.remaining > 0) {
  console.info("Graphile Worker transfer report", report)
}
await sql.end()
```

It transfers a job to the task whose name is the identifier of the job, with its payload and its run time, and rejects a job of an identifier without such a task, which rolls the whole transfer back.
Like `migrateJobs`, it takes a driver, a `Database` of kern-db, or a `Db` of kern-orm, and inside a transaction of that database it commits or rolls back with the transaction.
It supports the schemas of Graphile Worker 0.16 to 0.18; pass `graphileSchemaName` for a schema other than `graphile_worker`, and `schemaName` for a schema of kern-jobs other than `kern_jobs`.

Follow these steps:

1. Stop the workers of Graphile Worker, including its crontab: a worker that still runs would run the old jobs while kern-jobs runs the new ones.
   If several jobs of Graphile Worker can merge into one pending job of kern-jobs, stop the old version of your application from adding those jobs.
   Wait for the locks of those jobs and of their queues to expire, or unlock them.
   Transfer them in one call, since a later call keeps the job that an earlier one transferred while it is pending.
2. Deploy the application with kern-jobs, which calls `transferGraphileWorkerJobs` before its workers start.
3. Check the [jobs that stay in Graphile Worker](#jobs-that-stay-in-graphile-worker) in the report, and keep calling the function at each deploy until no identifier has `unavailable` jobs.
4. Drop the schema of Graphile Worker once you no longer need the jobs that stay in it, judging by a report of a call after the old version of your application stopped adding jobs to it.
   Alternatively, let the transfer [drop it](#drop-the-schema-of-graphile-worker) once no job stays in it.

Calling the function again transfers only the jobs that are still waiting, but reads every job that stays in Graphile Worker each time; without the schema of Graphile Worker, it runs one quick query, so the call can stay at the start of your application.

### Drop the schema of Graphile Worker

Pass `dropGraphileSchemaIfEmpty: true` to drop the schema of Graphile Worker in the transaction of the transfer once no job stays in it, so that the call at each start of your application ends the migration by itself:

```ts
const report = await transferGraphileWorkerJobs(driver, {
  tasks: [sendWelcomeEmailTask, purgeExpiredSessionsTask],
  dropGraphileSchemaIfEmpty: true,
})
if (report.transferred > 0 || report.remaining > 0 || report.graphileSchemaDropped) {
  console.info("Graphile Worker transfer report", report)
}
```

`report.graphileSchemaDropped` is true if this call dropped the schema.
Any job that stays in Graphile Worker keeps the schema, also a `skipped` or an `exhausted` one: return `[]` instead of `null` from `map` for the jobs that you do not need, and delete the `exhausted` ones yourself, since `map` does not get them.
The drop is safe while the old version of your application still adds jobs: each job that it adds is either transferred or keeps the schema, and once the schema is gone, its `add_job` fails.

The drop takes everything in the schema with it and, by `CASCADE`, the objects of other schemas that depend on it, such as a view of your application that reads `graphile_worker.jobs`.

### What a transferred job gets

A transferred job follows the definition of its task in kern-jobs rather than its options in Graphile Worker:

- It takes the key, the queue, the priority, and `maxAttempts` of the task.
- A new job gets a full budget of attempts, also one that already failed some attempts in Graphile Worker.
- A job whose key has a pending job that the same call inserted merges into it, as its enqueue would, so jobs of Graphile Worker that one call transfers to one key of kern-jobs become one.
  The jobs transfer in the order of their ids in Graphile Worker, in which it first added them, since a job that it replaces by its job key keeps its id; so the payload that a `keyMode: "replace"` task keeps is that of the job added last, which need not be the latest event.
- A job whose key has a pending job that the call did not insert, such as one that your application enqueued after the switch, adds no job and leaves that job as it is, with its payload, run time, priority, and [key mode](../tasks/keys#while-a-job-of-the-key-runs).
- The items of a [batch task](../tasks/keys#batches) append to the pending job of their key, also one that your application enqueued.
- A job of a [debounced](../tasks/keys#debounce) task runs `delay` seconds after the transfer rather than at its run time in Graphile Worker, which can be earlier or later.

The report counts the results of the enqueues: `created` jobs, enqueues `merged` into a job that the call created or into a batch, and enqueues that `kept` a pending job that already existed as it was.

### Map jobs to other tasks

When a task of kern-jobs has another name, payload, or kind than its task of Graphile Worker, pass `map`, which returns the enqueues of a job, or `null` to leave the job in Graphile Worker, or `undefined` to transfer it as usual:

```ts
const report = await transferGraphileWorkerJobs(driver, {
  tasks: [sendWelcomeEmailTask],
  map(job) {
    // A crontab job, which a schedule of kern-jobs replaces.
    if (job.identifier === "sessions.purge") return null
    // A task whose payload became the items of a batch task.
    if (job.identifier === "search.reindexProducts") {
      const { productIds } = job.payload as { productIds: string[] }
      return { task: indexProductTask, items: productIds }
    }
    // A job of a tenant, which became a job of a scoped task.
    if (job.identifier === "reports.build") {
      const { tenant, ...payload } = job.payload as { tenant: string; reportId: string }
      return { task: buildReportTask, payload, scope: tenant }
    }
    return undefined
  },
})
```

- A job of a [batch task](../tasks/keys#batches) needs its `items`, and a job of a [scoped](../tasks/scopes) task needs its `scope`, so map every job of such a task.
- `overrides` of an enqueue, such as `{ runAt: job.runAt }` or `{ priority: -job.priority }`, apply to that enqueue as to `jobs.enqueue`; an enqueue of `map` keeps the run time of the job only when it passes `runAt`.
- An array of enqueues turns one job into several, and an empty array deletes the job from Graphile Worker without an enqueue, which the report counts as `transferred`.
- The job that `map` gets has the options of Graphile Worker too: its `queue`, `key`, `priority`, `runAt`, `attempts`, `maxAttempts`, and `lastError`.

### Jobs that stay in Graphile Worker

The report counts the jobs that the call `transferred` and those `remaining` in Graphile Worker, and `byIdentifier` counts them for each identifier, dividing those that stay into:

- `skipped`: `map` returned `null` for them; they stay at every call until you drop the schema, so return `[]` from `map` instead to delete them.
- `exhausted`: they have no attempts left, so Graphile Worker no longer runs them, and they stay until you drop the schema.
- `unavailable`: Graphile Worker runs them or another job of their queue, or something added them while the transfer ran; a later call transfers them.

A queue whose job Graphile Worker runs keeps its other jobs too, so that kern-jobs does not run them at the same time.
A job that Graphile Worker was running when its worker stopped stays locked for 4 hours, unless you unlock it with `graphile_worker.force_unlock_workers`, and so do the other jobs of its queue.

A job that a later call transfers, other than the items of a batch task, leaves a pending job of its key in kern-jobs as it is, even one that an earlier call transferred from an older job of Graphile Worker.
The transfer protects only the jobs that it moves: while Graphile Worker still runs jobs or gets new ones, the two queues run their jobs independently, without the order of a queue or the merges of a key between them.
