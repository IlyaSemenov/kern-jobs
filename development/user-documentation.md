# User documentation

How to write the user documentation of kern-jobs, the VitePress site in `docs/`, published to GitHub Pages.

## Site

- Keep `README.md` short and link to the site.
- Add every new page to the sidebar in `docs/.vitepress/config.ts`.
- Keep `docs/comparison.md` a matrix of features for choosing a queue, whose rows `docs/.vitepress/comparison/jobs.ts` defines, with the review date:
  - Take the status of a cell of another project from a record of [comparison/](../comparison/README.md), from its documentation where it states the feature plainly, or, for a feature that kern-jobs lacks, from the item of [backlog/](../backlog/README.md) that keeps the capability of the project, and link the source, with its version when it differs from the version of its column.
    Link the record of comparison/ from its row, if there is one.
  - Choose the status of a cell by what the project can do for the feature, not by the verdict of the record, which compares it with kern-jobs: a project that `differs` may support the feature.
  - Give Graphile Worker the status of its own package, and `external` for a feature that only graphile-worker-tasks or graphile-worker-orchid gives, naming the package in the note; give BullMQ the status of its PostgreSQL backend, and name a feature of BullMQ Pro, its commercial edition, which documents Redis alone, in the note.
  - Give a project `unsupported` for a defect only when its listed version has the defect.
  - Leave out the cell of another project until it is checked, and give `unknown` to a cell whose sources do not settle it.
  - Name a row by the capability that its cells judge, and define it in its description so that its status has one meaning, such as a debounce with a maximum wait rather than debounce.
  - Keep the rows an inventory of what users can build and operate with kern-jobs: the features that the site documents, and the features of other projects that it lacks.
  - From the cell of kern-jobs of a feature that it lacks, link the item of backlog/ that would add it, or explain a feature that it leaves out by design, linking what to do instead when the site documents it.
  - Keep claims of performance out of the matrix until [published benchmarks](../backlog/published-benchmarks.md) measure them.
- Link the other Kern libraries from the Kern menu of the nav, the end of the home page, and the Kern libraries section of `README.md`, which link the overview `docs/ecosystem.md` of the kern-orm site.

## Content

- Write user documentation as a guide to using the API in plain terms: what to call and what it does, not how it is typed or implemented.
- Document what kern-jobs requires of PostgreSQL, such as a privilege or a setting, and not how PostgreSQL works or what it grants by default.
- Start each section from what users want to achieve in their application, such as retrying failed requests, rather than from a description of the package or its concepts.
  Name only a task that users really have; when none fits, state plainly what the API does instead of inventing a task for a "To …" opening.
  Open with a short statement of the common case and its example, and put details, alternatives, and edge cases after the example.
- Other things being equal, write the happy path as an instruction of what to do, such as "Pass the options to `connect`", rather than as a description of the API, such as "`connect` takes options".
  This is a preference, not a rule: keep a description wherever it reads more clearly.
- Do not restate in prose what users see in their editor's types or learn from a TypeScript or runtime error.
- Document every guarantee that the application relies on, such as of delivery, retries, merges of keyed jobs, leases, transactions, and stopping.
  Mention another edge case only when users must write different code because of it; record other edge cases and invariants in [architecture/](../architecture/README.md) and cover them with tests.
- Name a feature by what it is, such as a scope, and give one of its uses, such as tenants, only as an example.
- Write the name of a project or library as plain text, such as Graphile Worker, graphile-worker-tasks, or node-postgres, and format as code only what users type, such as a function, an option, an import path, or a command.
  Tell a package from its project in words, such as the dashboard package of pg-boss.
- Write a rule that users must follow as an instruction, such as to call `close` before the process exits, rather than as the check or error that enforces it.

## Examples

- Use postgres.js and its driver, `postgresJsDriver` of `kern-jobs/drivers/postgres-js`, in the examples that need a database client, and show node-postgres only as an alternative, such as in [docs/database-clients.md](../docs/database-clients.md).
- Name the definition of a task with the suffix `Task`, such as `indexProductTask`, which leaves `indexProduct` to the function of the application that its handler calls.
- In the examples of an application, keep the definitions of tasks in `src/tasks.ts` and the code of the worker in `src/worker/`: each implementation of a task as the default export of a module of its own, such as `src/worker/tasks/index-product.ts`, the manifest that gathers them in `src/worker/manifest.ts`, and the start of the worker in `src/worker/start.ts`.
  A short example that runs on its own, and the worker of the overview in `README.md`, may keep all of it in one module.
