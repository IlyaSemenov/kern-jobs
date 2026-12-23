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

Records of other projects, here and in [decisions](decisions.md), and the cells of the matrix of the site describe these versions unless they name another one, and a record of an issue or a pull request tells what the project did then.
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

- [Tasks](comparison/tasks.md)
- [Enqueue](comparison/enqueue.md)
- [Keys](comparison/keys.md)
- [Queues](comparison/queues.md)
- [Priority](comparison/priority.md)
- [Schedules](comparison/schedules.md)
- [Leases](comparison/leases.md)
- [Stopping](comparison/stopping.md)
- [Dispatch](comparison/dispatch.md)
- [Database clients](comparison/database-clients.md)
- [Migrations](comparison/migrations.md)
- [Administration](comparison/administration.md)
- [Testing](comparison/testing.md)
- [Terminal failures](comparison/terminal-failures.md)

## Scenarios to compare

Scenarios worth comparing that the topics do not cover yet:

- The measured delay from an enqueue to the start of its job, with polling and with LISTEN/NOTIFY.
- Claiming from many queues at once under load.
