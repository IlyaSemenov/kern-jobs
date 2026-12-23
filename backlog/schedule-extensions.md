# Schedule extensions

- Add an optional IANA time zone when a task needs local civil time; define skipped and repeated local minutes.
- Add RRULE as another calendar alternative with its own canonical form and the same UTC occurrence identity.
- Add bounded multi-occurrence catch-up as an optional catchUp mode with an age and batch limit; visit selected minutes in order and commit the cursor only through the portion processed.
- Skip the database in the later rounds of a minute that a worker has seen checked, and check schedules concurrently, so that many schedules on many workers cost fewer transactions and a slow check does not delay the others.
- Report the lag of each schedule, such as the age of its cursor, so that monitoring tells which schedules fall behind.
- Schedule a scoped batch task: `enqueue_items` takes the advisory lock of its key in each scope until the transaction of the check ends, so a check needs a limit of scopes or a way to bound the locks that it holds at once.
  In three runs on a workstation of a statement that called it for each scope, 10,000 scopes took about 0.7 seconds, and 50,000 failed with `53200`, out of shared memory, at the default `max_locks_per_transaction` of 64 and `max_connections` of 100.
- A payload or options computed from the occurrence must define which time a job that covers several missed occurrences represents: the latest matching minute or the time of the check.
- Compare the zone and RRULE semantics of [pg-boss](https://github.com/timgit/pg-boss/blob/12.38.1/docs/api/scheduling.md#rrule-expressions) and the bounded backfill of [Graphile Worker](https://github.com/graphile/worker/blob/v0.18.0/website/docs/cron.md#limiting-backfill) when implementing these modes.
- Add schedules that the application creates, changes, and removes at run time, as `schedule` and `unschedule` of [pg-boss](https://github.com/timgit/pg-boss/blob/12.38.1/docs/api/scheduling.md?plain=1#L117-L255) and `upsertJobScheduler` of [BullMQ](https://github.com/taskforcesh/bullmq/blob/v6.7.5/docs/gitbook/guide/job-schedulers/manage-job-schedulers.md?plain=1#L1-L20); the schedules of kern-jobs are listed in the manifests of the workers.
- BullMQ takes a time zone as `tz` of a job scheduler ([docs](https://github.com/taskforcesh/bullmq/blob/v6.7.5/docs/gitbook/guide/job-schedulers/repeat-options.md?plain=1#L233-L250)), and an RRULE through a custom `repeatStrategy` ([docs](https://github.com/taskforcesh/bullmq/blob/v6.7.5/docs/gitbook/guide/job-schedulers/repeat-strategies.md?plain=1#L426-L480)).
- Add an API that removes the row of a retired schedule, which remains in the database.
- Give the function of the scopes a timeout or an abort signal: one that never settles stops the checks of its worker.
