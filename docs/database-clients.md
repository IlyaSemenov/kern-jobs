# Database Clients and Transactions

kern-jobs connects through the database client of your application in two ways:

- `createJobs` enqueues through the client itself, so that an enqueue joins the transaction that writes the data of the job.
  Pass it your client or the client of a transaction.
  You can also pass a function that returns the client of the current transaction: `createJobs` calls it each time it runs a statement.
- The worker and `migrateJobs` take a driver that wraps the client: `postgresJsDriver` of `kern-jobs/drivers/postgres-js`, or `nodePostgresDriver` of `kern-jobs/drivers/node-postgres`.
  Check the [supported client versions](./getting-started#install).
  The worker always runs outside the transactions of your application.
  `migrateJobs` on a driver runs outside them too, but with [kern-orm or kern-db](#kern-orm-and-kern-db) or [Orchid ORM](#orchid-orm), it can run in the current transaction instead.

Enqueue, retry, and delete jobs in transactions at `READ COMMITTED`, the default isolation level of PostgreSQL.

kern-jobs never closes your client: close it yourself when your application stops, or in `close` of [`stopOnSignals`](./workers/stopping) in a worker.

## postgres.js

Pass your `sql` to `createJobs`:

```ts [src/jobs.ts]
import { createJobs } from "kern-jobs"
import postgres from "postgres"

export const sql = postgres(process.env.DATABASE_URL!)

export const jobs = createJobs(sql)
```

Start the worker on `postgresJsDriver(sql)`:

```ts [src/worker/start.ts]
import { postgresJsDriver } from "kern-jobs/drivers/postgres-js"
import { startWorker } from "kern-jobs/worker"

import { sql } from "../jobs"
import { manifest } from "./manifest"

const worker = startWorker(postgresJsDriver(sql), { manifest })
```

## node-postgres

Pass your `pg.Pool` to `createJobs`:

```ts [src/jobs.ts]
import { createJobs } from "kern-jobs"
import pg from "pg"

export const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL })

export const jobs = createJobs(pool)
```

Start the worker on `nodePostgresDriver(pool)`:

```ts [src/worker/start.ts]
import { nodePostgresDriver } from "kern-jobs/drivers/node-postgres"
import { startWorker } from "kern-jobs/worker"

import { pool } from "../jobs"
import { manifest } from "./manifest"

const worker = startWorker(nodePostgresDriver(pool), { manifest })
```

## kern-orm and kern-db

Pass your `db` to `createJobs`:

```ts [src/jobs.ts]
import { createJobs } from "kern-jobs"

import { db } from "./db"

export const jobs = createJobs(db)
```

An enqueue in `db.$transaction` then joins the transaction:

```ts
await db.$transaction(async () => {
  const userId = await db.user.insert({ email }).get("id")
  await jobs.enqueue(sendWelcomeEmailTask, { userId })
})
```

Without the ORM, pass your `database`, and enqueue in `database.transaction`.

kern-jobs keeps its tables in its own schema, `kern_jobs`, whatever the schema of `db`.

Pass your `db` or `database` to `migrateJobs` as well, and it creates the schema in the current transaction, such as a test transaction that rolls it back:

```ts
await migrateJobs(db)
```

Start the worker on the driver of your database, which shares its pool:

```ts [src/db.ts]
import { bindSchema, createDatabase } from "kern-orm"
import { postgresJsDriver } from "kern-orm/db/postgres-js"
import postgres from "postgres"

import { schema } from "./schema"

export const driver = postgresJsDriver(postgres(process.env.DATABASE_URL!))

export const database = createDatabase({ driver })

export const db = bindSchema(schema, database)
```

```ts [src/worker/start.ts]
import { startWorker, stopOnSignals } from "kern-jobs/worker"

import { database, driver } from "../db"
import { manifest } from "./manifest"

const worker = startWorker(driver, { manifest })

stopOnSignals(worker, { close: () => database.close() })
```

## Orchid ORM

Return the adapter of the current transaction, `db.$getAdapter()`:

```ts
import { createJobs } from "kern-jobs"

import { db } from "./db"

export const jobs = createJobs(() => db.$getAdapter())
```

An enqueue in `db.$transaction` then joins the transaction:

```ts
await db.$transaction(async () => {
  const userId = await db.user.get("id").create({ email })
  await jobs.enqueue(sendWelcomeEmailTask, { userId })
})
```

To create the schema in the current transaction of `db`, such as a test transaction that rolls it back, pass a callback that runs `migrateJobs` to `runInOrchidTransaction` of `@kern-orm/orchid-interop`:

```ts
import { runInOrchidTransaction } from "@kern-orm/orchid-interop"
import { migrateJobs } from "kern-jobs/migrations"

await db.$transaction(() => runInOrchidTransaction(db, database => migrateJobs(database)))
```

`runInOrchidTransaction` runs the callback in the innermost transaction of `db` that is running, also a nested or a test transaction of Orchid, so the schema commits or rolls back with it.
Use it with Orchid on postgres.js, in a transaction of Orchid.
Outside your transactions, such as at a deploy, run `migrateJobs` on the driver of the worker, as [Create the schema](./getting-started#create-the-schema) shows.

## Transactions without an ORM

To enqueue in a transaction of postgres.js, pass `createJobs` the client of the transaction:

```ts
await sql.begin(async tx => {
  const [user] = await tx`insert into users (email) values (${email}) returning id`
  await createJobs(tx).enqueue(sendWelcomeEmailTask, { userId: user.id })
})
```

Workers see the enqueue when the transaction commits, and a rollback undoes it.
With node-postgres, pass the `pg.PoolClient` that runs the transaction.

To share one jobs API across your application, such as `jobs` of `src/jobs.ts`, keep the client of the current transaction in an `AsyncLocalStorage`, and pass a function that returns it:

```ts
import { AsyncLocalStorage } from "node:async_hooks"

const transactionSql = new AsyncLocalStorage<postgres.TransactionSql>()

export const jobs = createJobs(() => transactionSql.getStore() ?? sql)

await sql.begin(tx =>
  transactionSql.run(tx, async () => {
    const [user] = await tx`insert into users (email) values (${email}) returning id`
    await jobs.enqueue(sendWelcomeEmailTask, { userId: user.id })
  }),
)
```

With node-postgres, keep the `pg.PoolClient` of the transaction instead, and return `transactionClient.getStore() ?? pool`.

## Other clients

Pass an object with a `query` function that runs the SQL text with its parameters `$1`, `$2`, … and resolves to the rows of the result as `rows`, each an object or an array of the values:

```ts
export const jobs = createJobs({ query: (text, values) => client.query(text, values) })
```

If the client itself is callable and has a `query` method, pass it directly to `createJobs`.
To enqueue in the current transaction, pass a function such as `() => getCurrentClient()`.

The client may rename columns, such as with `postgres.camel`, and parse values of any type but `text` as it likes; keep `text` values as the database returns them.

## Connections of a worker

Give the client of a worker at least two connections: the worker keeps one of them while it runs, and takes the others for a moment to take jobs and to record their outcomes.
With one connection, the worker never becomes [ready](./operations/monitoring#check-the-health-of-a-worker) and takes no jobs.
The worker can share the client with the rest of your application, such as with the handlers and with `createJobs`; give the client a connection for each of the [handlers that run at once](./workers/#run-several-jobs-at-once) and query the database through it, besides the two of the worker.

With the [notifications](./workers/polling#notifications) on, each driver whose workers listen also keeps one connection for them, beside the pool of its client, so create one driver for the workers of a client.
A driver over a node-postgres pool with `verify`, or over a client of another copy of the `postgres` package than the one that the driver imports, cannot listen: its workers start without listening, and without an error, and find new jobs by their other checks, such as the poll.

Connect the worker to PostgreSQL directly or through a pooler in session mode.
Do not use a pooler in transaction mode, such as PgBouncer with `pool_mode = transaction`: it would share the lock of the worker [`id`](./workers/leases#return-the-jobs-of-a-restarted-worker-at-once) with other clients.
