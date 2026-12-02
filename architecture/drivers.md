# Drivers

The worker talks to PostgreSQL through a driver of kern-db, which kern-jobs gives through the database entry points of kern-orm: `postgresJsDriver` of `kern-jobs/drivers/postgres-js` over a postgres.js 4 client or `nodePostgresDriver` of `kern-jobs/drivers/node-postgres` over a node-postgres 8 pool ([decision](../decisions/drivers/kern-db-drivers.md)).
[`migrateJobs`](migrations.md#migratejobs) takes such a driver too.
Enqueues of the public API run instead on the client of the application ([Producer](producer.md#client)).

`drivers/postgres-js.ts` and `drivers/node-postgres.ts` only re-export the drivers of kern-db.
`kern-jobs/worker` exports the type `Driver` of kern-db, so that an application names it without depending on kern-db.

`checkDriver` of `worker/driver.ts` throws `TypeError` for a value that `isDriver` of kern-db rejects, such as a client passed instead of its driver.

## Contract

kern-db keeps the [contract of its drivers](https://github.com/IlyaSemenov/kern-orm/blob/kern-db%400.4.0/architecture/drivers.md) and its tests, and the worker relies on it:

- A driver executes a statement in autocommit on any connection of its pool, or reserves a connection, which runs its statements one at a time in the order of calls, until it is released.
- It sends every parameter as text without a declared type and returns every value as text, so that the SQL alone decides the types, whatever parsers or serializers the client is configured with ([decision](../decisions/drivers/text-values.md)).
- A statement that PostgreSQL rejected throws `QueryError` with its SQLSTATE and constraint, and its connection stays usable; any other failure throws `ConnectionError`, after which the connection may be lost or in an unknown transaction state.
- A driver returns a released connection to the pool only when it is idle and usable, and closes it otherwise, such as one left in a transaction or lost.
- A connection lost inside a transaction rejects every later statement, so no statement of the transaction runs outside it on a new connection.
- The driver of postgres.js rejects a client that transforms column names or rows, since the core reads the columns of a result by their names.

## Statements

`kern-jobs/worker` loads kern-orm, and each worker binds the ORM schema of `worker/db/db.ts` to its database in the configured PostgreSQL schema at startup.
The schema has layers, each of which imports only the layers before it:

- the building blocks of tables: `declareTable` of `worker/db/base.ts`, whose camelCase keys map to snake_case PostgreSQL columns with `toSnakeCase`, and the column types of `worker/db/types.ts`, those of kern-orm and its own, which modules import as `t` from it rather than from `kern-orm/types`;
- `worker/db/tables/` declares one table per module;
- `worker/db/db.ts` assembles the tables and the claim sequence into the schema;
- the other modules use the schema and the tables.

The job table declares every column, and its types read `bigint` columns as their text, so that IDs keep their precision; timestamps by `epochMilliseconds` of `worker/db/types.ts`, derived from `timestamptzPortable` of kern-orm, as milliseconds since the epoch, truncated, so that reading them depends neither on the client nor on `DateStyle` and `TimeZone`, which the pool of the application may set; and SQL NULL of the payload as `undefined`, apart from JSON `null`, which a handler gets as `null`.
Simple worker statements use typed table queries on the database of the worker, such as complete, the row locks and deletes of fail and requeue, and the registration, lock, and advance of the cursor of a schedule ([decision](../decisions/drivers/worker-orm.md)).
Operations that depend on the shape of a statement, including the locks and index scans of a claim, the terminal failure that inserts its failure job, the return to pending, and an enqueue, use hand-written SQL, which in fail, requeue, and the check of a schedule runs in the same transaction as their typed queries.
Producer statements use SQL that the application client can execute directly.

Hand-written statements that only the worker runs are templates of `$queryOn` of the worker `Db` on the executor of the operation, such as the pool or the session of the heartbeat, or of `$query` in a transaction of the `Db`, and decode the result columns that `select` names by their types ([decision](../decisions/drivers/worker-templates.md)).
A statement that also runs on the executor of an application, such as an enqueue, is SQL text that runs through `queryValues` of `sql/statement.ts`, which returns the rows as arrays of values, since the client of the application may rename the columns ([Producer](producer.md#executor)).

- A worker template interpolates its values as parameters, and gives `param` with its type to a value whose place in the statement does not tell its type, such as JSON, an array, or an operand of `IS NULL`; it interpolates the time of the statement as `nowSql` of `worker/db/sql.ts`, once per statement, which binds one parameter wherever the statement reads it.
- SQL text casts each parameter from text, as `$n::text::int`, since statements that run on connections of the application, such as an enqueue, meet clients that serialize a parameter by the type that PostgreSQL describes: postgres.js turns the string `"true"` of a `boolean` parameter into false and encodes a JSON string for `jsonb` again.
- Hand-written SQL names the job table and its claim sequence qualified by their PostgreSQL schema ([Data model](data-model.md)): SQL text by `JobTable` of `sql/job-table.ts`, and a worker template by the ORM schema `schema` of `worker/db/db.ts`, such as `${schema.job}` and `${schema.claimSeq.nextval()}`, which the `Db` of the template names in its PostgreSQL schema.
- A hand-written statement names the job table under an alias by `aliasOf` of kern-orm, such as `${j}` of `aliasOf(job, "j")`, and returns the columns of its rows through `columnsOf` of that alias with the keys of the columns that its callers read, such as `claimedJobColumns` of a claim: the template interpolates them, and `select` takes them as a field, which decodes their record.
- A worker template names each column of the job table by the key of the table, so that the types check it: a column of a row as the property of its alias, such as `${claimed.runAt}`, a target of `SET` and a column of the list of `INSERT` by `columnNameOf` of kern-orm, and a column of the rows of a common table expression that a function of SQL takes, such as the failed rows that `insertFailureJobsSql` of `worker/db/failure.ts` reads, as the property of `rowsOf` of rows of `declareRows` of `worker/db/base.ts`; a column of other rows of the statement, such as of `q` of a claim, is written as text.
- A fragment of a worker template is built with `sql`, `param`, `identifier`, and `unsafeSql` of `kern-orm`, whose expressions take the columns of an alias, and a function takes a part of SQL as `SqlPart`.
- Each statement that kern-jobs writes starts with its label in a comment, `/* kern-jobs:<area>:<statement> */`, whose area can be composite, such as `transfer:graphile-worker`: SQL text through `labelSql`, and a worker template and a typed query through `comment` with `toStatementLabel`, both of `sql/statement.ts`, whose `StatementOperation` lists the names, none of which is a prefix of another.
  Statements of kern-db and kern-migrations, such as `BEGIN`, the settings of a transaction, advisory locks, and migrations, carry none.
  A test finds a statement of kern-jobs by its label, followed by its hand-written SQL where it must tell the statement of its schema from those of others, and never by SQL that kern-orm generates.
- The check of a schedule reads its cursor and the time of the check by `epochMilliseconds`, whose truncation of microseconds loses nothing of the cursor, which the worker writes in whole minutes.

## Connections of the worker

- Claims, complete, and the reaper run single statements on the pool.
- The check of the schema at the start of the worker runs its statements on the pool ([Migrations](migrations.md#check-of-a-worker)).
- Fail and requeue run in a transaction of a `Database` of kern-db that the worker creates over its driver, which reserves a connection from `BEGIN` to the end of the transaction, so a statement of another handler never runs inside it ([decision](../decisions/drivers/transaction-connection.md)).
  Scheduled enqueues start independent transactions in the same database; no application code runs transactions in it, so such a transaction never nests in another one, and the worker never closes it, since that would close the driver.
  The function of the scopes of a schedule, which is code of the application, runs between the two transactions of its check, while the check holds no connection ([Schedules](schedules.md#check)).
- Fail and requeue start their transaction at `READ COMMITTED`, whatever the default isolation of the connection.
- Heartbeats run in a session that the worker opens with `openSession` of its `Database`, which reserves a connection for the life of the worker from the pool of its driver, which therefore needs at least two connections, and one more for each other worker on it ([Worker](worker.md#accepted-limitations)); the runtime can take the connection from another pool, which tests use to break it alone.
  [Leases](leases.md#heartbeat) describes why they need a connection of their own.
  A heartbeat that PostgreSQL rejected keeps the session, and after a connection error, the worker closes it and opens another one.
  The session holds the lock of the worker id, which kern-db releases before it returns the connection to the pool ([Leases](leases.md#jobs-of-an-ended-worker)).
- A worker of an installation whose jobs notify subscribes to their channel by `listen` of its driver, which keeps one listening connection outside its pool for the subscriptions of all its workers, opens it for the first of them, closes it after the last, and reconnects it by itself ([Notifications](notifications.md#subscription-of-a-worker)).
  The worker closes its subscription when it stops, and never the driver.
  A driver whose `listen` throws `ListenNotSupportedError`, such as a custom one, of postgres.js over a client of another copy of postgres.js, or of node-postgres over a pool with `verify`, leaves the worker to its poll.
- The worker cancels no statement: the drivers of kern-db cannot, so a statement in flight when `stop` gives up ends in the background, bounded only by the timeouts of the client and the server ([Worker](worker.md#stopping)).
- The worker waits for the release of a connection, which a driver may finish asynchronously, and a failed release does not change the outcome of the statements on the connection: fail and requeue still return their outcome or throw their error, and the worker reports the failure as `release-error`.

A settlement whose operation lost its connection has an unknown outcome when [`isOutcomeUnknown`](https://github.com/IlyaSemenov/kern-orm/blob/kern-db%400.4.0/architecture/transactions.md#connection-failures) of kern-db says so, such as a fail or requeue transaction that lost it at `COMMIT` or a complete statement on the pool that was sent; the worker retries it either way ([Worker](worker.md#settlement)).

## Accepted limitations

- node-postgres gives the severity of an error only in the language of the server, so with translated messages, an error that ends the session with a code that a statement also gets, such as `40001` of a conflict with recovery on a replica, throws `QueryError`: the worker keeps the connection, and its next statement on it fails with `ConnectionError`.

## Open questions

- The single statements of the worker run at the default isolation of the connections of the pool.
