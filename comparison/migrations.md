# Migrations

## Migrating the schema

The application calls `migrateJobs` before its producers and workers start, and a worker only checks that its schema is up to date.

- graphile-worker-orchid, differs: the application can migrate the schema with `runMigrations` on the connection of Orchid ORM and in its current transaction, but the runner of Graphile Worker still migrates at its start ([docs](https://github.com/IlyaSemenov/graphile-worker-orchid/blob/v2.5.1/README.md#runmigrations)).
- Graphile Worker, differs: its runner, `runOnce`, and `makeWorkerUtils`, which producers use, migrate the schema at their start ([source](https://github.com/graphile/worker/blob/v0.18.0/src/lib.ts#L509-L512), [source](https://github.com/graphile/worker/blob/v0.18.0/src/workerUtils.ts#L15-L36)), and each migration commits a transaction of its own ([source](https://github.com/graphile/worker/blob/v0.18.0/src/migrate.ts#L76-L91)).
- pg-boss, same: `pg-boss migrate` migrates the schema in a deploy step, and `start` with `migrate: false` rejects a schema that needs a migration, while `start` migrates it by default ([docs](https://github.com/timgit/pg-boss/blob/12.38.1/docs/cli.md?plain=1#L34-L43), [docs](https://github.com/timgit/pg-boss/blob/12.38.1/docs/api/constructor.md#migrate)).
  `getMigrationPlans` returns the SQL of a migration, which begins and commits a transaction of its own, so it cannot join a transaction of the application ([docs](https://github.com/timgit/pg-boss/blob/12.38.1/docs/api/utils.md?plain=1#L1-L45), [source](https://github.com/timgit/pg-boss/blob/12.38.1/src/plans.ts#L4937-L4947)).
- BullMQ, same: on PostgreSQL, `runMigrations` migrates the schema, and a queue or a worker rejects a schema that needs a migration ([docs](https://github.com/taskforcesh/bullmq/blob/v6.7.5/docs/gitbook/guide/postgresql.md?plain=1#L227-L266)); `runMigrations` begins and commits its own transaction on the client that it is given ([source](https://github.com/taskforcesh/bullmq/blob/v6.7.5/src/postgres/migrator.ts#L207-L240)).
