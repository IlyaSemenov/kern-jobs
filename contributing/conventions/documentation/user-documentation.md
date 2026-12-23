# User documentation

## Site

- Write the user documentation as the VitePress site in `docs/`, which GitHub Pages publishes.
- Keep `README.md` short and link to the site.
- Add every new page to the sidebar in `docs/.vitepress/config.ts`.
- Keep `docs/comparison.md` a matrix of features for choosing a queue, whose rows `docs/.vitepress/comparison/jobs.ts` defines, with the review date:
  - Take the status of a cell of another project from a record of [contributing/comparison/](../../comparison.md), from its documentation where it states the feature plainly, or, for a feature that kern-jobs lacks, from the item of [backlog/](../../../backlog.md) that keeps the capability of the project, and link the source, with its version when it differs from the version of its column.
    Link the record of contributing/comparison/ from its row, if there is one.
  - Judge every project, kern-jobs included, on equal terms by the task of users that the row names, not by the verdict of the record, which compares the project with kern-jobs: choose the status of a cell by what the project can do for the task, so that a project that `differs` may support it, and state in its note what the project does for the task.
  - Give `limited` to a feature that users compose by hand when the project does a part of it with something made for it, such as a `match` function of a cron item that computes local times, a view of the jobs that users group in SQL, or a call that cancels the jobs of a whole queue.
    Give `unsupported` when users do the whole feature with SQL, code, or tools of their own, such as a lock that a handler takes, which every project allows.
    Apply the same criterion to every cell of a row, and before publishing a change of cells, compare the cells of each changed row across the projects.
  - Give a project the status of the packages that [Projects](../../comparison.md#projects) lists with it, and `external` for a feature that only a separate library gives, such as graphile-worker-tasks or graphile-worker-orchid, naming the library in the note.
    Give BullMQ the status of its PostgreSQL backend, and name a feature of BullMQ Pro, its commercial edition, which documents Redis alone, in the note.
  - Give a project `unsupported` for a defect only when its listed version has the defect, and `declined` only when the cell links the decision of its maintainers, such as a closed issue.
  - Leave out the cell of another project until such a source checks it, which makes it `unknown`, and give `unknown` to a cell whose sources do not settle it.
  - Keep the rows an inventory of what users can build and operate with kern-jobs: the features that its site documents, and the features of other projects that it lacks, rather than the items of backlog/ alone.
    Give a feature of the inventory a row before its review, also with every other cell `unknown`.
  - Name a row by the capability that its cells judge, and define it in its description so that its status has one meaning, such as Debounce with a maximum wait rather than Debounce.
    In a group whose title names the capability that its rows share, such as Recurring jobs, name a row by what sets it apart, such as Time zones.
    When kern-jobs lacks only a convenience for what it does another way, name the convenience rather than the broader capability, or tell the other way in the note of its cell.
  - From the cell of kern-jobs of a feature that it lacks, link the item of backlog/ that would add it, or explain a feature that it leaves out by design, linking what to do instead when the site documents it.
  - Keep claims of performance out of the matrix until [published benchmarks](../../../backlog/published-benchmarks.md) measure them.
- Link the other Kern libraries from the Kern menu of the nav, the end of the home page, and the Kern libraries section of `README.md`, which link the overview `docs/ecosystem.md` of the kern-orm site.

## Content

- Write user documentation as a guide to using the API in plain terms: what to call and what it does, not how it is typed or implemented.
- Document what kern-jobs requires of PostgreSQL, such as a privilege or a setting, and not how PostgreSQL works or what it grants by default.
- Start each section from what users want to achieve in their application, such as retrying failed requests, rather than from a description of the package or its concepts.
  Name only a task that users really have; when none fits, state plainly what the API does instead of inventing a task for a "To …" opening.
- Open each section with a short statement of the common case and its example, and put details, alternatives, and edge cases after the example.
- Write a rule that users must follow as an instruction, such as to call `close` before the process exits, rather than as the check or error that enforces it.
- State a limitation, something that users cannot do, as a description, such as "A streamed request cannot be retried", rather than as an instruction to avoid it, unless the description loses clarity.
- Other things being equal, write the happy path as an instruction of what to do, such as "Pass the options to `connect`", rather than as a description of the API, such as "`connect` takes options".
  This is a preference, not a rule: keep a description wherever it reads more clearly.
- Do not restate in prose what users see in their editor's types or learn from a TypeScript or runtime error.
- Document every guarantee that the application relies on, such as of delivery, retries, merges of keyed jobs, leases, transactions, and stopping.
  Mention another edge case only when users of the feature need it to use the package, not merely because rare code must change for it; record other edge cases in the [architecture](architecture.md) and cover them with tests.
- Name a feature by what it is, such as a scope, and give one of its uses, such as tenants, only as an example.
- Write the name of a project or library as plain text, such as Graphile Worker, graphile-worker-tasks, or node-postgres, and format as code only what users type, such as a function, an option, an import path, or a command.
  Tell a package from its project in words, such as the dashboard package of pg-boss.

## Examples

- Use postgres.js and its driver, `postgresJsDriver` of `kern-jobs/drivers/postgres-js`, in the examples that need a database client, and show node-postgres only as an alternative, such as in [docs/database-clients.md](../../../docs/database-clients.md).
- Name the definition of a task with the suffix `Task`, such as `indexProductTask`, which leaves `indexProduct` to the function of the application that its handler calls.
- In the examples of an application, keep the definitions of tasks in `src/tasks.ts` and the code of the worker in `src/worker/`: each implementation of a task as the default export of a module of its own, such as `src/worker/tasks/index-product.ts`, the manifest that gathers them in `src/worker/manifest.ts`, and the start of the worker in `src/worker/start.ts`.
  A short example that runs on its own, and the worker of the overview in `README.md`, may keep all of it in one module.
