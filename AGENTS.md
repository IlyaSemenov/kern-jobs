# kern-jobs Agent Guide

## Overview

kern-jobs is a PostgreSQL job queue for TypeScript.

Before changing the public API, package behavior, supported runtimes, or user documentation, read the pages of the user documentation in [docs/](docs/) that the change affects.

Before changing a module, read [contributing/architecture.md](contributing/architecture.md) and the files that its map lists for the module, and keep them in sync with the code.
Keep [contributing/architecture/](contributing/architecture.md) to the code as it is: record a contract in the file of its topic and unresolved design of the code in its Open questions; list a new file and name a new object of the schema, such as a table, view, or SQL function, in the map.
Before writing a SQL statement of the core, also read [Statements](contributing/architecture/drivers.md#statements).
In contributing/architecture/, state what users must do as a requirement of the contract, such as "must run in autocommit", rather than as a description of what users do.

Record a decision in [contributing/decisions/](contributing/decisions.md) when an alternative has a real advantage that the chosen design gives up, such as in simplicity, speed, or a stronger guarantee, or looks better than it measures, so that it would be proposed again; keep a choice without such an alternative in contributing/architecture/ as its contract with a reason of one clause.
Whenever you learn how another job queue handles a scenario of kern-jobs, such as from its issues, documentation, or sources, or while researching a design, record it in [contributing/comparison/](contributing/comparison.md).
Track work not done yet in [backlog/](backlog.md).
Follow the [conventions](CONTRIBUTING.md#documentation) for each of them.

Read the relevant convention before starting:

- [testing](contributing/conventions/testing.md) before writing, changing, or running tests or benchmarks;
- [user documentation](contributing/conventions/documentation/user-documentation.md) before changing `docs/` or `README.md`;
- [supported versions](contributing/conventions/supported-versions.md) before changing the supported versions of PostgreSQL, Node.js, Bun, or TypeScript.

Extend this guide only with stable, non-obvious conventions, architecture, contracts, workflows, and gotchas that most changes need; put those of one topic in the [document](CONTRIBUTING.md#documentation) of that topic.
Do not catalog files or restate information evident from their names and locations.

## Scope

- Keep production code in `src/`, and place tests as [contributing/conventions/testing.md](contributing/conventions/testing.md) describes.
- Name a directory of one concept in the singular, such as `parser/`, and a directory of like items in the plural, such as `rules/`.
- Keep the entry points limited to explicit public exports, divided as [contributing/architecture.md](contributing/architecture.md#entry-points) describes.
- Export from an entry every type that the inferred types of its public values reference, so that the declarations of a consumer module can name them; the package test emits such declarations.
- Treat `package.json` exports and supported runtimes as public contracts.

## Design

- With every change, look for refactorings that reduce the complexity of the code it touches, such as duplicated logic or a concept spread over several modules.
  Make those that ease the change, and propose the others in the final report, listed apart from its fixes.
- Give a domain rule or contract a function of its own at its first use, such as how a cache key is built or which values an option accepts, so that the next use finds it; give it a module of its own only when several modules use it.
  Do not extract code that only looks alike.
- Before adding a helper, search for an existing one that does the same.
- Prefer a change of kern-db or kern-migrations, in the [kern-orm](https://github.com/IlyaSemenov/kern-orm) repository, to a wrapper, workaround, or boilerplate in kern-jobs that fills a gap of their general contract, such as a check of what a value of kern-db is or raw SQL for what a helper of kern-migrations lacks; keep logic specific to the queue in kern-jobs.
  Propose such a change to the user as soon as you see it, with the API it adds and the code of kern-jobs it removes; keep a local workaround only until the change is released.

## Refactoring

- When moving or splitting code, move its tests to follow it.

## Documentation

- Update the affected pages of `docs/` together with a change to the public API or behavior.
- Write public documentation and JSDoc text for package users who do not know the implementation.
- When a change makes an existing statement false, fix that statement rather than add an explanation next to it.
- Add JSDoc to every exported declaration and to internal helpers whose contract, inputs, output, or failure behavior is not obvious.
- Add inline comments beside every non-obvious invariant, algorithmic choice, safety constraint, and intentionally limited behavior.
- Update nearby JSDoc and inline comments whenever the documented code changes, and remove comments that no longer apply.
- Do not narrate self-evident syntax or restate what a name already communicates.
- Describe a default only when readers need it to make a decision or avoid surprising behavior.
- Use One Sentence Per Line for connected prose, including JSDoc and code comments: do not wrap a sentence across lines.
- Start a source file with its header comment, separated from the code by a blank line, so that it stays first when imports are added or sorted.
- Keep semantically connected explanations as prose paragraphs, and use lists for separate assertions.
- Link a file of another repository by a tag or a commit, such as of the version you checked, never by a branch such as `main`, whose file changes.

## Changesets

- Add changesets as [.changeset/README.md](.changeset/README.md) describes.

## Tests

- Tests need PostgreSQL: set `DATABASE_URL` in `.env.test.local`, copied from `.env.test.local.example`.
- Reproduce a defect with a deterministic test before fixing it, including one that the randomized test `src/worker/fuzz.test.ts` finds.

## Checks

- Run the checks on the database of `.env.test.local` only; CI runs the tests on the other supported versions of PostgreSQL.
- Run the `types` script when public types or TypeScript configuration change.
- Run the `test` script when behavior changes.
- Run `src/worker/fuzz.test.ts` with several values of `FUZZ_SEED` only when a change touches the behavior of claiming, settlement, leases, the reaper, or stopping, not for a refactor that keeps their SQL and logic.
- Run the `test:package` script when package exports, declarations, the build configuration, or supported runtimes change; it builds the package first.
- Run the `docs:build` script when site pages or the VitePress configuration change.
- Run `bun dedupe` after changing dependencies: the test workflow fails when `bun.lock` has duplicate versions.
