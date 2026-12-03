# Dispatch

## A job that commits while the workers are idle

In an installation that turned its notifications on by `migrateJobs`, triggers of the job table send a notification at the commit of a transaction that inserted a job or made one claimable sooner, also by SQL, and each idle worker of the installation that listens starts a claim cycle; otherwise, and for what the notifications miss, a worker with a free slot polls every second by default, and every 30 seconds while it listens, unless it has found a due job that it could not claim.

- Graphile Worker, differs: its function `add_jobs` sends a notification in every installation, before it inserts, so also for a job that only updates the job of its key, on the channel `jobs:insert`, with the count of the jobs and a random number in the payload, which keeps the notifications of a transaction from folding ([source](https://github.com/graphile/worker/blob/v0.18.0/sql/000020.sql#L136)); a pool of workers listens on a client of its pool, wakes as many of its idle workers as the count, and polls every 2 seconds by default ([docs](https://github.com/graphile/worker/blob/v0.18.0/website/docs/faq.md?plain=1#L9-L20), [source](https://github.com/graphile/worker/blob/v0.18.0/src/main.ts)).
- pg-boss, differs: it notifies the workers of a queue when the instance has `useListenNotify` and the queue has `notify: true`, both off by default, and only of a job that is ready at once ([docs](https://github.com/timgit/pg-boss/blob/12.38.1/docs/api/workers.md#low-latency-dispatch-with-listen-notify)).
- BullMQ, differs: on PostgreSQL, the statement of each enqueue sends a notification with the name of the queue, on one channel for all queues, and a worker listens on a connection of its own ([docs](https://github.com/taskforcesh/bullmq/blob/v6.7.5/docs/gitbook/guide/postgresql.md?plain=1#L268-L279)).

## A job that becomes due later

A worker with a free slot wakes at the run time of a delayed job, a retry in its backoff, or a debounced job that its last claim cycle read, among the first 50 run times of its priority and of its class, with or without a queue, within its poll interval.

- Graphile Worker, lacks: polling finds the jobs that become due later ([docs](https://github.com/graphile/worker/blob/v0.18.0/website/docs/faq.md?plain=1#L22-L33)).
- pg-boss, lacks: polling finds the delayed jobs ([docs](https://github.com/timgit/pg-boss/blob/12.38.1/docs/api/workers.md?plain=1#L313)).
- BullMQ, same: an idle worker reads when the next delayed job is due and wakes when a notification arrives, when that job is due, or after `drainDelay`, 5 seconds by default, whichever comes first ([source](https://github.com/taskforcesh/bullmq/blob/v6.7.5/src/postgres/postgres-queue-backend.ts#L2186-L2287)).
