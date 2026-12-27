# kern-jobs Agent Guide

## Overview

kern-jobs is a PostgreSQL job queue for TypeScript.

Before changing the public API, package behavior, supported runtimes, or user documentation, read the pages of the user documentation in [docs/](docs/) that the change affects.

Before changing a module, read [contributing/architecture.md](contributing/architecture.md) and the topics that its map lists for the module, and keep them in sync with the code, as the [architecture conventions](contributing/conventions/documentation/architecture.md) describe.
Before writing a SQL statement of the core, also read [Statements](contributing/architecture/drivers.md#statements).

Before starting a task, find the documents that cover it in the [project documentation](CONTRIBUTING.md#documentation) and read them.

## Scope

- Keep production code in `src/`, and place tests as [contributing/conventions/testing.md](contributing/conventions/testing.md) describes.
- Keep the entry points limited to explicit public exports, divided as [contributing/architecture.md](contributing/architecture.md#entry-points) describes.
- Export from an entry every type that the inferred types of its public values reference, so that the declarations of a consumer module can name them; the package test emits such declarations.
- Treat `package.json` exports and supported runtimes as public contracts.
- Change the public API, the schema, and the data and protocols that concurrently running versions share only by the [compatibility rules](contributing/architecture/compatibility.md).
- Name a directory of one concept in the singular, such as `parser/`, and a directory of like items in the plural, such as `rules/`.

## Design

- With every change, look for refactorings that reduce the complexity of the code it touches, such as duplicated logic or a concept spread over several modules.
  Make those that ease the change, and propose the others in the final report, listed apart from its fixes.
- Before adding a helper, search for an existing one that does the same.
- Give a domain rule or contract a function of its own at its first use, such as how a cache key is built or which values an option accepts, so that the next use finds it; move such a function to a module of its own when several modules use it.
  Do not extract code that only looks alike.
- Split a module when it holds several distinct concepts that read better apart.
- Check a call or a value that types reject against an interface whose only property is named after the reason, such as `NotAKey`, rather than against `never`, so that the error tells the reason.
  Give the property the details that users need to fix the call, such as the accepted keys, or `never` when there are none.
- Do not reshape existing code for an item of the backlog before its work starts.
  When a change introduces a concept that an item of the backlog will extend, such as an option set or an event type, name and shape it for that item too.
- Prefer a change of kern-db or kern-migrations, in the [kern-orm](https://github.com/IlyaSemenov/kern-orm) repository, to a wrapper, workaround, or boilerplate in kern-jobs that fills a gap of their general contract, such as a check of what a value of kern-db is or raw SQL for what a helper of kern-migrations lacks; keep logic specific to the queue in kern-jobs.
  Propose such a change to the user as soon as you see it, with the API it adds and the code of kern-jobs it removes; keep a local workaround only until the change is released.

## Refactoring

- When moving or splitting code, move its tests to follow it.

## Tests

- Before writing, changing, or running tests, read the [testing conventions](contributing/conventions/testing.md).
- Tests need PostgreSQL, as [Setup](CONTRIBUTING.md#setup) describes.

## Documentation

- Update the affected site pages together with a change to the public API or behavior, as the [user documentation conventions](contributing/conventions/documentation/user-documentation.md) describe.
- When a change makes a statement in a document false or produces knowledge that would change what its reader decides, update the document that owns it, as the [documentation conventions](contributing/conventions/documentation.md) describe.
  Fix a false statement rather than add an explanation next to it.
- Mention a rejected alternative only as a one-clause reason or in a [decision](contributing/conventions/documentation.md#decisions).
- Before changing a design that a decision records, read the decision and update it in the same change.
- Whenever you learn how another job queue handles a scenario of kern-jobs, such as from its issues, documentation, or sources, or while researching a design, record it in [contributing/comparison/](contributing/comparison.md) as the [comparison conventions](contributing/conventions/documentation/comparison.md) describe.
- Record deferred work as a [backlog item](contributing/conventions/documentation/backlog.md); when the [backlog](backlog.md) has an item for the task, update the item in the same change.
- Add JSDoc to every exported declaration and to internal helpers whose contract, inputs, output, or failure behavior is not obvious.
- Add inline comments beside every non-obvious invariant, algorithmic choice, safety constraint, and intentionally limited behavior.
- Update nearby JSDoc and inline comments whenever the documented code changes, and remove comments that no longer apply.
- Write public documentation and JSDoc text for package users who do not know the implementation.
- Do not narrate self-evident syntax or restate what a name already communicates.
- Describe a default only when readers need it to make a decision or avoid surprising behavior.
- Use One Sentence Per Line for connected prose, including JSDoc and code comments: do not wrap a sentence across lines.
- Start a source file with its header comment, separated from the code by a blank line, so that it stays first when imports are added or sorted.
- Keep semantically connected explanations as prose paragraphs, and use lists for separate assertions.
- Link a file of another repository by a tag or a commit, such as of the version you checked, never by a branch such as `main`, whose file changes.
  Link the description of a library as a whole, such as its README, without a version.

## Changesets

- Add changesets as [.changeset/README.md](.changeset/README.md) describes.
- Do not start a commit subject with `Release `: the test workflow skips such commits as release commits.

## Checks

- Run the checks on the database of `.env.test.local` only; CI runs the tests on the other supported versions of PostgreSQL.
- Run the `types` script when public types or TypeScript configuration change.
- Run the `test` script when behavior changes.
- Run `src/worker/fuzz.test.ts` with several values of `FUZZ_SEED` only when a change touches the behavior of claiming, settlement, leases, the reaper, or stopping, not for a refactor that keeps their SQL and logic.
- Run the `test:package` script when package exports, declarations, the build configuration, or supported versions change; it builds the package first.
- Run the `docs:build` script when site pages or the VitePress configuration change.
- Run `bun dedupe` after changing dependencies: the test workflow fails when `bun.lock` has duplicate versions.
