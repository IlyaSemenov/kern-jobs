# Keys

## An event while a job of the same key runs or waits for a retry

A key of a task that is not a batch task keeps at most one pending job, also one that waits for a retry, and an event while the job of the key runs becomes the next pending job.

- Graphile Worker, same: an event while the job of its key runs adds a new job, and an event while it waits for a retry updates it ([docs](https://github.com/graphile/worker/blob/v0.18.0/website/docs/job-key.md#job_key_mode)).
- pg-boss, differs: `upsert` with a `singletonKey` updates the pending job of the key, also one that waits for a retry, and adds a new job while the job of the key runs ([docs](https://github.com/timgit/pg-boss/blob/12.38.1/docs/api/jobs.md?plain=1#L310-L323), [test](https://github.com/timgit/pg-boss/blob/12.38.1/test/upsertTest.ts#L96-L139)), but a `send` with the key still adds a job beside it under the policies `standard`, `singleton`, and `key_strict_fifo` ([test](https://github.com/timgit/pg-boss/blob/12.38.1/test/upsertTest.ts#L188-L197)).
  No queue policy of `send` does the same: `short` and `stately` add a second job beside the one that waits for a retry, so both run; `exclusive` resolves `send` with `null` while the job of the key runs or waits for a retry, so no job starts after an event during a run ([docs](https://github.com/timgit/pg-boss/blob/12.38.1/docs/api/queues.md?plain=1#L36-L43), [source](https://github.com/timgit/pg-boss/blob/12.38.1/src/plans.ts#L1363-L1371), [source](https://github.com/timgit/pg-boss/blob/12.38.1/src/plans.ts#L1407)).
- BullMQ, differs: on PostgreSQL, an add with the `deduplication` id of a job that waits or runs is dropped, and with `keepLastIfActive`, an add while the job runs is kept, the latest one alone, and becomes a new job when the running job ends ([docs](https://github.com/taskforcesh/bullmq/blob/v6.7.5/docs/gitbook/guide/jobs/deduplication.md?plain=1#L661-L672), [source](https://github.com/taskforcesh/bullmq/blob/v6.7.5/src/postgres/migrations/0002_functions.sql#L2627-L2652)).
  A job that waits for a retry is delayed, so an add of its id is dropped, or with `replace`, replaces it by a new job ([source](https://github.com/taskforcesh/bullmq/blob/v6.7.5/src/postgres/migrations/0006_dedup_reschedule.sql#L39-L69)).

## A failure of the running job after an event of its key

If the running job fails with a retryable error and has attempts left while an event of its key has added a pending job, the two jobs merge by the key mode of the pending job, unless one of them is a batch job.
`replace` and `debounce` delete the failed job, and `keep` deletes the pending one.
A job that fails for good, such as by `TerminalError`, is recorded as failed without a merge.

- Graphile Worker, differs: the event sets the attempts of the running job to its maximum, so the job does not run again after a failure or after its worker dies, and the new job runs ([docs](https://github.com/graphile/worker/blob/v0.18.0/website/docs/job-key.md#job_key_mode)).

## Attempts of a replaced job

`replace` keeps the attempts of the pending job, also of one that waits for a retry.

- Graphile Worker, differs: `replace` resets the attempts to 0 ([docs](https://github.com/graphile/worker/blob/v0.18.0/website/docs/job-key.md#job_key_mode)).
- pg-boss, same: `upsert` updates the pending job of the key without changing its count of retries ([source](https://github.com/timgit/pg-boss/blob/12.38.1/src/plans.ts#L4187-L4250)).
- BullMQ, differs: on PostgreSQL, `replace` deletes the delayed job of the id and adds a new job, which starts its attempts again ([source](https://github.com/taskforcesh/bullmq/blob/v6.7.5/src/postgres/migrations/0006_dedup_reschedule.sql#L43-L56)).

## Keys and queues of tenants

A task defined with `scoped: true` takes the scope of each job from `createJobs`, such as the tenant of the current request, and its keys merge and its queues serialize only the jobs of their scope.

- graphile-worker-tasks, differs: a definition of a tenant task, which the application wraps, stores the tenant of the context in the payload and prefixes the key and the queue with it, and its handler runs in the context of the tenant ([docs](https://github.com/IlyaSemenov/graphile-worker-tasks/blob/v2.6.1/README.md?plain=1#L160-L235)).
- Graphile Worker, lacks: a job has no tenant, so the application prefixes its keys and queue names.
- pg-boss, lacks: the `group` of a job limits concurrency, and its keys and queue names do not take it into account ([docs](https://github.com/timgit/pg-boss/blob/12.38.1/docs/api/jobs.md?plain=1#L138-L157), [source](https://github.com/timgit/pg-boss/blob/12.38.1/src/plans.ts#L1362-L1375)).
- BullMQ, lacks: a job has no tenant; on PostgreSQL, the schema of a connection separates installations ([docs](https://github.com/taskforcesh/bullmq/blob/v6.7.5/docs/gitbook/guide/postgresql.md?plain=1#L199-L225)).

## The same key in several tasks

Keys of different tasks are independent, and `replace` never changes the task of a job.

- Graphile Worker, differs: a key is unique across tasks, and an enqueue of another task with the same key replaces the task of the pending job ([docs](https://github.com/graphile/worker/blob/v0.18.0/website/docs/job-key.md?plain=1#L142-L147)).
- pg-boss, same: a key belongs to its queue, which is the task of a job ([source](https://github.com/timgit/pg-boss/blob/12.38.1/src/plans.ts#L1362-L1375)).
- BullMQ, differs: `deduplication` ids are unique within a queue, across its job names ([source](https://github.com/taskforcesh/bullmq/blob/v6.7.5/src/postgres/migrations/0001_schema.sql#L290-L296)).

## Debounce with a bound on the wait

For events with the same `delay` and `maxWait`, `debounce` makes the pending job due `delay` seconds after the latest event, but no later than `maxWait` seconds after the first one.
The bound limits only how far the events postpone the job: a backoff after a failure can still make it due later.

- Graphile Worker, lacks: `replace` postpones the job by each event without a bound, and `preserve_run_at` keeps the run time of the first event ([docs](https://github.com/graphile/worker/blob/v0.18.0/website/docs/job-key.md#job_key_mode)); debounce with a maximum delay was proposed in [graphile/worker#583](https://github.com/graphile/worker/issues/583).
- pg-boss, differs: `sendDebounced` accepts at most one job of a key in each time slot of a fixed length.
  When the current slot has a job, it schedules the event in the next slot, and drops it when that slot has a job too ([docs](https://github.com/timgit/pg-boss/blob/12.38.1/docs/api/jobs.md#senddebouncedname-data-options-seconds-key)).
  `upsert` with `startAfter` moves the pending job of the key to a delay after each event, without a bound ([docs](https://github.com/timgit/pg-boss/blob/12.38.1/docs/api/jobs.md?plain=1#L310-L323), [source](https://github.com/timgit/pg-boss/blob/12.38.1/src/plans.ts#L4187-L4250)).
- BullMQ, lacks: on PostgreSQL, a `deduplication` id with `ttl`, `extend`, and `replace` and a `delay` replaces the delayed job by a new one at each event, without a bound ([docs](https://github.com/taskforcesh/bullmq/blob/v6.7.5/docs/gitbook/guide/jobs/deduplication.md?plain=1#L336-L352), [source](https://github.com/taskforcesh/bullmq/blob/v6.7.5/src/postgres/migrations/0006_dedup_reschedule.sql#L39-L64)).

## Throttling the jobs of a key

`keep` with a `delay` merges the events of a key into the pending job due `delay` seconds after the first one, with the payload of the first event.
`debounce` with `maxWait` equal to `delay` makes the job due at the same time, with the payload of the latest event.
An event after the job starts adds the next pending job, due `delay` seconds after that event.

- Graphile Worker, same: `preserve_run_at` keeps the run time of the pending job and takes the payload of the event, while the job has spent no attempt ([docs](https://github.com/graphile/worker/blob/v0.18.0/website/docs/job-key.md?plain=1#L55-L58), [docs](https://github.com/graphile/worker/blob/v0.18.0/website/docs/job-key.md?plain=1#L75-L79)).
- pg-boss, differs: `sendThrottled` accepts the first job of a key in each time slot of a fixed length, aligned to the epoch, and drops the later ones of the slot, so two jobs of a key can run seconds apart across the border of two slots ([docs](https://github.com/timgit/pg-boss/blob/12.38.1/docs/api/jobs.md?plain=1#L222-L235), [source](https://github.com/timgit/pg-boss/blob/12.38.1/src/plans.ts#L3148-L3152)).
- BullMQ, differs: a `deduplication` id with `ttl` drops the adds of the id for `ttl` milliseconds from the first one, also after its job has run ([docs](https://github.com/taskforcesh/bullmq/blob/v6.7.5/docs/gitbook/guide/jobs/deduplication.md?plain=1#L227-L232), [source](https://github.com/taskforcesh/bullmq/blob/v6.7.5/src/postgres/migrations/0006_dedup_reschedule.sql#L122-L127)).

## Items of many events in one job

`enqueueItems` appends the items of a batch task to the pending job of their key until it has `maxItems`, and the items that do not fit go to new jobs, full ones due at once.

- Graphile Worker, differs: an enqueue that updates the pending job of its key concatenates the arrays of the two payloads, without a capacity that splits them into jobs ([docs](https://github.com/graphile/worker/blob/v0.18.0/website/docs/job-key.md#job_key_mode)).
- pg-boss, lacks: `upsert` replaces the payload of the pending job ([docs](https://github.com/timgit/pg-boss/blob/12.38.1/docs/api/jobs.md?plain=1#L249-L296)).
- BullMQ, lacks: its batches are bulk adds and the batches of BullMQ Pro, which hand several jobs to one processor ([docs](https://github.com/taskforcesh/bullmq/blob/v6.7.5/docs/gitbook/guide/queues/batches.md?plain=1#L1-L16)).

## Retry of the failed items of a batch

A handler of a batch task throws a `BatchItemsError` of the indexes of its failed items and their errors, and the job keeps only those items, with its attempts and the backoff of its task, and fails for good with them on its last attempt.

- Graphile Worker, differs: a task whose payload is an array returns an array of promises of the same length, and the job fails with a payload of the entries whose promises rejected and an error of their messages, while a thrown error keeps every entry ([docs](https://github.com/graphile/worker/blob/v0.18.0/website/docs/tasks.md#handling-batch-jobs), [source](https://github.com/graphile/worker/blob/v0.18.0/src/worker.ts#L262-L357)).
  A returned array of another length counts as a full success.
- pg-boss, differs: a handler of several jobs, with `batchSize` and `perJobResults`, returns the status of each job, so only the failed jobs retry, by the retries of their queue ([docs](https://github.com/timgit/pg-boss/blob/12.38.1/docs/api/workers.md?plain=1#L28-L52)).
- BullMQ, differs: a worker of BullMQ Pro, a commercial package, with the `batch` option fails the chosen jobs of a batch by `job.setAsFailed` ([docs](https://github.com/taskforcesh/bullmq/blob/v6.7.5/docs/gitbook/bullmq-pro/batches.md?plain=1#L124-L149)).

## The same key twice in one call

`enqueueMany` rejects two payloads whose options give the same key before it runs its statement, since the enqueues of the payloads one after another would merge them by their modes, which one statement cannot.

- Graphile Worker, differs: `add_jobs` does not check the keys of its jobs, and its `INSERT … ON CONFLICT DO UPDATE` would update the row of a key twice, which PostgreSQL rejects, so the call fails ([source](https://github.com/graphile/worker/blob/v0.18.0/sql/000020.sql#L140-L190)).
- pg-boss, differs: `insert` skips a job whose `singletonKey` an earlier job of the call took, under the policies that keep one job of a key, so the first job wins, and rejects two jobs of the same explicit `id` before its statement ([source](https://github.com/timgit/pg-boss/blob/12.38.1/test/insertTest.ts#L238-L298), [source](https://github.com/timgit/pg-boss/blob/12.38.1/src/manager.ts#L2016-L2023)).
- BullMQ, differs: of jobs of one `jobId` without a deduplication id, the first wins and the later one resolves to its id: on Redis, the script of each job in turn finds the job of the id, and on PostgreSQL, the statement of `add_jobs_bulk`, which takes a call whose jobs have neither a parent nor a deduplication id, skips it by `ON CONFLICT DO NOTHING` ([source](https://github.com/taskforcesh/bullmq/blob/v6.7.5/src/commands/includes/handleDuplicatedJob.lua#L27-L30), [source](https://github.com/taskforcesh/bullmq/blob/v6.7.5/src/postgres/migrations/0002_functions.sql#L3428-L3471)).
  Jobs with a deduplication id take another path on PostgreSQL, `add_flow`, which deduplicates each job before its insert, and in `replace` mode a later job replaces an earlier one that still waits for its delay ([source](https://github.com/taskforcesh/bullmq/blob/v6.7.5/src/postgres/postgres-queue-backend.ts#L625-L643), [source](https://github.com/taskforcesh/bullmq/blob/v6.7.5/src/postgres/migrations/0008_bulk_dedup_lock_order.sql#L64-L78), [source](https://github.com/taskforcesh/bullmq/blob/v6.7.5/src/postgres/migrations/0006_dedup_reschedule.sql#L39-L65)).
- Oban, lacks: `insert_all` of the Basic engine ignores unique options, so two jobs with the same unique options are both inserted ([docs](https://github.com/oban-bg/oban/blob/v2.24.2/lib/oban.ex#L816-L821)).
