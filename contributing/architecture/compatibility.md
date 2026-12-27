# Compatibility

kern-jobs follows [semantic versioning](https://semver.org): a patch version makes compatible fixes, a minor version adds to the contract, and only a major version changes the contract incompatibly.
A user may skip versions, so each rule holds between any two versions of a major line, not only between neighbors.

## Contract

- The contract is what the user documentation and the JSDoc of the entry points describe.
  Anything else may change in any version, such as the text of statements, the indexes, the columns of the tables that the documentation does not name, and the text of errors.
- In SQL, the contract is what the user documentation describes:
  - the functions `enqueue`, `enqueue_items`, and `retry`, with the names, the order, and the types of their parameters and of the columns of their results, and the privileges that a role needs to call them;
  - the views `job_summary` and `job_priority_summary`, by the rule of [Migrations](migrations.md#history);
  - the columns of `job` by which applications [inspect](administration.md) and [delete](administration.md#delete-from-sql) jobs.
- Deprecate an API before removing it when that is useful; otherwise the release notes of the major version tell how to migrate.

## Types

- A correct use of the public API must type-check with every later version of the major line, and so must the declarations that an earlier version emitted, such as of a package that shares its tasks.
- Any version may infer types more precisely and reject calls that always fail at runtime.
- A minor version may add members to a union that kern-jobs only takes, and to a union that it returns or passes to a callback only when the JSDoc of the union says so, such as `AbortReason` and `source` of `WorkerErrorInfo`.
  All other returned and callback unions are closed, since an exhaustive `switch` of an application would stop compiling: decide in the release that introduces a union whether it is open.
  A union of values that rows store, such as `FailureReason`, must be closed, since a handler of an earlier version may read a value that a later one stored.
- A minor version may add members to the types of objects that only kern-jobs creates, such as `Jobs` and `Worker`, but no required member to a type that applications implement, such as `Executor`.

## Schema and running versions

- `migrateJobs` must update the schema of any earlier version and keep its jobs.
- The producers and the workers of every earlier version of the major line must keep working on the updated schema, beside those of the new version, since the old release of an application runs until its deploy completes ([Migrations](migrations.md#compatibility-with-earlier-versions)).
- The data and the protocols that concurrently running versions share must keep their meaning within the major line:
  - the keys of the advisory locks, such as of a [worker id](leases.md#jobs-of-an-ended-worker), of a [batch](enqueue.md#batches), and of the migrations;
  - the [channel and the payload](notifications.md) of the notifications;
  - the values that rows store, such as the states, the key modes, and the `JobFailure` of a [failure job](failure-jobs.md), to which a version may only add what the earlier ones ignore.

## Dependencies and supported versions

- A minor version may drop a major version of PostgreSQL or a runtime that its project no longer maintains.
  Raising another documented minimum, such as of TypeScript, or the minimum of a database client that kern-db requires, is a major change.
- kern-jobs requires kern-orm and kern-migrations by a range of their major line, and moves to a new major version of either, or of kern-db, only in a major version of its own, since its entry points export their types and drivers, such as `Driver` and `MigrationTarget`.
