# Contributing to kern-jobs

This guide covers working on the package; the [documentation site](https://ilyasemenov.github.io/kern-jobs/) covers using it.

## Setup

Install the tools of `mise.toml` with [mise](https://mise.jdx.dev), then the dependencies:

```sh
mise install
bun install
```

The tests need PostgreSQL: set `DATABASE_URL` in `.env.test.local`, copied from [`.env.test.local.example`](.env.test.local.example), and connect as a user that can create databases.

Run a script below with `bun run <script>`.

## Scripts

- `test`: runs the tests.
- `types`: type-checks the sources and the tests.
- `lint`: lints and formats the code, fixing what it can.
- `lint:check`: lints and checks the format without fixing.
- `build`: builds the package into `dist/`.
- `test:package`: builds the package and tests it as a consumer installs it.
- `docs:dev`: serves the documentation site and reloads it on changes.
- `docs:build`: builds the documentation site into `docs/.vitepress/dist/`.
- `docs:preview`: serves the built documentation site.
- `release`: releases the pending changesets, as [.changeset/README.md](.changeset/README.md#releasing) describes.

## Documentation

- [Agent instructions](AGENTS.md): rules for code, documentation, and checks that every change follows.
- [Architecture](contributing/architecture.md): how the package works and what to preserve when changing it, with a map of modules to topics.
- [Decisions](contributing/decisions.md): trade-offs between designs, to weigh before proposing another design.
- [Comparison with other projects](contributing/comparison.md): how other job queues handle the scenarios of kern-jobs.
- Conventions:
  - [Documentation](contributing/conventions/documentation.md): where to record knowledge, and how to write each kind of document.
    - [Architecture](contributing/conventions/documentation/architecture.md): how to describe the architecture.
    - [Decisions](contributing/conventions/documentation/decisions.md): how to write a decision.
    - [Comparison with other projects](contributing/conventions/documentation/comparison.md): how to write a record of another project.
    - [Backlog](contributing/conventions/documentation/backlog.md): how to keep the items of the backlog.
    - [User documentation](contributing/conventions/documentation/user-documentation.md): how to write `README.md` and the pages and examples of the site in `docs/`.
  - [Testing](contributing/conventions/testing.md): where to place tests, how to write them, and what they need to run.
  - [Supported versions](contributing/conventions/supported-versions.md): how to change the supported versions of PostgreSQL, database clients, Node.js, Bun, and TypeScript.
- Development:
  - [Benchmarks](contributing/development/benchmarks.md): how to write and run the benchmarks, and how to compare revisions by them.
  - [Publishing the documentation site](contributing/development/publishing-docs.md): when the site is published, and how to publish it between releases.
- [Backlog](backlog.md): work to do, ideas, and questions to research.
- [Changesets](.changeset/README.md): how to describe a user-visible change for its release.
