# Transfer

`transferGraphileWorkerJobs` of `kern-jobs/transfer/graphile-worker` moves the pending jobs of Graphile Worker into kern-jobs: it enqueues each of them through the jobs API and deletes it from Graphile Worker, in one transaction; `transfer/graphile-worker.ts`.

## Transaction

- Its target is a target of `migrateJobs`: a driver of kern-db, a `Database` of kern-db, or a `Db` of kern-orm, whose own schema it ignores for `schemaName`; it runs in a transaction of the database, a nested one inside a transaction of the database, so it commits or rolls back with the transaction of the application.
- It checks first, before its own transaction, that the schema of Graphile Worker exists, so that a call long after the transfer, such as at each start of the application, runs one statement, without a transaction, a savepoint, or the lock; inside a transaction of the application, the statement runs in it.
- It then takes the advisory lock of the schema of Graphile Worker, so that transfers of one schema run one after another, and the second finds the jobs that the first moved deleted rather than locked, which it would report as unavailable.
- It sets no isolation level: at READ COMMITTED, a row that changed after the snapshot of the statement that locks it is checked again in its latest version; at a stricter level, PostgreSQL aborts the transfer instead.
- Any error, of a statement, of `map`, or of an enqueue, rolls the whole transfer back.

## Schema of Graphile Worker

- The transfer finds the schema by its table `migrations`, before and again after the lock, and returns an empty report without it.
- It reads the jobs of revisions 16 to 20 of the schema, the largest id of `migrations`, of Graphile Worker 0.16 to 0.18, whose tables `_private_jobs`, `_private_tasks`, and `_private_job_queues` have one layout, and rejects another revision with an `Error`.
  The tests migrate a schema of 0.16 and of 0.18 by Graphile Worker itself, which have revisions 18 and 20, since revisions 17 to 20 change neither the columns of the tables that the transfer reads nor `complete_jobs`.
- It reads the private tables, since the public view `jobs` of Graphile Worker has no payload, and deletes by its function `complete_jobs`.

## Jobs that it moves

The transfer moves a job that Graphile Worker could run but does not: one with attempts left, whose lock and the lock of whose queue are absent or older than 4 hours, the age after which Graphile Worker treats a lock as that of a worker that died ([decision](../decisions/transfer/leave-unavailable-jobs.md)).

- It locks the queues of those jobs that pass first, by `FOR UPDATE SKIP LOCKED`, rather than every queue, since a row lock writes the row, as a worker of Graphile Worker does when it takes a job, and then the jobs, by `FOR UPDATE OF j SKIP LOCKED`, so that a worker that locks a queue after the snapshot of the statement makes the transfer skip its jobs, and a worker that is taking a job or a queue makes the transfer skip them; the pause point `transfer_queues` lets a test lock a queue between the snapshot and the lock.
- It holds those locks until its transaction ends, so Graphile Worker takes none of those jobs and queues meanwhile.
- It reads the jobs in the order of their ids, the order in which Graphile Worker first added them, which a replacement by job key keeps, so the merges of a key and the items of a batch follow that order rather than that of the events.
- It deletes the jobs that it enqueued by `complete_jobs` and rolls back unless that deletes each of them.
- A job that it leaves stays in Graphile Worker for a later call.

## Enqueues

Each job becomes the enqueues that `map` returns for it, or, when `map` returns `undefined` or is absent, the default one; `null` leaves the job in Graphile Worker ([decision](../decisions/transfer/re-enqueue.md)).

- The default enqueue gives the payload of the job to the task of `tasks` whose name is the identifier of the job, with the run time of the job as `runAt`, unless the merged options of the payload, by `getTaskEnqueueParams`, debounce it, since a debounced enqueue rejects `runAt`.
- The default enqueue rejects with an `Error` a job of an identifier without a task, a job of a batch task, which needs items, and a job of a scoped task, which needs a scope.
- An empty array of `map` deletes the job without an enqueue.
- An enqueue of `map` runs as `map` gives it: `jobs.enqueue` of its payload or `jobs.enqueueItems` of its items, with its overrides, in its scope.
- An enqueue that gives a scope to a task that is not scoped rejects with `TypeError`, since the jobs API would give its job the empty scope.
- The enqueues run through `createJobs` over the database of the target, one jobs API for each scope, one statement for each enqueue.
- The payload is read as text and parsed by `JSON.parse`, so that it does not depend on how the client parses JSON.

## Report

- `created` and `merged` count the results of the enqueues: a job that an enqueue inserted, and a pending job that it merged into, the first job of a batch that took items included.
- `remaining` counts the jobs of Graphile Worker after the deletes, and `byIdentifier` divides them by identifier into those that `map` skipped, those without attempts and without a lock that is not stale, and the others, unavailable, which Graphile Worker runs, whose queue it runs, or that became visible after the transfer read the jobs.

## Accepted limitations

- One statement for each enqueue: a transfer of many jobs takes a round trip for each of them.
- The default enqueue calls `withKey` and `withOptions` of the task twice, to tell a debounced enqueue and to enqueue, so they must return the same for one payload.
- A job that a later call moves merges into the pending job of its key as any enqueue does, so a `replace` task takes the older payload over one that the application enqueued in kern-jobs, or that an earlier call moved from a newer job of Graphile Worker; the order of the jobs of Graphile Worker holds only within one call.
- The transfer guarantees nothing between Graphile Worker and kern-jobs after it commits: while Graphile Worker still runs jobs or gets new ones, a queue or a key of one does not serialize or merge the jobs of the other.
