# Migrations

The schema of kern-jobs, the job table with its claim sequence and its indexes ([Data model](data-model.md)), is created and changed by migrations of [kern-migrations](https://github.com/IlyaSemenov/kern-orm/blob/kern-migrations%400.4.1/architecture/migrations.md).
kern-jobs keeps their history and applies it itself, on a driver of kern-db, rather than give their SQL to the migration tool of the application ([decision](../decisions/migrations/own-history.md)).

The column names, types, and nullability declared in `worker/db/tables/` must match the tables created by the migrations.

## History

- `migration/migrations.ts` defines the history from loaders of the migrations of `migration/migrations/`, each the default export of a module named by its key, such as `0001_create_job`, so that a worker that checks the schema loads none of them.
- A migration builds its objects with the helpers of kern-migrations, and writes SQL only for what they lack.
- A migration exports the definition of each function and view that it creates or replaces, by `defineFunction` and `defineView` of kern-migrations, and a later migration that replaces, recreates, or drops the object imports the definition from the migration that defined it last.
  The current definition of a function or view is in the last migration that exports it, and the [map](../architecture.md#map) names the topic of each object of the schema.
- The history keeps its applied migrations in the table `migration` of the schema of the jobs, named without a prefix like the job table.
- A migration names the table, the sequence, and the indexes without a PostgreSQL schema, which the search path of its transaction gives, so that the history applies to a schema of any name.
- A released migration never changes: a change of the schema is a new migration.
- A migration that changes a [summary view](data-model.md#summary-views) must in its `up` keep each column with its type, unit, and meaning, and only append columns by `replaceView` of kern-migrations, which keeps the grants of the application on the view; its `down` restores the previous view, with `rollback: "recreate"` when `up` appends columns.
- A migration must keep the table and the columns used to [inspect jobs](administration.md) or [delete them from SQL](administration.md#delete-from-sql).
- A function that a migration creates must have a SQL-standard body, `BEGIN ATOMIC`, which binds the objects of the schema at its creation, or name no object of the schema and fix its search path to `pg_catalog, pg_temp`, since a call runs with the `search_path` of its caller, which would otherwise give the operators of a PL/pgSQL body; a migration creates it by `createFunction` of kern-migrations.
- A migration that adds a check constraint to a table that an earlier migration created must add it `NOT VALID` when the existing rows pass it by construction, such as of columns that it adds as null, since validating it scans the table under the lock that blocks its writes.
- Each migration must have a `down` that restores the structure before it, for the verification of the history; kern-jobs has no API that rolls a schema back.
  A step that only changes rows has `down: null` when the structure before it accepts the changed rows, and `irreversible: true` when the change cannot be undone; `verifyMigrations` does not roll a migration with an irreversible step back.

### Compatibility with earlier versions

These rules hold for every migration after `0012_job_pending_task_index`, the last one of the schema of 1.0; the earlier ones may break them.

- A migration must keep the producers and the workers of every earlier 1.x version of kern-jobs working, their enqueues, claims, heartbeats, settlements, reaper, and schedules, since they run on the migrated schema during a rolling deploy, which may skip versions ([Compatibility](compatibility.md#schema-and-running-versions)).
  So it only adds to what an earlier 1.x version uses: a new column of a table is nullable or has a default, and removing or renaming a column, a function, or a unique index that a statement of such a version names waits for a major version.
- A migration that builds or drops an index of a table that an earlier migration created must do it with `concurrently` of `createIndex` and `dropIndex` of kern-migrations, since a plain `CREATE INDEX` blocks the writes of every enqueue, claim, and settlement while it builds; a migration creates the indexes of its own new table with the table.
- A migration changes a function by `replaceFunction` of kern-migrations, which keeps its grants and the objects that depend on it, and restores the previous body on rollback, rather than drop and create it; a change that `replaceFunction` cannot make, such as of the parameters, recreates the function by `recreateFunction`, which keeps its owner and the privileges on it.

## migrateJobs

`migrateJobs` of `kern-jobs/migrations` applies the pending migrations of the history with `migrate` of kern-migrations to a schema, `kern_jobs` by default, and creates the schema when it is missing; `schemaName` of `createJobs` and `startWorker` must name the same schema.
Then, when `notifications` is `true` or `false`, it turns the notifications of the jobs of the schema on or off, also when no migration was pending, and a call without it keeps them ([Notifications](notifications.md#setting-of-an-installation)).

- An application must call it before its producers enqueue and its workers start, at every deploy, since a worker does not migrate ([decision](../decisions/migrations/explicit-call.md)).
- Its target is a driver of kern-db, as `startWorker` takes, a `Database` of kern-db of the application, or a `Db` of kern-orm, whose own schema it ignores for `schemaName`.
  Inside a transaction of the database, the migrations and the setting of the notifications commit or roll back with it.
- `migrate` gives the rest: the lock for processes that migrate at once, the transactions at `READ COMMITTED`, a search path that lists the temporary schema last, so that a temporary table of the session of the application, such as one named `job`, does not take the place of a table of the schema, and a schema with migrations of a newer version of kern-jobs counted as up to date, so a process of the previous version that starts during a rolling deploy applies no migration.
- `migrateJobs` rejects with `TypeError` before it runs a statement if [`checkSchemaName`](producer.md#schema) rejects the schema name, `notifications` is neither a boolean nor `undefined`, or the target is not a driver, a database, or a `Db`.
- A migration that fails rejects with the `MigrationError` of kern-migrations.

## Check of a worker

`checkJobSchema` of `migration/migrate.ts` is the check that a worker runs before its first claim ([Worker](worker.md#schema-check)).

- It rejects while the schema lacks a migration of the history, also a schema that does not exist, with an `Error` that names `migrateJobs` and the pending migrations.
- It resolves for a schema with migrations of a newer version of kern-jobs.
- It resolves to whether the jobs of the schema notify the workers: both notification triggers fire for ordinary writes ([Notifications](notifications.md#setting-of-an-installation)); a schema that lacks one of them, as a newer version of kern-jobs may leave it, does not notify.
- It reads the table of versions with at most two statements and the modes of the triggers with one, on the pool, and changes nothing; the read of the modes needs no privilege on the job table, so a worker of a role that cannot alter the table reads them.

## Dependencies

- kern-jobs depends on kern-migrations and kern-orm, and must take kern-db only through kern-orm, without a dependency of its own on it.
- kern-db is a peer dependency of kern-migrations, so a package manager may give kern-migrations the kern-db of the application, also an older version, and kern-orm another copy.
  Code that runs statements on the database of `getTargetDatabase` must therefore use `queryOn` of `kern-orm/db` rather than `query` of the database ([decision](../decisions/drivers/kern-db-drivers.md#cost)).
- `kern-jobs/migrations` and `kern-jobs/worker` load kern-migrations, and the main entry does not.

## Tests

- `verifyMigrations` of kern-migrations applies each migration of the history, rolls it back to the structure before it, and applies it again.
  With `outsideTransaction`, it also checks that the indexes that migrations build with `concurrently` give the same structure outside a transaction, as `migrateJobs` builds them on a pool.
- A migration that changes existing rows has a migration test beside it, `<key>.migration-test.ts`, which `verifyMigrations` runs: it inserts rows before the migration and checks them after it, since the verification alone compares only the structure of an empty schema.
- `createTestSchema` and the harness of `testing/` create the schema of each test with the history, so every test of the core and the worker runs on the schema that `migrateJobs` creates.

## Accepted limitations

- No API removes the schema of kern-jobs.
- No test runs the producers and the workers of an earlier version on a schema that the current history migrated.
  The first migration after `0012_job_pending_task_index` must add one, which runs the published kern-jobs 1.0.0 on the current schema.
  Keep 1.0.0 in the test, and add each later published version that begins to use an object of the schema or a format of shared data that the versions of the test do not use.
