# Spacing of notifications under more load

Measure the [spacing](../contributing/architecture/notifications.md#spacing) of notifications under 64 idle workers and under a stream of jobs that are due at once: [its decision](../contributing/decisions/notifications/spacing.md) chose 50 ms from measurements of 1 and 16 idle workers under a stream of jobs of another task.

- Measure the spacing of 0, 10, 25, 50, and 100 ms with 16 and with 64 idle workers by `src/worker/notifications.bench.ts`, under two loads:
  - about 200 enqueues a second of jobs due in an hour, with a due job enqueued among them at times that a seeded sequence gives, the same for every spacing: the claim statements a second of the idle workers, and the delay of dispatch of the due jobs;
  - about 200 due jobs a second with handlers that return at once: the claim statements a second, and the delay of dispatch.
- Change the default, or the decision, only if these numbers call for it.
