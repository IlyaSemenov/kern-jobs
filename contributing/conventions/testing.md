# Testing

How to place and write the tests of kern-jobs.

## Placement

- Keep focused module tests beside their source: `foo.test.ts` and `foo.type-test.ts` test `foo.ts`.
- Test each behavior at the lowest level that can check it: a helper directly, a module that combines helpers by its own unit tests.
- Keep a test of how several modules work together beside the module that combines them, or beside the modules it covers until such a module exists, such as the randomized and process-level tests of the worker in `src/worker/`, which combines the SQL core and the drivers.
- Test an object of the schema that has no module of its own, such as the job table or a view, in `src/sql/<object>.test.ts`, such as `job.test.ts`, on the schema of the whole history, not beside the migration that created it, since a later migration may change it.
- Keep a test helper that builds or reads internals beside them in `src/<module>/test-harness.ts`, such as `src/worker/test-harness.ts`, so that nothing outside `src/` imports from `src/`.
- Keep internal test fixtures shared across modules in `src/test-harness/`.
- Keep integration and package-boundary tests in `tests/`, importing the package by name: they see only the public API.
  Keep the harness that they share in `testing/`, importing the package by name too.
- Name runtime tests `*.test.ts`, compile-only type tests `*.type-test.ts`, and tests of the packed package `*.package-test.ts`, which `bun test` skips and the `test:package` script runs.
- Keep a benchmark beside the module it measures as `<topic>.bench.ts`, and run it with `bun --env-file=.env.test.local src/<module>/<topic>.bench.ts`; do not run benchmarks in CI.

## Structure

- Add a `describe` block where the file gives a reason for it: several APIs or behaviors in one file, or a fixture that belongs to some cases but not all.
  Name such a block after what it covers and keep its fixtures inside it.
- Distinguish several same-kind values by role rather than by order.
  When values differ only by order, number them with digits instead of ordinal words.
- Keep tests deterministic so a failure repeats on every run.
  Generate random inputs from an explicit seed and print the seed in failure messages so the failing input can be replayed.

## Database

- Create a schema per test with `createTestSchema` of `src/test-harness/database.ts`, which creates it by the migrations and drops it afterwards; for a test that creates another schema, such as by `migrateJobs`, name it with `unmigratedTable`, which `dispose` drops too.
- Test connections do not add the test schema to `search_path`: qualify the names in the SQL of a test through the ORM schema `schema` of `src/worker/db/db.ts`, such as the job table with `${schema.job}` in `conn.query`.
- The tests of the core and the worker run on the driver of `kern-db/postgres-js`, and a test of the worker runs it on the driver of `kern-db/node-postgres`.
- Pass virtual time, `T(seconds)`, as `now` to the statements of the SQL core instead of waiting for real time.
- Count the notifications that a write sent with `recordNotifications` of `src/test-harness/notifications.ts`, which tells that it sent none without waiting for a time.

## Concurrency

Order concurrent transactions explicitly rather than by timing:

- hold a transaction open on one connection and wait with `waitForLock` of `kern-db/testing` until another backend blocks on its lock;
- stop a statement after its snapshot at a pause point that the SQL core marks with `/*pause:<name>*/true`, which `pauseCondition(name)` writes into SQL text and `pauseSql(name)` into a template: open the connection with that pause point in `pauses` and pause statements there with `pauseAt`;
- stop a transaction between its statements through the `pause` callbacks of its operation.

## Worker

- Run the runtime of a worker in a test with `startTestWorker` of `src/worker/test-harness.ts`, and wait for its events with `recordEvents` rather than for a time; gate handlers with promises that the test resolves.
- Test a wake of a notification with a poll interval far above the time that the test waits, on a driver that `watchDriver` of `src/worker/test-harness.ts` wraps: call its `idle` with the worker as the worker starts and wait for it before the write, and count its peeks to tell that nothing woke the worker.
- The seed of the randomized test `src/worker/fuzz.test.ts`, `FUZZ_SEED`, does not fix the order of async events: reproduce a defect that it finds with a deterministic test.
- The process-level scenarios in `src/worker/faults/` run worker processes of `src/worker/faults/worker.ts`.
- Run a test that needs a restart of the server or a setting that the test database may lack, such as `max_prepared_transactions`, on a private cluster of `startTemporaryCluster` of `src/test-harness/cluster.ts`, which it starts from the binaries in `PG_BIN`, or in `pg_config --bindir` when it is not set.

## Benchmarks

- Record with every measurement the machine that took it: its CPUs and whether it is virtual, its memory, where the data directory is, the versions of PostgreSQL and the runtime, and the durability settings of PostgreSQL.
  Numbers of different machines do not compare, so compare only what one machine measured.
- Compare the throughput of revisions where the benchmark and PostgreSQL get CPUs that no other load takes, such as containers with a fixed number of CPUs on a server with spare ones: on a workstation, some runs of `src/worker/worker.bench.ts` drop several times for any revision.
- Run each revision in a container of its own, built from `git archive` of the revision with its own dependencies, against PostgreSQL in a container on tmpfs with `fsync`, `synchronous_commit`, and `full_page_writes` off.
- Run at least 15 rounds, each running every revision in an order that rotates between rounds, and compare the medians and the ranges of the runs.

## Package

`tests/package/install.package-test.ts` installs the dependencies of the packed package with npm from the registry and runs the quickstart of [docs/getting-started.md](../../docs/getting-started.md), `tests/package/quickstart/quickstart.ts`, in a temporary database: it needs the network and a user of `DATABASE_URL` that can create databases.
