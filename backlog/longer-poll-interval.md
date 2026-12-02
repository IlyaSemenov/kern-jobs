# A longer poll interval by default

A default `pollInterval` above 1 second in an installation that has the [notifications](../architecture/notifications.md) on, so that its idle workers send fewer claim statements.

## Preliminary decisions

- The poll finds the jobs that notifications miss, so the default can grow only once those that an application meets in ordinary operation wake a worker by themselves; what is left is:
  - the next job of a queue whose active job ends, when the worker that ran it does not claim it, such as by a notification when a queue frees whose next job its worker does not claim: a notification at every complete of a queued job would wake every idle worker, mostly for a job that the completing worker claims itself;
  - a job due later behind 50 run times of other tasks of its priority and class, by [an index of the task](next-run-time-by-task-index.md).
- An installation that has the notifications off keeps the default of 1 second.

## Open questions

- What an idle worker costs at a poll interval of 1 second, which decides whether the change is worth a default that depends on the setting of the installation.
- Whether the worker takes the default from the setting that it reads at its start, or the application sets `pollInterval` itself.
