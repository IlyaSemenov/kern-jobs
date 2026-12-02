# Running Workers

A worker runs the jobs of your tasks in the process that starts it.
Implement each task with the handler of its jobs, as the default export of a module of its own:

```ts [src/worker/tasks/index-product.ts]
import { indexProduct } from "../../search"
import { indexProductTask } from "../../tasks"

export default indexProductTask.implement(async ({ productId }) => {
  await indexProduct(productId)
})
```

List the implementations in a manifest:

```ts [src/worker/manifest.ts]
import { defineManifest } from "kern-jobs/worker"

import indexProduct from "./tasks/index-product"
import purgeExpiredSessions from "./tasks/purge-expired-sessions"

export const manifest = defineManifest({ tasks: [indexProduct, purgeExpiredSessions] })
```

Register [schedules](../tasks/schedules) in the manifest to enqueue recurring jobs.

To run the tasks and schedules of several modules of your application in one worker, give each module a manifest of its own and merge them:

```ts [src/worker/manifest.ts]
import { mergeManifests } from "kern-jobs/worker"

import { billingManifest } from "../billing/worker"
import { searchManifest } from "../search/worker"

export const manifest = mergeManifests(billingManifest, searchManifest)
```

Implement each task in one of the merged manifests only, and give each schedule an ID that no other schedule of them uses.

Start a worker with the manifest and a driver of your database client:

```ts [src/worker/start.ts]
import { postgresJsDriver } from "kern-jobs/drivers/postgres-js"
import { startWorker } from "kern-jobs/worker"
import postgres from "postgres"

import { manifest } from "./manifest"

const sql = postgres(process.env.DATABASE_URL!)

const worker = startWorker(postgresJsDriver(sql), { manifest })
```

The worker takes the jobs of the tasks of its manifest as they become due, runs their handlers, and deletes each job whose handler returns.
A job whose handler throws [runs again later](./retries).

If your schema is not `kern_jobs`, pass its name as `schemaName`.

Create the schema with [`migrateJobs`](../getting-started#create-the-schema) before the worker starts: a worker takes no jobs in a schema that is missing or lacks the changes of its version of kern-jobs, and [reports](../operations/monitoring#report-errors) it until the schema is up to date.

[Database Clients and Transactions](../database-clients) shows how to start a worker on node-postgres or kern-orm, and [how many connections](../database-clients#connections-of-a-worker) it needs.

## Run several jobs at once

A worker calls its handlers as async functions in the process that started it, on the one thread of its event loop; it starts no threads or processes.
It runs one job at a time.
To run more, pass `concurrency`, the number of handlers that the worker keeps running at once:

```ts
const worker = startWorker(driver, { manifest, concurrency: 10 })
```

The handlers take turns as `Promise.all` would run them: while one awaits a query or a request, the others go on.
So `concurrency` speeds up handlers that wait, and does nothing for code that computes without `await`, such as resizing an image in JavaScript.
Such code stops every other handler and the worker itself: when it takes longer than the [lease](./leases), the leases of the running jobs expire, and another worker runs these jobs again.

- Move heavy computation out of the event loop, to a worker thread or a child process that the handler awaits.
- To use several CPU cores, start several processes with a worker in each: every job goes to one of them.

Give the client a connection for each handler that queries the database through it, besides the two of the worker, so that the handlers and the worker do not wait for one another:

```ts [src/worker/start.ts]
// 10 handlers that query through `sql`, the heartbeat of the worker, and the queries that take jobs and record their outcomes.
const sql = postgres(process.env.DATABASE_URL!, { max: 12 })

const worker = startWorker(postgresJsDriver(sql), { manifest, concurrency: 10 })
```

To limit a group of tasks on its own, such as heavy renders, start another worker with a manifest of these tasks and its own `concurrency`.
Each worker keeps one connection of its client, so give a client of several workers a connection for each of them and at least one more.

## Start jobs as soon as they are enqueued

A worker that has free slots sleeps a second between its checks for due jobs, so a new job can wait that second, and the time of the check, before an idle worker starts it.
Pass `pollInterval` in seconds to change the sleep.

To have idle workers look for a job as soon as its enqueue commits, turn on the notifications of the schema where you call `migrateJobs`:

```ts [src/migrate.ts]
await migrateJobs(postgresJsDriver(sql), { notifications: true })
```

PostgreSQL then sends a notification, by `NOTIFY`, when a transaction that adds a job commits, and each listening worker with a free slot looks for due jobs without waiting for its next poll.
A notification is only a hint to look: the worker takes the jobs that are due then, and its poll finds the jobs that no notification announces in time.
Enqueues send it through `createJobs` and the [SQL functions](../tasks/enqueue#enqueueing-from-sql) alike, from any service that writes to the schema.
The workers need no option: each reads at its start whether the schema notifies, and listens if its [driver can](../database-clients#connections-of-a-worker).

`migrateJobs` sets the notifications on every call, and a call without the option turns them off.
So pass the same value in every call of `migrateJobs` for the schema: a script that calls `migrateJobs(driver)` turns off the notifications that your deploy turned on.
Change the value in one deploy at a time: calls that run at once with different values leave either of them.

To turn the notifications on or off, run `migrateJobs` with the new value as the database role that owns the table `job`, and then restart the workers, such as one at a time: each follows the setting from its start.
Until it restarts, a worker that started with the notifications off keeps polling, and one that listens keeps its listening connection, which gets nothing once they are off.
A call that changes the setting waits for the writes to the table `job` in progress, and then blocks the others until its transaction ends, as a migration does.

### What the poll still finds

Workers keep polling with the notifications on, and the poll starts the jobs that no notification announces in time:

- A job that becomes due later, such as an enqueue with a [delay](../tasks/enqueue#delays) or a [retry](./retries) after its backoff: nothing wakes a worker at its run time.
  A later check of a worker may take it: its poll, or an earlier one, such as when a slot frees or another notification arrives.
- A job enqueued while the listening connection of a worker is lost: the worker reports the loss to [`onError`](../operations/monitoring#report-errors) with the source `listen`, its driver reconnects, and the worker looks for jobs as soon as it listens again.
- The next job of a [queue](../tasks/queues) when the worker that finished the previous one does not take it, such as a worker that is stopping.

So choose `pollInterval` by how long such jobs may wait, and do not rely on notifications to start a delayed job on time.

### What notifications cost

- Each driver whose workers listen keeps one more connection, beside the pool of its client, which its workers share: create one driver, such as `postgresJsDriver(sql)`, and pass it to every worker of the client.
  Connect it to PostgreSQL directly or through a pooler in session mode, as the other [connections of a worker](../database-clients#connections-of-a-worker).
- Connections that enqueue at once can commit more slowly, and an enqueue of many jobs can take longer.
- A transaction whose enqueue sent a notification, as one that adds a job does, cannot be prepared for a two-phase commit, `PREPARE TRANSACTION`.
- The role that enqueues needs `EXECUTE` on the function `pg_notify`.
- Every listening worker of the schema gets the notifications of all its jobs, also of the jobs of tasks that it does not run.
  After a notification that finds it no job, the notifications of the next 50 ms start at most one more check, at the end of those 50 ms; the poll looks for jobs whenever it is due.
- Do not send notifications of your own on the channel `kern_jobs`.
- Do not keep a connection that listens, to any channel, inside a long transaction: the notifications then pile up in PostgreSQL, and once they fill its queue, a transaction that sends one, such as one that adds a job, fails at its commit, with the writes of your application in it.
