# Supported versions

The [compatibility rules](../architecture/compatibility.md#dependencies-and-supported-versions) tell which minimum a minor version may raise.

## PostgreSQL

- Support only PostgreSQL versions maintained by the PostgreSQL project, and state the minimum in [contributing/architecture/postgresql.md](../architecture/postgresql.md).
- Test the minimum and the newest supported major versions in the matrix of `.github/workflows/test.yml`.
- When the minimum becomes PostgreSQL 18, run the priority benchmarks of `src/worker/db/operations.bench.ts` on it, and if the plain peek still reads fewer buffers there, replace the recursive peek of `src/worker/db/claim.ts` by the plain form, as [the decision of claiming by levels](../decisions/claiming/priority-levels.md) describes.

## Database clients

- In the install section of [docs/getting-started.md](../../docs/getting-started.md), state the minimum versions of postgres.js and node-postgres required by the optional peer dependencies of kern-db.

## Runtimes

- Declare the minimum versions of Node.js and Bun in `engines` of `package.json` and in the install section of [docs/getting-started.md](../../docs/getting-started.md).
- Use only the APIs of the minimum Node.js version of `engines`, or check that the runtime has a newer one before calling it: tsdown builds for that version and lowers newer syntax but not newer APIs.
- Test on the versions of `mise.toml`, and on the minimum version of Node.js only the packed package, by the step of `.github/workflows/test.yml` that runs `mise exec node@<N> -- bun run test:package`: the other tests run on Bun.

## TypeScript

- State the minimum version of TypeScript for consumers in the install section of [docs/getting-started.md](../../docs/getting-started.md), and keep it in `devDependencies` as `typescript-6`, renamed after its major version: the package test type-checks its consumer with it and with the pinned `typescript`.
