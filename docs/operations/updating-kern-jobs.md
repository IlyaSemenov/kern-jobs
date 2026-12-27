# Updating kern-jobs

Run [`migrateJobs`](../getting-started#create-the-schema) at every deploy, before the new version of your application starts, such as in the script that applies its migrations.
It updates the schema that any earlier version of kern-jobs created, and changes nothing in a schema that is up to date, other than the [notifications](../workers/polling#notifications), when you pass `notifications`.

- Processes that run it at once, such as the instances of one deploy, apply each migration of the schema once.
- The producers and the workers of every earlier 1.x version keep working on the schema that a later 1.x version has updated, so the old release can run while the new one starts, also when you skip versions.
- A process of an earlier version that runs `migrateJobs` on a schema that a newer version has updated changes nothing but the notifications.
- A call of `migrateJobs` without `notifications` keeps the notifications as they are.
  A call that changes them waits for the writes to the job table in progress and blocks the others until its transaction ends, and the workers [follow the change](../workers/polling#turn-notifications-on-or-off) when they restart.
- A worker of the new version takes no jobs until the schema has its changes, and [reports](./monitoring#report-errors) it until then.

## What a new version can change

kern-jobs follows [semantic versioning](https://semver.org): within a major version, an update keeps what this documentation and the descriptions of the API in your editor promise, including the SQL functions, the views, and the columns of the job table that this documentation names.
Do not rely on anything else, such as the other columns, the indexes, or the text of errors, which may change in any version.

Correct TypeScript code keeps compiling, except where the description of a type says that a minor version may add values to it, such as to `source` of [`onError`](./monitoring#report-errors): give a `switch` over such a type a `default`.

A minor version may stop supporting a version of PostgreSQL, Node.js, or Bun that its project no longer maintains.

[Changing Tasks](./changing-tasks) describes how to keep the jobs in the database compatible with your own releases.
