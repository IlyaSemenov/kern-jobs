# Group concurrency and batches

More than one active job per scope or queue, fairness between scopes, and a handler that takes several pending jobs of one scope at once, up to a batch size.
No use case yet; the schema needs only an index on `(scope, run_at)` of pending rows, which a migration adds.

The `groupConcurrency` option of `work` in pg-boss is a limit of the active jobs of a group that `send` names.
A fetch gives back the jobs over the limit after its claim commits ([release notes](https://github.com/timgit/pg-boss/releases/tag/12.38.1)).
A job that the policy of its queue refuses to give back runs over the limit.
A fetch in a transaction of the application can exceed the limit.

BullMQ limits how many jobs of a queue run at once across its workers by `setGlobalConcurrency` ([docs](https://github.com/taskforcesh/bullmq/blob/v6.7.5/docs/gitbook/guide/queues/global-concurrency.md?plain=1#L1-L12)).
BullMQ Pro, a commercial package, also limits them for each group of a queue.

pg-boss hands several jobs of a queue to one handler by `batchSize` of `work`, which settles each of them on its own with `perJobResults` ([docs](https://github.com/timgit/pg-boss/blob/12.38.1/docs/api/workers.md?plain=1#L20-L52)), and so does the `batch` option of a worker of BullMQ Pro ([docs](https://github.com/taskforcesh/bullmq/blob/v6.7.5/docs/gitbook/bullmq-pro/batches.md?plain=1#L1-L20)).
