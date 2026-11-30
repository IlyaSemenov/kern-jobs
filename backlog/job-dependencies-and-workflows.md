# Job dependencies and workflows

Jobs that wait for other jobs.
Not planned: a handler enqueues the next step.

pg-boss adds jobs with their dependencies by `flow`, and a job waits until the jobs that it depends on complete ([docs](https://github.com/timgit/pg-boss/blob/12.38.1/docs/api/jobs.md?plain=1#L380-L436)).
BullMQ adds a parent with its children by `FlowProducer`, also on PostgreSQL, and the parent waits until its children complete ([docs](https://github.com/taskforcesh/bullmq/blob/v6.7.5/docs/gitbook/guide/flows/README.md?plain=1#L1-L8)).
