# Transfer

`transferGraphileWorkerJobs` of `kern-jobs/transfer/graphile-worker` moves the pending jobs of Graphile Worker into kern-jobs: it enqueues each of them through the jobs API and deletes it from Graphile Worker, in one transaction; `transfer/graphile-worker.ts`.

## Transaction

- Its target is a target of `migrateJobs`: a driver of kern-db, a `Database` of kern-db, or a `Db` of kern-orm, whose own schema it ignores for `schemaName`; it runs in a transaction of the database, a nested one inside a transaction of the database, so it commits or rolls back with the transaction of the application.
- It checks first, before its own transaction, that the schema of Graphile Worker exists, so that a call long after the transfer, such as at each start of the application, runs one statement, without a transaction, a savepoint, or the lock; inside a transaction of the application, the statement runs in it.
- It then takes the advisory lock of the schema of Graphile Worker, so that transfers of one schema run one after another, and the second finds the jobs that the first moved deleted rather than locked, which it would report as unavailable.
- It sets no isolation level: at READ COMMITTED, a row that changed after the snapshot of the statement that locks it is checked again in its latest version; at a stricter level, PostgreSQL aborts the transfer instead.
- Any error, of a statement, of `map`, or of an enqueue, rolls the whole transfer back, other than `lock_not_available` of [the drop of the schema](#dropping-the-schema-of-graphile-worker), which rolls back only the drop.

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
- The enqueues run through the jobs API over the database of the target, one for each scope, one statement for each enqueue: `createJobsApi` over the store of `createJobs`, whose enqueue of a job is that of [Pending jobs of kern-jobs](#pending-jobs-of-kern-jobs).
- The payload is read as text and parsed by `JSON.parse`, so that it does not depend on how the client parses JSON.

## Pending jobs of kern-jobs

An enqueue of a job merges into the pending job of its key only when an earlier enqueue of the same call inserted that job, and otherwise leaves that job unchanged, so that a job of Graphile Worker overwrites no pending job that was in kern-jobs before the call, such as one that the application enqueued after it switched to kern-jobs ([decision](../decisions/transfer/keep-pending-jobs.md)):

- The transfer keeps the payload, run time, queue, attempts, priority, and key mode of a pending job of the key that the call did not insert, from the application or from an earlier call, and the enqueue adds no job; a merge on failure of a running job of the key reads that key mode ([Settlement](settlement.md#fail)).
- The transfer inserts the job by `enqueueUnlessPending` of the core, which locks a pending job of the key until the transfer commits, and rejects an open batch of the key as an enqueue does ([Enqueue](enqueue.md#a-job-unless-its-key-is-pending)).
- It remembers the scope, task, and key of each job that it inserted, and merges a later enqueue of that key into it by the mode of the enqueue, so the merges of a key follow the order of the jobs of Graphile Worker within one call; that job is uncommitted, so no one else changes it.
- The items of a batch task append to the open batch of their key, also one that the transfer did not insert, since an append drops no event.

## Report

- `created`, `merged`, and `kept` count the results of the enqueues: a job that an enqueue inserted; a pending job that the transfer inserted and an enqueue merged into, or an open batch that took items of an enqueue; and a pending job that an enqueue left unchanged.
- `transferred` counts the jobs that the transfer deleted from Graphile Worker, including those for which `map` returned an empty array, and `byIdentifier` divides them by identifier.
- `remaining` counts the jobs of Graphile Worker after the deletes, and `byIdentifier` divides them by identifier into those that `map` skipped, those without attempts and without a lock that is not stale, and the others, unavailable, which Graphile Worker runs, whose queue it runs, or that became visible after the transfer read the jobs.
- `graphileSchemaDropped` tells whether the transfer dropped the schema of Graphile Worker.

## Dropping the schema of Graphile Worker

The transfer leaves the schema of Graphile Worker unless `dropGraphileSchemaIfEmpty` is `true`, strictly, since the drop destroys data ([decision](../decisions/transfer/leave-unavailable-jobs.md#dropping-the-schema-of-graphile-worker)).
With the option, it checks before it reads the jobs:

- It rejects with `TypeError`, before any statement, a schema of kern-jobs that is that of Graphile Worker, which the drop would destroy.
- It rejects with an `Error`, at the start of its transaction once it finds the schema, a transaction at a level other than READ COMMITTED or READ UNCOMMITTED, which PostgreSQL runs as READ COMMITTED, since the snapshot of a stricter level hides from the check of the drop a job that committed after the snapshot.

Then, when `remaining` is 0, it tries to drop the schema in its transaction:

- The drop runs in a savepoint, which it rolls back when it keeps the schema, so that the transaction of the transfer holds none of the ACCESS EXCLUSIVE locks of the drop after it.
- It keeps the schema on `lock_not_available`: of the lock below, or of the `lock_timeout` of the application on another object of the schema that `DROP SCHEMA` locks.
- It locks `_private_tasks`, `_private_job_queues`, and `_private_jobs`, which `add_job` writes, in `ACCESS EXCLUSIVE` mode with `NOWAIT`, and keeps the schema when another transaction holds a lock of one of them, so that an `add_job` that waits for a job that the transfer locked cannot deadlock with the drop.
- It then checks again that `_private_jobs` has no row, since a job may have committed after the count of the report, and drops the schema by `DROP SCHEMA ... CASCADE` only then; the pause point `transfer_left` lets a test add a job after the snapshot of the count.
- The drop takes the objects of other schemas that depend on the schema of Graphile Worker with it.

## Accepted limitations

- One statement for each enqueue: a transfer of many jobs takes a round trip for each of them.
- The default enqueue calls `withKey` and `withOptions` of the task twice, to tell a debounced enqueue and to enqueue, so they must return the same for one payload.
- A job that a later call moves leaves the pending job of its key unchanged, also one that an earlier call moved from a job that Graphile Worker got before it; the order of the jobs of Graphile Worker holds only within one call.
- A pending job that the transfer keeps stays locked until the transfer commits, so no worker claims it meanwhile.
- The transfer guarantees nothing between Graphile Worker and kern-jobs after it commits: while Graphile Worker still runs jobs or gets new ones, a queue or a key of one does not serialize or merge the jobs of the other.
