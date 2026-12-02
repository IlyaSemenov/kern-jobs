# Updating kern-jobs

Run [`migrateJobs`](../getting-started#create-the-schema) at every deploy, before the new version of your application starts, such as in the script that applies its migrations.
It updates the schema that an earlier version of kern-jobs created, and changes nothing in a schema that is up to date, other than the [notifications](../workers/#start-jobs-as-soon-as-they-are-enqueued), which every call sets.

- Processes that run it at once, such as the instances of one deploy, apply each migration of the schema once.
- From kern-jobs 1.0, the producers and the workers of the previous version keep working on the updated schema, so the old release can run while the new one starts.
  Before 1.0, stop them before `migrateJobs` when the release notes of the new version say so.
- A process of the previous version that runs `migrateJobs` on a schema that a newer version has updated changes nothing but the notifications.
- Pass the same `notifications` in every call of `migrateJobs` for a schema, also from other services and scripts: a call without the option turns the notifications off.
  A call that changes them waits for the writes to the job table in progress and blocks the others until its transaction ends, and the workers [follow the change](../workers/#start-jobs-as-soon-as-they-are-enqueued) when they restart.
- A worker of the new version takes no jobs until the schema has its changes, and [reports](./monitoring#report-errors) it until then.
