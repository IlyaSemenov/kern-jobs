# Published benchmarks

Publish in the user guide what throughput and latency kern-jobs reaches on stated hardware, and what the queues of [comparison/](../comparison/README.md) reach on the same workload.

## Preliminary decisions

- Run PostgreSQL with durable settings, `fsync` and `synchronous_commit` on: every settlement waits for its commit to reach the disk, which bounds the throughput of few slots.
  In a container on a shared host, a worker with 1 slot completed 78 no-op jobs a second with them and 600 without them.
- State the CPU, memory, and disk, the versions of PostgreSQL and the runtime, the settings of PostgreSQL, and the sizes of the pools.
- Measure the workload of an application rather than the overhead that `src/worker/worker.bench.ts` measures: the throughput of enqueues, the delay from the commit of an enqueue to the start of its handler, and the throughput of completions by slots and by number of workers, with no-op handlers and with handlers that take a fixed time.
- Run the same workload on pg-boss and Graphile Worker at the versions that [comparison/](../comparison/README.md#projects) lists.
- If the measurements support a performance claim, update the following:
  - the hero of `docs/index.md` to "High-performance PostgreSQL job queue for TypeScript";
  - the card "Concurrent workers" of `docs/index.md` with the measured throughput;
  - the description in `package.json`, of the GitHub repository, and of the kern-jobs line of the GitHub profile, if the measurements are worth naming there;
  - the matrix of `docs/comparison.md` with a row of the throughput and latency.
- Measure the delay of dispatch with the [notifications](../architecture/notifications.md) on, and off at poll intervals of 1, 0.1, 0.05, and 0.01 seconds, each with the claim statements a second of the idle workers, with 1, 16, and 64 idle workers, paired by the id of the job and read from one clock: a handler can start before its producer gets the answer to its commit, so keep the negative delays.
- Measure what the notifications cost producers, which `src/worker/notifications.bench.ts` measures only with `fsync` off: the commits a second and the percentiles of the time of a commit of 1, 16, and 48 producers that each commit one write of a table of the application and one enqueue, with the triggers disabled and enabled, with and without listening sessions, on the minimum and the newest supported versions of PostgreSQL.
  Compare them with the same producers that commit only the write of the table of the application, and sample the wait events of `pg_stat_activity` during each run.
  State the result in `docs/workers/index.md`, which describes the cost without a number, and in the decision of the notifications that an installation turns on.
- Keep the latency of delayed jobs out of the positioning until [the wakeup at the run time](wakeup-at-run-time.md): it depends on `pollInterval`.

## Open questions

- Where the harness lives, since it installs and runs other queues: a directory outside the package, or a repository of its own.
- Whether to measure BullMQ on its PostgreSQL backend on the same hardware and workload.
- A page of its own on the site, with a summary in `docs/comparison.md`, or a section of `docs/comparison.md`.
