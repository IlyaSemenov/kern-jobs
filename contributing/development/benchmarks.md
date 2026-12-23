# Benchmarks

How to write and run the benchmarks of kern-jobs, and how to compare revisions by them.

- Keep a benchmark beside the module it measures as `<topic>.bench.ts`, and run it with `bun --env-file=.env.test.local src/<module>/<topic>.bench.ts`; do not run benchmarks in CI.
- Record with every measurement the machine that took it: its CPUs and whether it is virtual, its memory, where the data directory is, the versions of PostgreSQL and the runtime, and the durability settings of PostgreSQL.
  Numbers of different machines do not compare, so compare only what one machine measured.
- Compare the throughput of revisions where the benchmark and PostgreSQL get CPUs that no other load takes, such as containers with a fixed number of CPUs on a server with spare ones: on a workstation, some runs of `src/worker/worker.bench.ts` drop several times for any revision.
- Run each revision in a container of its own, built from `git archive` of the revision with its own dependencies, against PostgreSQL in a container on tmpfs with `fsync`, `synchronous_commit`, and `full_page_writes` off.
- Run at least 15 rounds, each running every revision in an order that rotates between rounds, and compare the medians and the ranges of the runs.
