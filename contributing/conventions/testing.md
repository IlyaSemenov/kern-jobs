# Testing

## Placing tests

- Keep focused module tests beside their source: `foo.test.ts` and `foo.type-test.ts` test `foo.ts`.
- Test each behavior at the lowest level that can check it: a helper directly, a module that combines helpers by its own unit tests.
- Keep a test of how several modules work together beside the module that combines them, or beside the modules it covers until such a module exists, such as the randomized and process-level tests of the worker in `src/worker/`, which combines the SQL core and the drivers.
- Test an object of the schema that has no module of its own, such as the job table or a view, in `src/sql/<object>.test.ts`, such as `job.test.ts`, on the schema of the whole history, not beside the migration that created it, since a later migration may change it.
- Keep a test helper that builds or reads internals beside them in `src/<module>/test-harness.ts`, such as `src/worker/test-harness.ts`, so that nothing outside `src/` imports from `src/`.
- Keep internal test fixtures shared across modules in `src/test-harness/`.
- Keep in `tests/` the tests of behavior that no module owns, such as a scenario across several entry points of the package, and package-boundary tests, importing the package by name: they see only the public API.
  The test configuration resolves the name to `src/`, and only the package tests check the build; [a decision](../decisions/testing/package-tests-on-sources.md) weighs the alternatives.
  A need for an external service or a fixture of its own does not move a test there.
  Keep the harness that they share in `testing/`, importing the package by name too.
- Add a scenario to the package tests only if it can pass on the sources and fail because of how the package is built, published, installed, resolved, or imported; npm-consumer's [guide to choosing what to test](https://github.com/IlyaSemenov/npm-consumer#choosing-what-to-test) lists such scenarios.
- Export a value of every new kind that users create with the package, such as a task or a manifest, from the consumer modules in `tests/package/fixtures/`, so that the package test emits its declaration, and check its type in `type-tests/` there.
- Add to the package test a module for each new entry point, whose declarations the test emits in a program of its own: a module of another entry point in the program can hide a type that this one does not export.
- Give each kind of test a file suffix that tells which script runs it:
  - `*.test.ts`: runtime tests, which the `test` script runs.
  - `*.type-test.ts`: compile-only type tests, which only the `types` script checks.
  - `*.package-test.ts`: tests of the packed package, which the `test:package` script runs after the build.
  - `<key>.migration-test.ts`: the change of data by one migration, which `src/migration/migrations.test.ts` runs through `verifyMigrations`.
- Give a new kind of test that needs a run of its own a suffix of its own, so that the `test` script does not pick it up.

## Writing tests

- Keep tests deterministic so a failure repeats on every run.
  Generate random inputs from an explicit seed and print the seed in failure messages so the failing input can be replayed.
- Reproduce a defect with a deterministic test before fixing it, including one that the randomized test `src/worker/fuzz.test.ts` finds: its seed, `FUZZ_SEED`, does not fix the order of async events.
- Order the tests of a file and of each `describe` block as the chapters of a description of the contract: the main case first, then its variations, errors, and edge cases.
  Add a new test at its place in this order rather than at the end of its file or block.
- Add a `describe` block where the file gives a reason for it: several APIs or behaviors in one file, or a fixture that belongs to some cases but not all.
  Name such a block after what it covers and keep its fixtures inside it.
- Distinguish several same-kind values by role rather than by order.
  When values differ only by order, number them with digits instead of ordinal words.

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
- The process-level scenarios in `src/worker/faults/` run worker processes of `src/worker/faults/worker.ts`.
- Run a test that needs a restart of the server or a setting that the test database may lack, such as `max_prepared_transactions`, on a private cluster of `startTemporaryCluster` of `src/test-harness/cluster.ts`, which it starts from the binaries in `PG_BIN`, or in `pg_config --bindir` when it is not set.

## Package

`tests/package/consumer.package-test.ts` creates its consumer projects with [npm-consumer](https://github.com/IlyaSemenov/npm-consumer), from one tarball:

- `fixtures/`: an application on node-postgres, with the dependencies linked from the repository.
- `copies/`: an application whose package `shared/` has a copy of kern-jobs of its own.
- `producer/`: a project that has the package without its dependencies.
- `older-database/`: an application that depends on an older kern-db, installed with Bun.
- `quickstart/`: a project that installs the package with npm.

The last two install the dependencies of the packed package from the registry, so they need the network.
`quickstart/` runs the quickstart of [docs/getting-started.md](../../docs/getting-started.md), `tests/package/quickstart/quickstart.ts`, in a temporary database: it needs a user of `DATABASE_URL` that can create databases.
