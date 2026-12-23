# The transfer deletes the jobs it moves and leaves the others

`transferGraphileWorkerJobs` deletes from Graphile Worker each job that it enqueues in kern-jobs, by `complete_jobs` of Graphile Worker, and leaves the jobs that it does not move, those that Graphile Worker runs, those of a queue that runs a job, those without attempts, and those that `map` skips, and reports them.
By default it also leaves the schema of Graphile Worker; an option drops the schema once no job stays in it.
A later call moves the jobs that have become available, and a call without the schema does nothing, so the application can call it at every deploy until the report shows no unavailable job, and decides itself whether it needs the skipped jobs and those without attempts.

## Dropping the schema of Graphile Worker

Dropping the schema in the transaction of the transfer would end the migration in one call: the dropped schema tells the next call that the jobs moved, nothing of Graphile Worker stays to clean up, and a process of the old version that still adds jobs fails at once rather than adding jobs that nobody runs.
It would destroy the jobs that the transfer leaves, such as one that a worker of Graphile Worker ran when it stopped, and a schema of another library that the application may still need, such as for its failed jobs, so by default the application drops it itself once it no longer needs them.

The option `dropGraphileSchemaIfEmpty` drops the schema only when no job stays in it, so that an application that calls the transfer at each start ends the migration without code of its own; it is opt-in, since the drop also takes the objects of other schemas that depend on the schema, which the transfer cannot judge.

## Rejecting a job that Graphile Worker runs

Rejecting the transfer while Graphile Worker runs a job, or holds the lock of a job or a queue that is not stale, would guarantee that a transfer that succeeds leaves no job behind for a lock.
A worker of Graphile Worker that stops with a job leaves its lock for 4 hours, so every process that calls the transfer at its start would fail for that long, and the deploy with it; since a later call moves the job, the transfer leaves it and counts it as unavailable.
