# Architecture

kern-jobs is a PostgreSQL job queue for TypeScript.
Jobs live in one table, and producers enqueue them with the connection of the application, so a job enqueued in a transaction becomes visible to workers when that transaction commits.

Its core promises:

- A key keeps at most one pending job that takes its events per scope and task, and no event of the key is lost unless the application deletes the pending job that carries it: an event either merges into the pending job by the mode of the key, and that job runs after the event commits, or becomes the next pending job, also while a job of the key runs; the items of a batch append to the open batch of the key, and those that do not fit go to new jobs of at most its capacity.
- A queue runs at most one job at a time per scope and starts the earliest of its ready jobs of the tasks of the claiming worker in the snapshot of each claim.
- A worker owns a job through a claim, which every heartbeat and settlement proves; a job whose lease expires, or whose worker has ended when a worker of its id starts, returns to pending, or fails on its last attempt, and a stale claim can neither extend nor settle it.
- A terminal failure of a claim whose implementation has `onFailure` inserts exactly one job that runs it, of the failure task of its task, in the statement that records the failure, also when the reaper records it.
- Deadlines are computed in SQL from the committed row, so concurrent producers and workers never move a lease or the debounce deadline of a window backwards, other than a batch that fills, which is due at once, and no enqueue moves a retry before the end of its backoff.

What a version may change follows [Compatibility](architecture/compatibility.md).
This document and its topics specify the SQL core, the producer API, and the worker runtime: the data model, operations, invariants, and accepted limitations.

[Decisions](decisions.md) record the trade-offs between designs, with their alternatives and costs, and the contracts here link them.

## Terms

- An installation is one job table, which `migrateJobs` creates in a PostgreSQL schema of its own, with the producers and workers that use it; its schema tells it apart from another installation in the same database.
- A task is a kind of work defined in code, such as sending an email; a job is one row of the table that a worker executes as a task.
- A scope is a namespace of keys and queues, such as of a tenant: a key merges and a queue serializes only the jobs of its scope.
  It separates jobs logically within one table and one set of workers; it is neither a partition of the table, nor a quota, nor access control.
  An enqueue of the jobs API of a task defined with `scoped: true` takes the scope from the producer, and of another task gives its job the empty scope; a [schedule](architecture/schedules.md#scopes) of a scoped task enqueues it in each of the scopes of the schedule; the [SQL function](architecture/enqueue.md#sql-function) takes the scope of its arguments.
  An unscoped job is a job whose scope is empty.
- A key identifies the pending job of a task within a scope, such as `product:42`.
- A queue serializes the jobs of a scope that name it.
- A claim is the ownership of an active job by a worker, identified by a claim id.
- A lease is the time until which the reaper leaves a claimed job to its worker.
- Settlement ends a claim: complete deletes the job, and fail retries it, merges it with the pending job of its key, or records it as failed.
- The failure task of a task runs the `onFailure` of its implementation and has the name of the task with `:failure` after it; a failure job is the job of that task that a terminal failure of a claim of the implementation inserts.
- Administration is what the application does with existing jobs: it retries a failed job, and deletes pending or failed jobs by id or by a filter.
- Storable text is a string that has neither U+0000 nor a lone surrogate.
  PostgreSQL rejects U+0000 in text, and encoding as UTF-8 replaces a lone surrogate with U+FFFD, so two different strings would become one value, such as two keys that share a pending job.
  The API rejects a name, scope, key other than `true`, queue, or ID of the application that is not storable text before a statement uses it.

## Entry points

- `kern-jobs`, `index.ts`, gives what producers and workers share: the definitions of tasks and the enqueue.
- `kern-jobs/testing`, `testing.ts`, gives what tests of an application run without a database or a worker: `createTestJobs`, `runJob`, and `runFailure`.
- `kern-jobs/migrations`, `migrations.ts`, gives what creates and updates the schema before producers and workers start: `migrateJobs`.
- `kern-jobs/worker`, `worker.ts`, gives what only a worker process runs: `startWorker`, `waitForSignalAndStop` and `stopOnSignals`, the manifest and its check, the errors of handlers, the reason of an abort, and the type of a driver.
- `kern-jobs/drivers/postgres-js` and `kern-jobs/drivers/node-postgres`, `drivers/postgres-js.ts` and `drivers/node-postgres.ts`, give the driver of kern-db over each client, which the worker and `migrateJobs` take.
- `kern-jobs/transfer/graphile-worker`, `transfer/graphile-worker.ts`, gives what moves the pending jobs of Graphile Worker into kern-jobs when an application switches to it: `transferGraphileWorkerJobs`.

Importing `kern-jobs` or `kern-jobs/testing` loads no database package (kern-db, kern-orm, or kern-migrations) or client library: these entries do not import them at runtime, and `sql/statement.ts` builds the statements of the main entry without kern-db.
The package test enqueues through the main entry, and records an enqueue and runs a handler through `kern-jobs/testing`, in a project that has none of them, since the build may move their code into a chunk that imports one.

An error class that an entry point exports must extend `/* @__PURE__ */ brandErrorClass(Error, "kern-jobs.<class>")` of [fehler](https://github.com/IlyaSemenov/fehler#readme), or another base class in place of `Error`, so that `instanceof` [recognizes the errors of another copy](architecture/worker.md) of kern-jobs.
Without the mark `@__PURE__`, bundlers such as esbuild keep the class in an application that does not use it.

## Database access

The SQL core spans three directories under `src/`.

- `producer/` implements the jobs API and runs retry and deletion through the application's database client.
- `worker/db/` implements claims, leases, settlement, failure-job insertion, and schedule evaluation on the worker's database.
- `sql/` contains the shared job model, PostgreSQL helpers for building and executing statements, and the enqueue implementation used by both the jobs API and worker schedules.

Modules of `sql/` other than tests must not import kern-db or kern-orm, not even their types, since the main entry imports them.

## Map

Module paths are relative to `src/`.

- [Compatibility](architecture/compatibility.md): what a patch, a minor, and a major version may change in the API, the types, and the schema; it applies to every module.
- [Data model](architecture/data-model.md): the table `job`, its states, indexes (including `job_scope_idx` for reads of one scope and `job_pending_task_idx` for the next run time of the tasks of a worker), and invariants, and the summary views `job_summary` and `job_priority_summary`; `sql/job-table.ts` and `sql/job.ts`.
- [Migrations](architecture/migrations.md): the history of the migrations, which defines every object of the schema, `migrateJobs`, and the check of a schema by a worker; `migration/`.
- [Notifications](architecture/notifications.md): the trigger function `notify_job` and the triggers `job_notify_insert` and `job_notify_update` of the job table, their channel, the setting of an installation by `migrateJobs`, the subscription of a worker, and the spacing of the claim cycles that notifications start; `migration/migrations/0011_job_notifications.ts`, `migration/migrate.ts`, and `worker/notifications.ts`.
- [Enqueue](architecture/enqueue.md): key modes, debounce, many jobs, a job in each of many scopes, a job unless its key is pending, batches, and the SQL functions `enqueue` and `enqueue_items` with their checks `check_enqueue`, `check_items`, and `check_merge`; `sql/enqueue.ts`.
- [Producer](architecture/producer.md): task definitions, enqueue options, and the database client of the application; `task/task.ts`, `task/options.ts`, `task/delay.ts`, `limits.ts`, and `producer/`.
- [Schedules](architecture/schedules.md): UTC calendars, the scopes of a scoped task, persistent cursors in the table `schedule`, and atomic enqueue; `schedule/` and `worker/db/schedule.ts`.
- [Administration](architecture/administration.md): retry of failed jobs, also by the SQL function `retry`, and delete of pending or failed jobs by id or by a filter, by the application; `producer/administration.ts`.
- [Claiming](architecture/claiming.md): claiming jobs with and without queues, priorities, the claim cycle, and the read of the next run time; `worker/db/claim.ts`.
- [Settlement](architecture/settlement.md): complete, fail, and connection loss in a transaction; `worker/db/settlement.ts`.
- [Failure jobs](architecture/failure-jobs.md): the failure task that `implement` makes of `onFailure`, the stamp of each claim, and the failure job that a terminal failure inserts with its `JobFailure`; `worker/db/failure.ts`, `task/failure.ts`, `createFailureImplementation` and `resolveFailure` of `task/task.ts`, and `toManifestTasks` of `task/manifest.ts`.
- [Leases](architecture/leases.md): heartbeat, the reaper, and fencing; `worker/db/lease.ts`.
- [PostgreSQL](architecture/postgresql.md): supported versions, isolation, transactions, and time; `sql/postgres.ts`.
- [Drivers](architecture/drivers.md): the drivers of kern-db that the worker relies on, the statements of the core, the connections of the worker, and transactions; `drivers/`, `worker/driver.ts`, `worker/db/db.ts`, `worker/db/base.ts`, `worker/db/types.ts`, `worker/db/tables/`, `sql/statement.ts`, and `worker/db/sql.ts`.
- [Testing](architecture/testing.md): the test double of the jobs API and the runs of a handler and of `onFailure` in a test; `testing/`.
- [Transfer](architecture/transfer.md): moving the pending jobs of Graphile Worker into kern-jobs; `transfer/`.
- [Worker](architecture/worker.md): the worker of an application and its runtime: options, implementations of tasks and the manifest, handler errors and backoff, the check of the schema, slots, the sources that start a claim cycle, claiming, leases, settlement, the reaper, stopping, and errors; `worker/`, `task/manifest.ts`, `task/run-handler.ts`, `task/errors.ts`, and `task/backoff.ts`.
