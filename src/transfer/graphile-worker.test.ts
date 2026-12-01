// Transfers of the pending jobs of Graphile Worker into kern-jobs, on schemas that the migrations of Graphile Worker 0.16 and 0.18 create, with schema revisions 18 and 20.

import { afterEach, beforeEach, describe, expect, test } from "bun:test"

import { runMigrations as runMigrations018 } from "graphile-worker"
import { runMigrations as runMigrations016 } from "graphile-worker-0.16"
import { createDatabase, type Database, type Driver, identifier, queryOn } from "kern-orm/db"
import { getBackendPid, waitForLock, waitForLockedStatement } from "kern-orm/testing"

import { createJobs } from "../producer/jobs"
import type { KeyMode } from "../sql/job"
import { defineTask } from "../task/task"
import {
  createTestSchema,
  databaseUrl,
  getStatementLabel,
  jobs as jobRows,
  only,
  pauseAt,
  type TestSchema,
} from "../test-harness/database"
import { claimPlain } from "../worker/db/claim"
import { fail } from "../worker/db/settlement"
import * as t from "../worker/db/types"

import {
  type GraphileWorkerTransferReport,
  transferGraphileWorkerJobs,
  type TransferGraphileWorkerJobsOptions,
} from "./graphile-worker"

/** Options of a job that `add_job` of Graphile Worker adds. */
interface GraphileJobOptions {
  queue?: string
  runAt?: Date
  key?: string
  priority?: number
  maxAttempts?: number
}

let test_: TestSchema
/** PostgreSQL schema of Graphile Worker of the test. */
let graphileSchemaName: string

/** Creates the schema of Graphile Worker of a test by the migrations of one of its versions. */
async function migrateGraphile(
  runMigrations: (options: { connectionString: string; schema: string }) => Promise<void>,
): Promise<void> {
  graphileSchemaName = test_.unmigratedTable("graphile").schemaName
  await runMigrations({ connectionString: databaseUrl(), schema: graphileSchemaName })
}

/** Adds a job by `add_job` of Graphile Worker and returns its id. */
async function addJob(
  identifierName: string,
  payload: unknown,
  o: GraphileJobOptions = {},
): Promise<string> {
  return await queryOn(test_.driver)`
    select (${identifier(graphileSchemaName)}.add_job(
      identifier => ${identifierName}::text,
      payload => ${JSON.stringify(payload)}::text::json,
      queue_name => ${o.queue ?? null}::text,
      run_at => ${o.runAt?.toISOString() ?? null}::text::timestamptz,
      max_attempts => ${o.maxAttempts ?? null}::text::int,
      job_key => ${o.key ?? null}::text,
      priority => ${o.priority ?? null}::text::int
    )).id::text`.get(t.text)
}

/** Runs a statement on the tables of Graphile Worker, whose schema `gw` names. */
async function onGraphile(text: (gw: string) => string): Promise<void> {
  await test_.conn.executeScript(text(`"${graphileSchemaName}"`))
}

/** Returns the ids of the jobs left in Graphile Worker in their order. */
async function graphileIds(): Promise<string[]> {
  return await queryOn(test_.driver)`
    select id::text from ${identifier(graphileSchemaName, "_private_jobs")} order by id`.pluck(
    t.text,
  )
}

/** Tells whether the schema of Graphile Worker of the test exists. */
async function hasGraphileSchema(): Promise<boolean> {
  return await queryOn(test_.driver)`
    select exists (select from pg_namespace where nspname = ${graphileSchemaName}::text)`.get(
    t.boolean,
  )
}

/** Returns the jobs API of the application on the job table of the test. */
function appJobs(scope?: string) {
  return createJobs(test_.database, { schemaName: test_.name, scope })
}

/** Transfers the jobs of the schemas of the test on `database`, the database of the test by default. */
async function transfer(
  options: Omit<TransferGraphileWorkerJobsOptions, "schemaName" | "graphileSchemaName">,
  database: Database = test_.database,
): Promise<GraphileWorkerTransferReport> {
  return await transferGraphileWorkerJobs(database, {
    ...options,
    schemaName: test_.name,
    graphileSchemaName,
  })
}

const sendEmail = defineTask("email.send").withPayload<{ to: string }>()

beforeEach(async () => {
  test_ = await createTestSchema()
})

afterEach(async () => {
  await test_.dispose()
})

describe.each([
  ["0.16", runMigrations016, 18],
  ["0.18", runMigrations018, 20],
] as const)("Graphile Worker %s", (_, runMigrations, revision) => {
  test(`transfers a job from a schema of revision ${revision}`, async () => {
    await migrateGraphile(runMigrations)
    expect(
      await queryOn(test_.driver)`
        select max(id) from ${identifier(graphileSchemaName, "migrations")}`.get(t.integer),
    ).toBe(revision)
    const runAt = new Date("2100-01-01T00:00:00.000Z")
    await addJob("email.send", { to: "ann" }, { queue: "mail", runAt })

    expect(await transfer({ tasks: [sendEmail] })).toEqual({
      created: 1,
      merged: 0,
      kept: 0,
      transferred: 1,
      remaining: 0,
      byIdentifier: { "email.send": { transferred: 1, skipped: 0, exhausted: 0, unavailable: 0 } },
      graphileSchemaDropped: false,
    })
    expect(await graphileIds()).toEqual([])
    const [job] = await jobRows(test_.conn.query)
    expect(job).toMatchObject({
      task: "email.send",
      scope: "",
      payload: { to: "ann" },
      runAt: runAt.getTime(),
      queue: null,
    })
  })

  test(`drops the schema of revision ${revision} once no job stays in it, and then finds no schema`, async () => {
    await migrateGraphile(runMigrations)
    await addJob("email.send", { to: "ann" })

    expect(await transfer({ tasks: [sendEmail], dropGraphileSchemaIfEmpty: true })).toMatchObject({
      created: 1,
      remaining: 0,
      graphileSchemaDropped: true,
    })
    expect(await hasGraphileSchema()).toBe(false)

    expect(await transfer({ tasks: [sendEmail], dropGraphileSchemaIfEmpty: true })).toMatchObject({
      created: 0,
      graphileSchemaDropped: false,
    })
  })
})

describe("on Graphile Worker 0.18", () => {
  beforeEach(async () => {
    await migrateGraphile(runMigrations018)
  })

  describe("default mapping", () => {
    test("takes the key, queue, priority, and attempts from the task and the run time from Graphile Worker", async () => {
      const task = defineTask("email.send", {
        queue: "mail",
        priority: 3,
        maxAttempts: 4,
      })
        .withPayload<{ to: string }>()
        .withKey(payload => `to:${payload.to}`)
      const runAt = new Date("2100-01-01T00:00:00.000Z")
      await addJob(
        "email.send",
        { to: "ann" },
        { queue: "other", key: "k", priority: -5, maxAttempts: 9, runAt },
      )

      await transfer({ tasks: [task] })

      expect(await jobRows(test_.conn.query)).toMatchObject([
        {
          key: "to:ann",
          queue: "mail",
          priority: 3,
          maxAttempts: 4,
          attempts: 0,
          runAt: runAt.getTime(),
        },
      ])
    })

    test("enqueues a job of a debounced task without its run time", async () => {
      const task = defineTask("search.index", {
        key: true,
        keyMode: "debounce",
        delay: 5,
        maxWait: 60,
      })
      const runAt = new Date("2100-01-01T00:00:00.000Z")
      await addJob("search.index", {}, { runAt })

      await transfer({ tasks: [task] })

      const [job] = await jobRows(test_.conn.query)
      expect(job!.runAt).toBeLessThan(runAt.getTime())
    })

    test("merges jobs of one key in the order of their ids", async () => {
      const task = defineTask("email.send", { key: true }).withPayload<{ to: string }>()
      await addJob("email.send", { to: "ann" })
      await addJob("email.send", { to: "bob" })

      const report = await transfer({ tasks: [task] })

      expect(report).toMatchObject({
        created: 1,
        merged: 1,
        kept: 0,
        transferred: 2,
        byIdentifier: { "email.send": { transferred: 2 } },
      })
      expect(await jobRows(test_.conn.query)).toMatchObject([{ payload: { to: "bob" } }])
    })

    test("rejects a job of an identifier without a task and rolls back", async () => {
      await addJob("email.send", { to: "ann" })
      await addJob("legacy.cron", {})

      await expect(transfer({ tasks: [sendEmail] })).rejects.toThrow(
        /No task of tasks is named legacy\.cron/,
      )
      expect(await jobRows(test_.conn.query)).toEqual([])
      expect(await graphileIds()).toHaveLength(2)
    })

    test("rejects a job of a batch task or of a scoped task", async () => {
      await addJob("t", [1])
      const batch = defineTask("t", { key: true }).withBatchPayload<number>({ maxItems: 10 })
      await expect(transfer({ tasks: [batch] })).rejects.toThrow(/is a batch task/)
      await expect(transfer({ tasks: [defineTask("t", { scoped: true })] })).rejects.toThrow(
        /is scoped/,
      )
    })

    test("rejects two tasks of one name before it runs a statement", async () => {
      await expect(transfer({ tasks: [sendEmail, sendEmail] }, null as never)).rejects.toThrow(
        new TypeError("tasks has two tasks named email.send"),
      )
    })
  })

  describe("pending jobs of kern-jobs", () => {
    /** Task of a reminder of a deadline, whose key is its subject. */
    function defineReminder(keyMode: KeyMode = "replace") {
      return defineTask(
        "reminder.send",
        keyMode === "debounce" ? { keyMode, delay: 5, maxWait: 60 } : { keyMode, priority: 3 },
      )
        .withPayload<{ id: string; deadline: string }>()
        .withKey(payload => `subject:${payload.id}`)
    }

    for (const keyMode of ["replace", "keep", "debounce"] as const) {
      test(`leaves a pending job of the key that it did not insert unchanged, of a ${keyMode} task`, async () => {
        const reminder = defineReminder(keyMode)
        await appJobs().enqueue(
          reminder,
          { id: "1", deadline: "latest" },
          keyMode === "debounce"
            ? { priority: -1 }
            : { runAt: new Date("2100-01-01T00:00:00.000Z"), priority: -1 },
        )
        const before = await jobRows(test_.conn.query)
        await addJob(
          "reminder.send",
          { id: "1", deadline: "stale" },
          { runAt: new Date("2099-01-01T00:00:00.000Z") },
        )

        expect(await transfer({ tasks: [reminder] })).toMatchObject({
          created: 0,
          merged: 0,
          kept: 1,
          remaining: 0,
        })
        expect(await jobRows(test_.conn.query)).toEqual(before)
      })
    }

    test("a keep override leaves the pending job that supersedes a failed claim", async () => {
      const reminder = defineReminder()
      await appJobs().enqueue(reminder, { id: "1", deadline: "first" })
      const claim = only(
        await claimPlain(test_.conn.query, {
          level: 3,
          worker: "w1",
          tasks: ["reminder.send"],
          limit: 1,
        }),
      )
      const runAt = new Date("2100-01-01T00:00:00.000Z")
      await appJobs().enqueue(reminder, { id: "1", deadline: "latest" }, { runAt })
      await addJob(
        "reminder.send",
        { id: "1", deadline: "stale" },
        { runAt: new Date("2099-01-01T00:00:00.000Z") },
      )

      expect(
        await transfer({
          tasks: [],
          map: job => ({ task: reminder, payload: job.payload, overrides: { keyMode: "keep" } }),
        }),
      ).toMatchObject({ created: 0, kept: 1 })
      expect(await fail(test_.db, claim, { error: "boom", backoff: 30 })).toBe("superseded")
      expect(await jobRows(test_.conn.query)).toMatchObject([
        {
          state: "pending",
          payload: { id: "1", deadline: "latest" },
          runAt: runAt.getTime(),
          keyMode: "replace",
        },
      ])
    })

    test("tracks the inserted keys separately by scope and task", async () => {
      const remind = defineTask("reminder.send", { scoped: true, key: true }).withPayload<{
        deadline: string
      }>()
      const notify = defineTask("reminder.notify", { scoped: true, key: true }).withPayload<{
        deadline: string
      }>()
      await appJobs("acme").enqueue(remind, { deadline: "latest" })
      await appJobs("other").enqueue(notify, { deadline: "latest" })
      const existing = await jobRows(test_.conn.query)
      await addJob("reminder.send", { deadline: "stale" })

      const report = await transfer({
        tasks: [],
        map: job => [
          { task: remind, payload: job.payload, scope: "other" },
          { task: remind, payload: job.payload, scope: "acme" },
          { task: notify, payload: job.payload, scope: "other" },
        ],
      })

      expect(report).toMatchObject({ created: 1, merged: 0, kept: 2 })
      const rows = await jobRows(test_.conn.query)
      expect(rows.filter(row => existing.some(e => e.id === row.id))).toEqual(existing)
      expect(rows.filter(row => !existing.some(e => e.id === row.id))).toMatchObject([
        { task: "reminder.send", scope: "other", payload: { deadline: "stale" } },
      ])
    })

    test("leaves the pending job of the key that an earlier transfer inserted unchanged", async () => {
      const reminder = defineReminder()
      await addJob("reminder.send", { id: "1", deadline: "first" })
      await transfer({ tasks: [reminder] })
      const before = await jobRows(test_.conn.query)
      await addJob("reminder.send", { id: "1", deadline: "second" })

      expect(await transfer({ tasks: [reminder] })).toMatchObject({ created: 0, kept: 1 })
      expect(await jobRows(test_.conn.query)).toEqual(before)
    })

    test("appends items to the open batch of their key that the application enqueued", async () => {
      const reindex = defineTask("search.reindex", { key: true }).withBatchPayload<string>({
        maxItems: 10,
      })
      await appJobs().enqueueItems(reindex, ["1"])
      await addJob("search.reindex", { ids: ["2", "3"] })

      const report = await transfer({
        tasks: [],
        map: job => ({ task: reindex, items: (job.payload as { ids: string[] }).ids }),
      })

      expect(report).toMatchObject({ created: 0, merged: 1, kept: 0 })
      expect(await jobRows(test_.conn.query)).toMatchObject([{ payload: ["1", "2", "3"] }])
    })
  })

  describe("map", () => {
    test("maps a job to the enqueues it returns, to the default mapping for undefined, and leaves it for null", async () => {
      const reconcile = defineTask("ideas.reconcile", {
        scoped: true,
        key: true,
      }).withBatchPayload<string>({
        maxItems: 10,
      })
      const notify = defineTask("ideas.notify", { scoped: true }).withPayload<{ id: string }>()
      const obsoleteId = await addJob("legacy.cron", {})
      await addJob("tenant:ideas.reconcile", { schema: "acme", payload: { ideaIds: ["1", "2"] } })
      await addJob("email.send", { to: "ann" })

      const report = await transfer({
        tasks: [sendEmail],
        map(job) {
          if (job.identifier === "legacy.cron") return null
          if (job.identifier === "tenant:ideas.reconcile") {
            const { schema, payload } = job.payload as {
              schema: string
              payload: { ideaIds: string[] }
            }
            return [
              { task: reconcile, items: payload.ideaIds, scope: schema },
              { task: notify, payload: { id: payload.ideaIds[0]! }, scope: schema },
            ]
          }
          return undefined
        },
      })

      expect(report).toEqual({
        created: 3,
        merged: 0,
        kept: 0,
        transferred: 2,
        remaining: 1,
        byIdentifier: {
          "legacy.cron": { transferred: 0, skipped: 1, exhausted: 0, unavailable: 0 },
          "tenant:ideas.reconcile": { transferred: 1, skipped: 0, exhausted: 0, unavailable: 0 },
          "email.send": { transferred: 1, skipped: 0, exhausted: 0, unavailable: 0 },
        },
        graphileSchemaDropped: false,
      })
      expect(await graphileIds()).toEqual([obsoleteId])
      expect(
        (await jobRows(test_.conn.query)).map(({ task, scope, payload }) => ({
          task,
          scope,
          payload,
        })),
      ).toEqual([
        { task: "ideas.reconcile", scope: "acme", payload: ["1", "2"] },
        { task: "ideas.notify", scope: "acme", payload: { id: "1" } },
        { task: "email.send", scope: "", payload: { to: "ann" } },
      ])
    })

    test("deletes a job without an enqueue for an empty array", async () => {
      await addJob("legacy.cron", {})

      expect(await transfer({ tasks: [], map: () => [] })).toMatchObject({
        created: 0,
        transferred: 1,
        byIdentifier: {
          "legacy.cron": { transferred: 1, skipped: 0, exhausted: 0, unavailable: 0 },
        },
      })
      expect(await graphileIds()).toEqual([])
      expect(await jobRows(test_.conn.query)).toEqual([])
    })

    test("gets the job of Graphile Worker", async () => {
      const runAt = new Date("2100-01-01T00:00:00.000Z")
      const id = await addJob(
        "email.send",
        { to: "ann" },
        { queue: "mail", key: "k", priority: -5, maxAttempts: 9, runAt },
      )
      const seen: unknown[] = []

      await transfer({
        tasks: [sendEmail],
        map(job) {
          seen.push(job)
          return undefined
        },
      })

      expect(seen).toEqual([
        {
          id,
          identifier: "email.send",
          payload: { to: "ann" },
          queue: "mail",
          key: "k",
          priority: -5,
          runAt,
          attempts: 0,
          maxAttempts: 9,
          lastError: null,
        },
      ])
    })

    test("rejects a scope of a task that is not scoped", async () => {
      await addJob("email.send", { to: "ann" })

      await expect(
        transfer({
          tasks: [],
          map: job => ({ task: sendEmail, payload: job.payload, scope: "acme" }),
        }),
      ).rejects.toThrow(
        new TypeError(
          "map gave a scope to task email.send, which is not scoped: define it with scoped: true, or omit the scope",
        ),
      )
      expect(await graphileIds()).toHaveLength(1)
    })

    test("rolls the transfer back when it throws", async () => {
      await addJob("email.send", { to: "ann" })
      await addJob("email.send", { to: "bob" })
      let calls = 0

      await expect(
        transfer({
          tasks: [sendEmail],
          map() {
            if (++calls === 2) throw new Error("map failed")
            return undefined
          },
        }),
      ).rejects.toThrow("map failed")

      expect(await jobRows(test_.conn.query)).toEqual([])
      expect(await graphileIds()).toHaveLength(2)
    })
  })

  describe("jobs left in Graphile Worker", () => {
    test("leaves a job without attempts", async () => {
      await addJob("email.send", { to: "ann" })
      await onGraphile(gw => `update ${gw}._private_jobs set attempts = max_attempts`)

      expect((await transfer({ tasks: [sendEmail] })).byIdentifier).toEqual({
        "email.send": { transferred: 0, skipped: 0, exhausted: 1, unavailable: 0 },
      })
      expect(await jobRows(test_.conn.query)).toEqual([])
    })

    test("leaves a job that a worker runs, and transfers one of a stale lock", async () => {
      const runningId = await addJob("email.send", { to: "ann" })
      const staleId = await addJob("email.send", { to: "bob" })
      await onGraphile(
        gw => `
          update ${gw}._private_jobs set locked_at = now(), locked_by = 'w', attempts = 1 where id = ${runningId};
          update ${gw}._private_jobs set locked_at = now() - interval '5 hours', locked_by = 'w', attempts = 1 where id = ${staleId};`,
      )

      const report = await transfer({ tasks: [sendEmail] })

      expect(report).toMatchObject({ remaining: 1 })
      expect(report.byIdentifier["email.send"]).toEqual({
        transferred: 1,
        skipped: 0,
        exhausted: 0,
        unavailable: 1,
      })
      expect(await graphileIds()).toEqual([runningId])
      expect(await jobRows(test_.conn.query)).toMatchObject([{ payload: { to: "bob" } }])
    })

    test("leaves a job whose queue runs a job, and transfers one whose queue has a stale lock", async () => {
      const busyId = await addJob("email.send", { to: "ann" }, { queue: "busy" })
      await addJob("email.send", { to: "bob" }, { queue: "stale" })
      await onGraphile(
        gw => `
          update ${gw}._private_job_queues set locked_at = now(), locked_by = 'w' where queue_name = 'busy';
          update ${gw}._private_job_queues set locked_at = now() - interval '5 hours', locked_by = 'w' where queue_name = 'stale';`,
      )

      await transfer({ tasks: [sendEmail] })

      expect(await graphileIds()).toEqual([busyId])
      expect(await jobRows(test_.conn.query)).toMatchObject([{ payload: { to: "bob" } }])
    })

    test("locks only the queues of the jobs that it reads", async () => {
      await addJob("email.send", { to: "ann" }, { queue: "mail" })
      const doneId = await addJob("email.send", { to: "bob" }, { queue: "idle" })
      const exhaustedId = await addJob("email.send", { to: "cat" }, { queue: "exhausted" })
      await onGraphile(
        gw => `
          select ${gw}.complete_jobs(array[${doneId}]::bigint[]);
          update ${gw}._private_jobs set attempts = max_attempts where id = ${exhaustedId};`,
      )

      await transfer({ tasks: [sendEmail] })

      // A row lock sets `xmax` of the row to the transaction that locked it.
      expect(
        await queryOn(test_.driver)`
          select queue_name, xmax::text <> '0' as locked
          from ${identifier(graphileSchemaName, "_private_job_queues")} order by queue_name`.select(
          {
            queue_name: t.text,
            locked: t.boolean,
          },
        ),
      ).toEqual([
        { queue_name: "exhausted", locked: false },
        { queue_name: "idle", locked: false },
        { queue_name: "mail", locked: true },
      ])
      expect(await graphileIds()).toEqual([exhaustedId])
    })

    test("leaves a job whose queue a worker is locking", async () => {
      const id = await addJob("email.send", { to: "ann" }, { queue: "mail" })
      const worker = await test_.connect()
      await worker.executeScript(`
        begin;
        select id from "${graphileSchemaName}"._private_job_queues for update;`)

      const report = await transfer({ tasks: [sendEmail] })

      await worker.executeScript("rollback")
      expect(report.byIdentifier["email.send"]).toMatchObject({ transferred: 0, unavailable: 1 })
      expect(await graphileIds()).toEqual([id])
    })

    test("leaves a job whose queue a worker locks after the transfer reads the queues", async () => {
      const id = await addJob("email.send", { to: "ann" }, { queue: "mail" })
      const database = createDatabase({
        driver: test_.createDriver({ pauses: ["transfer_queues"] }),
      })
      const resume = await pauseAt(test_.conn, "transfer_queues")
      const transferred = transfer({ tasks: [sendEmail] }, database)
      await waitForLockedStatement(test_.conn, "kern-jobs:transfer:graphile-worker:jobs")

      await onGraphile(
        gw => `update ${gw}._private_job_queues set locked_at = now(), locked_by = 'w'`,
      )
      await resume()

      expect((await transferred).byIdentifier["email.send"]).toMatchObject({
        transferred: 0,
        unavailable: 1,
      })
      expect(await graphileIds()).toEqual([id])
    })
  })

  describe("transactions", () => {
    test("transfers each job once when called again", async () => {
      await addJob("email.send", { to: "ann" })

      await transfer({ tasks: [sendEmail] })
      expect(await transfer({ tasks: [sendEmail] })).toEqual({
        created: 0,
        merged: 0,
        kept: 0,
        transferred: 0,
        remaining: 0,
        byIdentifier: {},
        graphileSchemaDropped: false,
      })
      expect(await jobRows(test_.conn.query)).toHaveLength(1)
    })

    test("waits for a transfer of the same schema and then finds its jobs transferred", async () => {
      await addJob("email.send", { to: "ann" })
      const firstDatabase = createDatabase({ driver: test_.createDriver() })
      let commit!: () => void
      const committed = new Promise<void>(resolve => (commit = resolve))
      let report!: (report: GraphileWorkerTransferReport) => void
      const reported = new Promise<GraphileWorkerTransferReport>(resolve => (report = resolve))
      const first = firstDatabase.transaction(async () => {
        report(await transfer({ tasks: [sendEmail] }, firstDatabase))
        await committed
      })
      const firstReport = await reported

      // A pool of one connection, whose backend is the one that waits.
      const secondDriver = test_.createDriver({ max: 1 })
      const secondPid = await getBackendPid(secondDriver)
      const second = transfer({ tasks: [sendEmail] }, createDatabase({ driver: secondDriver }))

      try {
        await waitForLock(test_.conn, secondPid)
      } finally {
        commit()
      }
      await first
      expect(firstReport).toMatchObject({ created: 1, remaining: 0 })
      expect(await second).toEqual({
        created: 0,
        merged: 0,
        kept: 0,
        transferred: 0,
        remaining: 0,
        byIdentifier: {},
        graphileSchemaDropped: false,
      })
      expect(await jobRows(test_.conn.query)).toHaveLength(1)
    })

    test("rolls back with the transaction of the database, also the drop of the schema", async () => {
      await addJob("email.send", { to: "ann" })

      await expect(
        test_.database.transaction(async () => {
          expect(
            await transfer({ tasks: [sendEmail], dropGraphileSchemaIfEmpty: true }),
          ).toMatchObject({ graphileSchemaDropped: true })
          throw new Error("rollback")
        }),
      ).rejects.toThrow("rollback")

      expect(await jobRows(test_.conn.query)).toEqual([])
      expect(await graphileIds()).toHaveLength(1)
    })
  })

  describe("schema of Graphile Worker", () => {
    test("returns an empty report without the schema by one statement", async () => {
      await onGraphile(gw => `drop schema ${gw} cascade`)
      const texts: string[] = []
      const driver = test_.createDriver()
      const recording: Driver = {
        ...driver,
        execute: statement => {
          texts.push(statement.text)
          return driver.execute(statement)
        },
        acquire: async () => {
          texts.push("acquire")
          return await driver.acquire()
        },
      }

      expect(await transfer({ tasks: [sendEmail] }, createDatabase({ driver: recording }))).toEqual(
        {
          created: 0,
          merged: 0,
          kept: 0,
          transferred: 0,
          remaining: 0,
          byIdentifier: {},
          graphileSchemaDropped: false,
        },
      )
      expect(texts.map(getStatementLabel)).toEqual(["kern-jobs:transfer:graphile-worker:schema"])
    })

    test("rejects a schema of a revision that it does not support", async () => {
      await onGraphile(gw => `insert into ${gw}.migrations (id) values (21)`)

      await expect(transfer({ tasks: [sendEmail] })).rejects.toThrow(
        /has revision 21, but the transfer supports revisions 16 to 20/,
      )
    })
  })

  describe("dropGraphileSchemaIfEmpty", () => {
    test("keeps the schema with a job without attempts", async () => {
      const id = await addJob("email.send", { to: "ann" })
      await onGraphile(gw => `update ${gw}._private_jobs set attempts = max_attempts`)

      expect(await transfer({ tasks: [sendEmail], dropGraphileSchemaIfEmpty: true })).toMatchObject(
        { remaining: 1, graphileSchemaDropped: false },
      )
      expect(await graphileIds()).toEqual([id])
    })

    test("keeps the schema while an add_job has not committed", async () => {
      const client = await test_.connect()
      await client.executeScript(`
        begin;
        select "${graphileSchemaName}".add_job('email.send', '{"to":"ann"}'::json);`)

      const report = await transfer({ tasks: [sendEmail], dropGraphileSchemaIfEmpty: true })

      await client.executeScript("commit")
      expect(report).toMatchObject({ remaining: 0, graphileSchemaDropped: false })
      expect(await graphileIds()).toHaveLength(1)
    })

    test("keeps the schema and the transfer when the drop waits for a lock longer than lock_timeout", async () => {
      await addJob("email.send", { to: "ann" })
      const reader = await test_.connect()
      await reader.executeScript(`
        begin;
        select from "${graphileSchemaName}".migrations;`)

      const report = await test_.database.transaction(async () => {
        await test_.database.query`set local lock_timeout = '100ms'`
        return await transfer({ tasks: [sendEmail], dropGraphileSchemaIfEmpty: true })
      })

      await reader.executeScript("commit")
      expect(report).toMatchObject({ created: 1, graphileSchemaDropped: false })
      expect(await graphileIds()).toEqual([])
      expect(await jobRows(test_.conn.query)).toMatchObject([{ payload: { to: "ann" } }])
    })

    test("keeps the schema and releases the locks of the drop when a job commits after the snapshot of the report", async () => {
      const database = createDatabase({ driver: test_.createDriver({ pauses: ["transfer_left"] }) })
      const resume = await pauseAt(test_.conn, "transfer_left")
      const transferred = database.transaction(async () => {
        const report = await transfer(
          { tasks: [sendEmail], dropGraphileSchemaIfEmpty: true },
          database,
        )
        // A read of the table, which fails at once while the transaction of the transfer holds its lock of the drop.
        await onGraphile(
          gw => `begin; lock table ${gw}._private_jobs in access share mode nowait; commit;`,
        )
        return report
      })
      await waitForLockedStatement(test_.conn, "kern-jobs:transfer:graphile-worker:left")

      await addJob("email.send", { to: "ann" })
      await resume()

      expect(await transferred).toMatchObject({ remaining: 0, graphileSchemaDropped: false })
      expect(await graphileIds()).toHaveLength(1)
    })

    test("leaves the schema for a value other than true", async () => {
      const options = { tasks: [sendEmail], dropGraphileSchemaIfEmpty: "false" }

      expect(await transfer(options as unknown as TransferGraphileWorkerJobsOptions)).toMatchObject(
        { graphileSchemaDropped: false },
      )
      expect(await hasGraphileSchema()).toBe(true)
    })

    test("drops the schema at READ UNCOMMITTED", async () => {
      const report = await test_.database.transaction(async () => {
        await test_.database.query`set transaction isolation level read uncommitted`
        return await transfer({ tasks: [sendEmail], dropGraphileSchemaIfEmpty: true })
      })

      expect(report).toMatchObject({ graphileSchemaDropped: true })
      expect(await hasGraphileSchema()).toBe(false)
    })

    test("rejects a transaction at REPEATABLE READ", async () => {
      await expect(
        test_.database.transaction(async () => {
          await test_.database.query`set transaction isolation level repeatable read`
          await transfer({ tasks: [sendEmail], dropGraphileSchemaIfEmpty: true })
        }),
      ).rejects.toThrow(
        /needs a transaction at READ COMMITTED, but the transfer runs at REPEATABLE READ/,
      )
    })

    test("rejects the schema of kern-jobs before it runs a statement", async () => {
      const texts: string[] = []
      const driver = test_.createDriver()
      const recording: Driver = {
        ...driver,
        execute: statement => {
          texts.push(statement.text)
          return driver.execute(statement)
        },
      }

      await expect(
        transferGraphileWorkerJobs(createDatabase({ driver: recording }), {
          tasks: [sendEmail],
          schemaName: "graphile_worker",
          dropGraphileSchemaIfEmpty: true,
        }),
      ).rejects.toThrow(TypeError)
      expect(texts).toEqual([])
    })
  })
})
