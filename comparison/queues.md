# Queues

## One running job per queue

A queue runs at most one job at a time per scope, also when a worker claims several jobs at once, since a unique index of active jobs rejects a second one.

- Graphile Worker, same: it runs jobs of one named queue serially ([docs](https://github.com/graphile/worker/blob/v0.18.0/website/docs/sql-add-job.md?plain=1#L24-L27), [test](https://github.com/graphile/worker/blob/v0.18.0/__tests__/main.runTaskList.test.ts#L144-L190)).

## One running job per entity

A queue of any name, such as `account:42`, runs the jobs of an entity one at a time on the workers of their tasks, which take the jobs of every queue, so an application needs no worker or registration of each queue.

- Graphile Worker, same: a job of any `queueName` creates its queue, and its documentation advises against many queue names, which need the cleanup `GC_JOB_QUEUES` ([docs](https://github.com/graphile/worker/blob/v0.18.0/website/docs/library/add-job.md?plain=1#L45-L53)).
- pg-boss, same: the jobs of a `group` of any id run one at a time under `groupConcurrency: 1` of `work`, and the policies `singleton` and `key_strict_fifo` run the jobs of a `singletonKey` one at a time ([docs](https://github.com/timgit/pg-boss/blob/12.38.1/docs/api/workers.md?plain=1#L185-L214), [docs](https://github.com/timgit/pg-boss/blob/12.38.1/docs/api/queues.md?plain=1#L40-L43)).
  Concurrent fetches can claim jobs of a group beyond its limit and give them back before their handlers run, except a `fetch` in a transaction of the application ([release notes](https://github.com/timgit/pg-boss/releases/tag/12.38.1)).
- BullMQ, differs: a worker serves one queue, and a queue with a global concurrency of 1 runs one job at a time, so an entity needs a queue and a worker of its own ([docs](https://github.com/taskforcesh/bullmq/blob/v6.7.5/docs/gitbook/guide/queues/global-concurrency.md?plain=1#L1-L12), [source](https://github.com/taskforcesh/bullmq/blob/v6.7.5/src/classes/worker.ts#L286-L296)); the groups of BullMQ Pro, a commercial package whose documentation does not state support of PostgreSQL, run the jobs of each group one at a time ([docs](https://github.com/taskforcesh/bullmq/blob/v6.7.5/docs/gitbook/bullmq-pro/groups/README.md?plain=1#L1-L12)).

## The order of the new jobs of one call

`enqueueMany` inserts its new jobs in the order of the payloads, so their ids follow it, and a queue starts those of equal run time in that order.

- Graphile Worker, differs: a worker takes jobs by `priority` and `run_at` without the id, so the jobs of one `addJobs` of equal priority and run time start in no defined order ([source](https://github.com/graphile/worker/blob/v0.18.0/src/sql/getJobs.ts#L231-L241)).
- pg-boss, differs: the jobs of one `insert` without an explicit `id` get random ids and the same `created_on`, by which a worker takes them after `priority`, so those of equal priority start in no defined order ([source](https://github.com/timgit/pg-boss/blob/12.38.1/src/plans.ts#L3140-L3146), [source](https://github.com/timgit/pg-boss/blob/12.38.1/src/plans.ts#L2735-L2756)).
- BullMQ, same: on PostgreSQL, the jobs of one `addBulk` of equal priority get a sequence in the order of the input, by which a worker takes them first in, first out, unless they ask for `lifo` ([source](https://github.com/taskforcesh/bullmq/blob/v6.7.5/src/postgres/migrations/0002_functions.sql#L3404-L3421)).
- Sidekiq, differs: `push_bulk` pushes the jobs to run now in the order of the input, and a worker takes the first one first, but it adds the jobs to run at a time to a sorted set, which orders the jobs of equal time by their serialized form rather than by the input ([source](https://github.com/sidekiq/sidekiq/blob/v8.1.7/lib/sidekiq/client.rb#L284-L302), [source](https://github.com/sidekiq/sidekiq/blob/v8.1.7/lib/sidekiq/fetch.rb#L48), [source](https://github.com/sidekiq/sidekiq/blob/v8.1.7/lib/sidekiq/scheduled.rb#L12-L36), [docs](https://redis.io/docs/latest/commands/zrange/#common-behavior-and-options)).
- Oban, differs: a worker takes jobs by `priority`, `scheduled_at`, and id, but nothing documents that the ids of one `insert_all` follow the order of its jobs ([source](https://github.com/oban-bg/oban/blob/v2.24.2/lib/oban/engines/basic.ex#L115)).
