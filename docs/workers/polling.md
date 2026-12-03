# Polling and Notifications

By default, an idle worker checks for new jobs every second, so a new job starts within about a second after its enqueue commits.
When one of its handlers finishes, a busy worker takes the next job without waiting for the poll.

## Poll interval

To check more or less often, pass `pollInterval` in seconds to `startWorker`:

```ts
const worker = startWorker(driver, { manifest, pollInterval: 5 })
```

A longer interval sends fewer queries to the database, and new jobs wait longer.

A job [delayed](../tasks/enqueue#delays) by more than the interval, or a [retry](./retries), starts at its run time, unless many jobs of other tasks are due before it or at the same time.
A job delayed by less can start up to the interval after its run time.

## Notifications

To have idle workers start a job as soon as its enqueue commits and query the database less often, turn on notifications where you call `migrateJobs`:

```ts [src/migrate.ts]
await migrateJobs(postgresJsDriver(sql), { notifications: true })
```

This covers jobs that `createJobs` and the [SQL functions](../tasks/enqueue#enqueueing-from-sql) enqueue, from any service that writes to the schema.
A job delayed by less than the poll interval then also starts at its run time.

Without `pollInterval`, a worker that listens for notifications checks for jobs every 30 seconds rather than every second.

The workers need no option: each checks at its start whether the schema has notifications on, and listens if its [driver can](../database-clients#connections-of-a-worker).

### Jobs that wait for the poll

These jobs can still wait for the poll with notifications on:

- A job enqueued while the worker has lost its listening connection.
  The worker reports the loss to [`onError`](../operations/monitoring#report-errors) with the source `listen`, and from then on finds such jobs within about a second.
- The next job of a [queue](../tasks/queues) when the worker that finished the previous one does not take it, such as a worker that is stopping.
  Another idle worker that runs its task starts it within about a second after the previous one ends.
- A delayed job or a retry when many jobs of other tasks are due before it or at the same time.
  It can start up to 30 seconds after its run time.

These times are for workers without `pollInterval`.
With `pollInterval`, each of these jobs can wait up to that interval instead, so choose it by how long they may wait.

### Turn notifications on or off

Pass the same `notifications` value in every call to `migrateJobs` for the schema, including calls from other services and scripts.
A call without it turns the notifications off.

To change the setting:

1. Run `migrateJobs` with the new value as the database role that owns the table `job`.
   The change waits for the writes to the table in progress, and blocks new ones until its transaction ends, as a migration does.
2. After the transaction commits, restart the workers.
   You can restart them one at a time.
   A worker keeps the setting it saw at its start until it restarts.
   Until then, after you turn the notifications off, a worker without `pollInterval` can take up to 30 seconds to start a new job.

Change the setting in one deploy at a time: calls that run at once with different values can leave either value in effect.

### Costs

- Each driver that listens for notifications uses one PostgreSQL connection outside the pool of its client.
  Workers that share a driver, such as `postgresJsDriver(sql)` passed to each of them, share that connection.
- At moderate enqueue rates, notifications make little difference to commit times.
  PostgreSQL commits the transactions that send notifications one at a time across the server, and with the default durability settings, each such commit waits for the transaction log to reach the disk before the next one can commit.
  Under sustained load, many producers together may therefore complete only about as many commits a second as one producer on the same disk.
  An enqueue of many jobs can also take slightly longer.
- PostgreSQL rejects `PREPARE TRANSACTION` in a transaction that sent a notification, such as by adding a job.
- Workers receive notifications for all the tasks of their schema.
  A steady stream of jobs of other tasks can cause up to 20 extra checks a second on each idle worker, in addition to its regular polls.

### Requirements

- Grant `EXECUTE` on `pg_notify` to the database role that enqueues jobs.
- Connect the workers to PostgreSQL directly or through a pooler in session mode, as the other [connections of a worker](../database-clients#connections-of-a-worker).
- Do not send notifications of your own on the channel `kern_jobs`.
- Keep transactions short on any PostgreSQL connection that listens for notifications, also on another channel.
  If the notification queue fills up, a transaction that sends a notification fails at its commit, and its application writes are rolled back.
