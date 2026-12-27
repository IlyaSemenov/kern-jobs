# kern-jobs

## 1.0.0

### Major Changes

- 8bc3456: The public API is stable as of 1.0: breaking changes require a new major version.

### Patch Changes

- 6059da1: Bump kern-orm and kern-migrations to 1.0.0.
- 7e38cee: Fix `transferGraphileWorkerJobs` failing when the package manager installs several copies of kern-db, such as in an application that depends on an older version of it.

## 0.15.0

### Minor Changes

- 0303b8e: Require postgres.js 4.4.0 or later in the worker and `migrateJobs`.

### Patch Changes

- b42b1dc: Bump kern-orm to 0.53.0 and kern-migrations to 0.22.0.
- d49688e: Fix `TerminalError`, `RetryError`, and `BatchItemsError` being handled as ordinary errors, and `instanceof HandlerAbort` being false, when an application loads several copies of kern-jobs, all of this version or later.

## 0.14.2

### Patch Changes

- 4ead291: Bump kern-orm to 0.50.0 and kern-migrations to 0.20.1.

## 0.14.1

### Patch Changes

- faa1582: Bump kern-orm to 0.49.0 and kern-migrations to 0.18.1.

## 0.14.0

### Minor Changes

- 8cda332: `migrateJobs` called without `notifications` keeps the notifications as they are, rather than turning them off.

## 0.13.0

### Minor Changes

- 3c7f7db: Add `notifications` to `migrateJobs`: with it on, an idle worker starts a new job soon after its enqueue commits rather than at its next poll.
- bff7ead: Without `pollInterval`, a worker that listens to the notifications that `migrateJobs` turned on checks for jobs every 30 seconds rather than every second.
- 1b4bf54: Require a driver of kern-orm 0.37 or later, or kern-db 0.21 or later, in the worker and `migrateJobs`.
- 38a9a60: An idle worker starts a delayed job, a retry, or a debounced job at its run time rather than at its next poll.

## 0.12.0

### Minor Changes

- c4a2ee0: Add `transferred` to the report of `transferGraphileWorkerJobs`: the count of the jobs that the call transferred from Graphile Worker.

## 0.11.0

### Minor Changes

- b7556ad: Add the opt-in `dropGraphileSchemaIfEmpty` of `transferGraphileWorkerJobs` to drop the schema of Graphile Worker when no job stays in it, and `graphileSchemaDropped` of its report, which tells whether the call dropped it.

## 0.10.0

### Minor Changes

- 78838d0: Fix `transferGraphileWorkerJobs` overwriting a pending job of the same key, such as one enqueued after the switch, with the older job of Graphile Worker; the report counts such enqueues as `kept`.

## 0.9.0

### Minor Changes

- 978195f: Add `transferGraphileWorkerJobs` of `kern-jobs/transfer/graphile-worker`, which moves the pending jobs of Graphile Worker into kern-jobs.

## 0.8.1

### Patch Changes

- fdc77ba: Speed up queries that read jobs or their summary for one scope.

## 0.8.0

### Minor Changes

- e96defd: Tasks and enqueues take a `priority` option, and a worker starts due jobs of a higher priority first.
- 0e5a184: A view `job_priority_summary` gives the number of due and running jobs of each priority and the age of the oldest due job.

## 0.7.0

### Minor Changes

- b1c3304: Add `scopes` to `defineSchedule`, so that a schedule enqueues a scoped task in each of the given scopes, from an array or from a function called at each occurrence.

## 0.6.0

### Minor Changes

- 378b0b2: Add `BatchItemsError`, which a handler of a batch task throws with the indexes of its failed items, so that the job retries and fails for good with only those items.

### Patch Changes

- 60795a3: Depend on `kern-migrations` 0.10.

## 0.5.0

### Minor Changes

- 27dc763: Add batch tasks, defined by `defineTask(…).withBatchPayload<Item>({ maxItems })`, whose jobs run with up to `maxItems` items: `jobs.enqueueItems(task, items)` and the SQL function `enqueue_items` append items to the pending job of their key.
  Stop the producers and the workers of the previous version before `migrateJobs`: their enqueues fail on the updated schema.
- 27dc763: Compute the key of a task from its payload with `withKey(payload => key)`; the options that `withOptions` returns no longer take a key.

### Patch Changes

- 0400732: Fix enqueues, `defineTask`, and schedules ignoring options that are inherited or given by getters, such as an inherited `key`.
  Options that are `null`, an array, or another value that is not an object throw `TypeError` when passed to `defineTask`, given as the overrides of an enqueue or a schedule, or returned by the function of `withOptions`.

## 0.4.0

### Minor Changes

- dcdc055: Add `runFailure` and `testJobs.runFailure` to `kern-jobs/testing`, which run the `onFailure` of a task implementation with a `JobFailure` built from the payload of the failed job.
- 4e25ac9: Add the `runHandler` option of a worker to `runJob`, `runFailure`, `testJobs.runJob`, and `testJobs.runFailure`, and export the `RunHandler` and `RunHandlerContext` types from `kern-jobs/testing`.
- 96326a8: Add the SQL function `retry`, which retries a failed job by its id in any scope, such as in `psql`.
- 75d0b64: Add `testJobs.runJob`, which runs a handler as `runJob` does and gives the job of a scoped task the scope of `createTestJobs`.

### Patch Changes

- dcdc055: Fix `runJob` and `testJobs.runJob` accepting a `job.id` that is not the id of a job, such as `"job-1"`.

## 0.3.0

### Minor Changes

- 5641119: `retry`, `delete`, and `deletePending` without a filter, through `jobs` created without a scope, act only on unscoped jobs rather than on the jobs of every scope.
  Pass `scope: ALL_SCOPES` to `createJobs` to act on the jobs of every scope.
- 74401d7: Add `jobs.deleteFailed`, which deletes failed jobs in bulk, filtered by task, by age, or both, with the scope rules of `jobs.deletePending`, without looking up their ids, and resolves to their count.
- 7a1b27b: Add `jobs.deletePending`, which deletes the pending jobs of the scope of `jobs`, of a task, or of a key of a task without looking up their ids, and resolves to their count.
- cda9de7: Rename the driver entry points `kern-jobs/db/postgres-js` and `kern-jobs/db/node-postgres` to `kern-jobs/drivers/postgres-js` and `kern-jobs/drivers/node-postgres`.
- 632fd5e: Add `jobs.enqueueMany`, which enqueues many payloads of one task atomically.
- b125795: Add `decision` to the `handler` error reports of `onError`: the decision of the worker to retry the job or to fail it for good.
- eba7486: Add the `job_summary` view for queue metrics.
- 2aeb8e1: Use kern-orm instead of kern-db for database access.
- dc383f8: Accept `key: true` as the empty key in the options of an enqueue and the filter of `deletePending`, so that the enqueues of a task merge into one pending job per scope without a constant key.
- e233820: Add `mergeManifests` to run the tasks and schedules of several manifests in one worker.
- d1da46d: Name the table of the applied migrations of kern-jobs `migration`.
- 1a8d18d: Add `onFailure` to `task.implement`, which handles a job that fails for good in a retryable job of its own; task names ending in `:failure` are reserved for these jobs.
- a52428e: Add the `runHandler` option of `startWorker`, which wraps or skips the handler of every job, such as to run it in the context of the tenant of its scope.
- c27517e: Enqueue jobs from SQL, such as in migrations and backfills of the application, with the function `enqueue` in the schema of kern-jobs.
- 86c3e24: Start each SQL statement of kern-jobs with a comment that names it, such as `/* kern-jobs:claim:plain */`, to find it in PostgreSQL activity and logs.
- 2662d3c: Add `force: true` to `worker.stop`, which aborts the handlers and rejects at once, also when another call has begun the stop; every call of `stop` now checks its options.
- 2997511: Add `kern-jobs/testing` with `createTestJobs`, a jobs API for tests that records enqueues in memory, and `runJob`, which calls the handler of a task directly with its payload through JSON and the metadata of its job.
- e1f51f0: Add `waitForSignalAndStop`, which stops a worker at SIGTERM or SIGINT and returns control to the application instead of exiting the process.
- ed3b254: A worker that starts with the `id` of a worker that died returns its jobs at once, without waiting for their leases.

### Patch Changes

- 75e453a: Fix `createJobs` calling a callable executor as a client factory instead of running statements through its `query` method.

## 0.2.0

### Minor Changes

- dc58686: Add `defineSchedule` to enqueue a task on a UTC cron calendar from a worker manifest, with optional catch-up after downtime.

### Patch Changes

- f1d6d29: Validate task names, scopes, keys, queues, worker IDs, and schema names for characters that PostgreSQL cannot store as given.

## 0.1.0

### Minor Changes

- d129a69: Initial release.
