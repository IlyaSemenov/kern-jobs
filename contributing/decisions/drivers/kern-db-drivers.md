# The worker runs on the drivers of kern-db

The worker and `migrateJobs` take a driver of kern-db.
kern-jobs gets its database API and drivers from the public database entry points of kern-orm and exposes the drivers through its own subpaths.

```ts
import { postgresJsDriver } from "kern-jobs/drivers/postgres-js"
import { nodePostgresDriver } from "kern-jobs/drivers/node-postgres"
```

kern-db keeps the drivers and the tests of their contract, which covers what the worker relies on, such as the classes of errors and the release of connections, and the transactions that fail runs in.
An application installs kern-jobs and its database client, and imports the driver from kern-jobs, so the worker runs on a driver of the copy of kern-db used by kern-orm.
kern-orm selects the compatible minor line of kern-db.

## Alternatives

kern-db could be a peer dependency, so that a package manager checks the copy of the application against the range of kern-jobs.
But every application would name kern-db, also one that only enqueues and never loads it, and import the driver from a package other than kern-jobs.

kern-jobs could keep drivers of its own in subpaths, with optional peer dependencies on their clients.
It would then change the contract of its drivers without a release of kern-db; kern-migrations and its peer kern-db would stay, for the migrations.
But it would maintain a copy of each driver and of the tests of their contract, about 800 lines, beside those of kern-db.

The worker could depend on one client, as Graphile Worker depends on `pg`, which needs no driver contract.
An application on postgres.js would then hold a second client library and pool for its worker.

## Cost

Using a new database-layer API requires a kern-orm release that exposes it and a compatible kern-migrations release.
A process that only enqueues installs kern-db, which the main entry does not load.

An application on kern-orm or kern-db may pass kern-jobs a value of another copy of kern-db: a driver of `kern-orm/db/postgres-js`, or its `Database` or `Db` to `migrateJobs`.
A package manager can share one copy when the version of the application is in the range of kern-jobs, but does not have to:

- `isDriver` and `isDatabase` accept the values of another copy, and `instanceof` recognizes its errors, so a worker, `migrateJobs`, and `transferGraphileWorkerJobs` run on them.
  `query` of a database rejects the SQL fragments and types of another copy, so kern-jobs runs its statements on the database of an application by `queryOn` of its own copy.
- TypeScript rejects a `Database` or a `Db` of another copy as the target of `migrateJobs` and `transferGraphileWorkerJobs`, since `MigrationTarget` of kern-migrations names the SQL fragments of its own copy; a driver of another copy type-checks.

kern-migrations and kern-orm may also get different copies within one installation of kern-jobs, since kern-db is a peer dependency of kern-migrations: a package manager may give it the kern-db of the application, also an older version than that of kern-orm.
The package test covers such an installation.
