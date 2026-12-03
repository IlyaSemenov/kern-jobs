# Comparison with other projects

How other job queues handle the scenarios of kern-jobs, by topic, as checked in their documentation, issues, sources, or a named version.
Each scenario states what kern-jobs does, and gives each project a verdict:

- `fails`: it gets wrong what kern-jobs covers.
- `lacks`: it lacks what kern-jobs has.
- `has`: it has what kern-jobs lacks.
- `differs`: it does the task another way.
- `same`: it does what kern-jobs does.

The verdicts compare a project with kern-jobs, while the matrix of the site compares every project, kern-jobs included, on equal terms by the tasks of users.
A record that a row of the matrix links states what each project does for the task of the row, also where kern-jobs lacks the task, rather than only how the project differs from kern-jobs.

## Projects

Records of other projects, here and in [decisions](../decisions/README.md), and the cells of the matrix of the site describe these versions unless they name another one, and a record of an issue or a pull request tells what the project did then.
When changing the version of a project, recheck against it the records and cells of the project that name no other version, and update the links to their sources.

- [Graphile Worker](https://github.com/graphile/worker) 0.18.0.
- [graphile-worker-tasks](https://github.com/IlyaSemenov/graphile-worker-tasks) 2.6.1, typed task definitions over Graphile Worker.
- [graphile-worker-orchid](https://github.com/IlyaSemenov/graphile-worker-orchid) 2.5.1, the utilities of Graphile Worker over Orchid ORM.
- [pg-boss](https://github.com/timgit/pg-boss) 12.38.1.
- [BullMQ](https://github.com/taskforcesh/bullmq) 6.7.5.
- [Inngest](https://github.com/inngest/inngest-js) 4.26.2, its SDK for TypeScript.
- [Sidekiq](https://github.com/sidekiq/sidekiq) 8.1.7.
- [GoodJob](https://github.com/bensheldon/good_job) 4.24.1.
- [Que](https://github.com/que-rb/que) 2.4.1.
- [Solid Queue](https://github.com/rails/solid_queue) 1.7.2.
- [Oban](https://github.com/oban-bg/oban) 2.24.2.

## Topics

- [Tasks](tasks.md)
- [Enqueue](enqueue.md)
- [Keys](keys.md)
- [Queues](queues.md)
- [Priority](priority.md)
- [Schedules](schedules.md)
- [Leases](leases.md)
- [Stopping](stopping.md)
- [Dispatch](dispatch.md)
- [Database clients](database-clients.md)
- [Migrations](migrations.md)
- [Administration](administration.md)
- [Testing](testing.md)
- [Terminal failures](terminal-failures.md)

## Scenarios to compare

Scenarios worth comparing that the topics do not cover yet:

- The measured delay from an enqueue to the start of its job, with polling and with LISTEN/NOTIFY.
- Claiming from many queues at once under load.

## Writing a record

- Record a scenario in the file of its topic, under a heading of the scenario.
  - Open the scenario with a sentence of what kern-jobs does.
  - Give each project an item with its name, a link to its issue, documentation, or source, and a verdict.
  - State what the project does in the scenario, such as which jobs run after which events, rather than a judgment such as a loss of jobs, or an instruction to users such as "delete the failed jobs yourself".
  - Cite an issue or a pull request only for behavior of the listed version, such as a missing feature, never for a defect that the listed version fixes.
- Name another project, here and in decisions/, as [Projects](#projects) lists it, without a link to the project and without a version unless it differs from the listed one; write a record of an issue or a pull request in the past tense.
  List a new project there with its link and the version you checked.
- Do not link comparison/ back to architecture/.
- Also record a scenario that another project fails while kern-jobs covers it in a comment of the test that checks the scenario, such as `// Graphile Worker ran jobs of one queue concurrently: <issue URL>`.
- Keep a capability that another project has and kern-jobs lacks, such as `key_strict_fifo` of pg-boss, in the item of [backlog/](../backlog/README.md) that would add it, and move it here when the item is deleted.
- Update the matrix of [docs/comparison.md](../docs/comparison.md), whose rows `docs/.vitepress/comparison/jobs.ts` defines, when a record that a row links changes, as [user documentation](../development/user-documentation.md#site) describes.
- Add a scenario worth comparing that the topics do not cover yet to [Scenarios to compare](#scenarios-to-compare).
