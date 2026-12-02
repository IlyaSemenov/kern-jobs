// The notification triggers of the job table, `job_notify_insert` and `job_notify_update`: enabled, a write that makes a job claimable sooner sends one notification of its transaction with the schema as its payload, and any other write sends none; disabled, no write sends one, so a transaction that enqueued can be prepared for a two-phase commit.

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test"

import { identifier } from "kern-orm/db"

import { migrateJobs } from "../migration/migrate"
import { deletePendingJobs } from "../producer/administration"
import { startTemporaryCluster, type TemporaryCluster } from "../test-harness/cluster"
import { createTestSchema, type TestSchema } from "../test-harness/database"
import { type NotificationRecord, recordNotifications } from "../test-harness/notifications"
import { claimPlain } from "../worker/db/claim"
import { schema } from "../worker/db/db"
import { heartbeat, reap } from "../worker/db/lease"
import { complete, fail, requeue } from "../worker/db/settlement"
import * as t from "../worker/db/types"

import { enqueue, enqueueItems, enqueueMany } from "./enqueue"

describe("writes", () => {
  let testSchema: TestSchema
  let notifications: NotificationRecord
  beforeEach(async () => {
    testSchema = await createTestSchema()
    notifications = await recordNotifications(testSchema)
  })
  afterEach(async () => {
    notifications.close()
    await testSchema.dispose()
  })

  /** Turns the notifications of the test schema on. */
  const enableNotifications = () =>
    migrateJobs(testSchema.driver, { schemaName: testSchema.name, notifications: true })

  /** Enqueues a job of task `t` in the test schema. */
  const add = (o: Omit<Parameters<typeof enqueue>[2], "task"> = {}) =>
    enqueue(testSchema.conn, testSchema.table, { task: "t", ...o })

  /** Claims the ready jobs of task `t` without a queue, at most 10, for a worker with a lease of 60 seconds. */
  const claim = () =>
    claimPlain(testSchema.conn.query, {
      level: 0,
      worker: "w",
      tasks: ["t"],
      defaultLease: 60,
      limit: 10,
    })

  /** Runs the steps in their order, and returns the number of notifications of the schema that each sent, by its name. */
  async function countEach(
    steps: Record<string, () => PromiseLike<unknown>>,
  ): Promise<Record<string, number>> {
    const counts: Record<string, number> = {}
    for (const [name, step] of Object.entries(steps)) {
      await step()
      counts[name] = await notifications.count()
    }
    return counts
  }

  test("a write that adds a pending job, returns a job to pending, moves it earlier, or changes its queue sends one notification of its schema", async () => {
    await enableNotifications()
    const { conn, table, db } = testSchema
    const functions = identifier(testSchema.name)
    const counts = await countEach({
      "an enqueue": () => add(),
      "an enqueue of many jobs": () =>
        enqueueMany(conn, table, { task: "t", jobs: [{}, {}, { delay: 3600 }] }),
      "an enqueue of items": () =>
        enqueueItems(conn, table, { task: "t", key: "batch", payload: [1, 2], maxItems: 5 }),
      "the SQL function enqueue": () => conn.query`select from ${functions}.enqueue(task => 'sql')`,
      "the SQL function enqueue for each row of a query": () =>
        conn.query`select from generate_series(1, 3) n, ${functions}.enqueue(task => 'sql', payload => to_jsonb(n))`,
      "a transaction of two enqueues": async () => {
        await conn.query`begin`
        await add()
        await add({ queue: "q" })
        await conn.query`commit`
      },
      "a replace that moves the run time earlier": async () => {
        await add({ key: "k", delay: 3600 })
        await notifications.count()
        await add({ key: "k", delay: 0 })
      },
      "a change of the queue": () =>
        conn.query`update ${schema.job} set queue = 'other' where queue = 'q'`,
    })
    expect(counts).toEqual(Object.fromEntries(Object.keys(counts).map(name => [name, 1])))

    // Returns to pending of claimed jobs: a retry, a requeue, the reaper, and the SQL function retry of a failed job.
    await conn.query`delete from ${schema.job}`
    for (let i = 0; i < 4; i++) await add({ maxAttempts: i === 3 ? 1 : 3 })
    const [retried, requeued, expired, failed] = await claim()
    await fail(db, failed!, { error: "e", backoff: 0 })
    await notifications.count()
    const returns = await countEach({
      "a fail that retries": () => fail(db, retried!, { error: "e", backoff: 3600 }),
      "a requeue": () => requeue(db, requeued!),
      "a reap of an expired lease": async () => {
        await conn.query`update ${schema.job} set lease_until = now() - interval '1 second' where id = ${expired!.id}`
        await reap(conn.query)
      },
      "the SQL function retry": () =>
        conn.query`select from ${functions}.retry(${failed!.id}::bigint)`,
    })
    expect(returns).toEqual(Object.fromEntries(Object.keys(returns).map(name => [name, 1])))
  })

  test("a claim, a heartbeat, a complete, a terminal failure, a merge that keeps or postpones the job, a delete, and a rollback send no notification", async () => {
    await enableNotifications()
    const { conn, table, db } = testSchema
    await add()
    await add({ maxAttempts: 1 })
    await add({ key: "k" })
    await notifications.count()
    let claims: Awaited<ReturnType<typeof claim>> = []
    const counts = await countEach({
      "a claim": async () => {
        claims = await claim()
      },
      "a heartbeat": () =>
        heartbeat(conn.query, { claims: claims.map(c => ({ ...c, lease: 60 })) }),
      "a complete": () => complete(db, claims[0]!),
      "a terminal failure": () => fail(db, claims[1]!, { error: "e", backoff: 0 }),
      // The count after the insert takes its notification, so that the count of the step covers only the merge.
      "an enqueue that keeps the pending job of its key": async () => {
        await add({ key: "kept" })
        await notifications.count()
        await add({ key: "kept", mode: "keep" })
      },
      "a replace that moves the run time later": () => add({ key: "kept", delay: 3600 }),
      "a delete of pending jobs": () => deletePendingJobs(conn, table, { task: "t" }),
      "an enqueue that rolls back": async () => {
        await conn.query`begin`
        await add()
        await conn.query`rollback`
      },
      "an enqueue of a savepoint that rolls back": async () => {
        await conn.query`begin`
        await conn.query`savepoint s`
        await add()
        await conn.query`rollback to savepoint s`
        await conn.query`commit`
      },
    })
    expect(counts).toEqual(Object.fromEntries(Object.keys(counts).map(name => [name, 0])))
  })

  test("in a schema that has the notifications off, no write sends a notification", async () => {
    const counts = await countEach({
      "an enqueue": () => add(),
      "a return to pending": async () => {
        const [claimed] = await claim()
        await fail(testSchema.db, claimed!, { error: "e", backoff: 0 })
      },
    })
    expect(counts).toEqual({ "an enqueue": 0, "a return to pending": 0 })
  })
})

describe("two-phase commit", () => {
  // The test database may not allow prepared transactions.
  let cluster: TemporaryCluster
  beforeAll(() => {
    cluster = startTemporaryCluster(54330, { max_prepared_transactions: 2 })
  })
  afterAll(() => {
    // The cluster is missing when it failed to start.
    cluster?.stop()
  })

  test("a transaction that enqueued can be prepared and committed after the notifications were turned off, and cannot be prepared while they are on", async () => {
    const prepared = await createTestSchema(cluster.url)
    try {
      const setNotifications = (notifications: boolean) =>
        migrateJobs(prepared.driver, { schemaName: prepared.name, notifications })
      const ids = () => prepared.conn.query`select id from ${schema.job}`.pluck(t.bigintText)
      const producer = await prepared.connect()
      await setNotifications(true)
      await setNotifications(false)
      await producer.query`begin`
      const job = await enqueue(producer, prepared.table, { task: "t" })
      await producer.query`prepare transaction 'off'`
      await producer.query`commit prepared 'off'`
      expect(await ids()).toEqual([job.id])

      await setNotifications(true)
      await producer.query`begin`
      await enqueue(producer, prepared.table, { task: "t" })
      // PostgreSQL ends the transaction that it refuses to prepare.
      const preparing = (async () => {
        await producer.query`prepare transaction 'on'`
      })()
      await expect(preparing).rejects.toThrow(/NOTIFY/)
      expect(await ids()).toEqual([job.id])
    } finally {
      // A prepared transaction outlives its session and holds its locks, which would block the drop of the schema.
      const left = await prepared.conn.query`select gid from pg_prepared_xacts`.pluck(t.text)
      for (const gid of left) await prepared.conn.executeScript(`rollback prepared '${gid}'`)
      await prepared.dispose()
    }
  })
})
