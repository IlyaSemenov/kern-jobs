# Priority summary view

A view of the pending and active jobs by priority, so that an application sees whether a steady inflow of urgent jobs starves the less urgent ones; required before the release of priorities.

- Migration `0009_job_priority_summary` adds a view `job_priority_summary` with a row for each priority that has pending or active jobs: `priority`, `due`, `oldest_due_seconds`, and `running`, with the conditions, types, and units of the same columns of `job_summary`.
- Its columns and its grouping are a public contract, under the rule of `job_summary` in [Migrations](../architecture/migrations.md#history): a later migration only appends columns.
- `job_summary` does not change: its rows are per `(scope, task)`, which is its contract.
- The user documentation shows starvation by it: `oldest_due_seconds` of a low priority that grows while higher priorities have due jobs.
  It says that `due` counts the jobs that wait for their queue too, so a growing age shows a delay and not by itself a defect of the order.
- Tests beside those of `job_summary` check its grouping, its rows, and the values of its columns: several tasks and scopes at one priority, a priority with only failed jobs, which has no row, and a due job that waits behind a busy queue, which `due` counts.
- [Priorities](../docs/tasks/priorities.md) links the section of the view where it states that a steady stream of urgent jobs starves the others.
- Data model of architecture/ lists the second view, and the changeset is `minor`.
