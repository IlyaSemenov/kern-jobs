// migrateJobs: creating the schema over a driver, in a transaction of a database, or with a Db, its arguments, and turning the notifications of the jobs on and off; and the check of a schema by a worker.
// How kern-migrations applies a history, such as its lock, is tested there.

import { afterEach, beforeEach, describe, expect, test } from "bun:test"

import { getMigrationStatus, readTriggerModes } from "kern-migrations"
import { bindSchema, defineSchema } from "kern-orm"
import { type Connection, type Driver, identifier, sqlText } from "kern-orm/db"

import { enqueue } from "../sql/enqueue"
import type { JobTable } from "../sql/job-table"
import {
  createRejectingDriver,
  createTestSchema,
  jobs,
  type TestSchema,
} from "../test-harness/database"
import { type NotificationRecord, recordNotifications } from "../test-harness/notifications"
import { bindWorkerDb } from "../worker/db/db"

import { checkJobSchema, migrateJobs, type MigrateJobsOptions } from "./migrate"
import { jobMigrations } from "./migrations"

let testSchema: TestSchema
/** Job table of a schema that the test migrates, beside the migrated schema of the test. */
let table: JobTable
beforeEach(async () => {
  testSchema = await createTestSchema()
  table = testSchema.unmigratedTable("target")
})
afterEach(() => testSchema.dispose())

/** Returns the keys of the migrations of kern-jobs that a PostgreSQL schema has applied, in their order. */
async function appliedKeys(name: string): Promise<readonly string[]> {
  return (await getMigrationStatus(testSchema.database, jobMigrations, { schemaName: name }))
    .applied
}

/** Tells whether a PostgreSQL schema exists. */
async function schemaExists(name: string): Promise<boolean> {
  return (await testSchema.database.query`select from pg_namespace where nspname = ${name}`) === 1
}

describe("migrateJobs", () => {
  test("creates the schema with the job table over a driver", async () => {
    await migrateJobs(testSchema.driver, { schemaName: table.schemaName })
    const { id } = await enqueue(testSchema.conn, table, { task: "t" })
    expect(
      (await jobs(bindWorkerDb(testSchema.database, table.schemaName).$query)).map(job => job.id),
    ).toEqual([id])
    expect(await appliedKeys(table.schemaName)).toEqual(jobMigrations.keys)
  })

  test("with a database, migrates in its transaction, which rolls the schema back", async () => {
    const rollback = new Error("rollback")
    const outcome = testSchema.database.transaction(async () => {
      await migrateJobs(testSchema.database, { schemaName: table.schemaName })
      await enqueue(testSchema.database, table, { task: "t" })
      throw rollback
    })
    await expect(outcome).rejects.toBe(rollback)
    expect(await schemaExists(table.schemaName)).toBe(false)
  })

  test("with a Db of kern-orm, migrates the schema of kern-jobs rather than the schema of the Db", async () => {
    const db = bindSchema(defineSchema(), testSchema.database, { schemaName: testSchema.name })
    await migrateJobs(db, { schemaName: table.schemaName })
    expect(await appliedKeys(table.schemaName)).toEqual(jobMigrations.keys)
  })

  test("rejects a wrong target or option before it runs a statement", async () => {
    let calls = 0
    const call = () => {
      calls++
      return Promise.reject(new Error("a statement ran"))
    }
    const driver = createRejectingDriver(call)
    const cases: [unknown, unknown, string][] = [
      // A client instead of its driver.
      [{ query: call }, undefined, "The target of migrations must be"],
      [driver, { schemaName: 5 }, "schemaName must be"],
      [driver, { schemaName: "" }, "schemaName"],
      [driver, { schemaName: null }, "schemaName"],
      // PostgreSQL would truncate it to 63 bytes.
      [driver, { schemaName: "a".repeat(64) }, "schemaName"],
      [driver, { notifications: "true" }, "notifications must be a boolean"],
      [driver, { notifications: 1 }, "notifications must be a boolean"],
      [driver, { notifications: null }, "notifications must be a boolean"],
    ]
    for (const [target, options, message] of cases) {
      const outcome = migrateJobs(target as Driver, options as MigrateJobsOptions)
      await expect(outcome).rejects.toThrow(message)
      expect(await outcome.catch((error: unknown) => error)).toBeInstanceOf(TypeError)
    }
    expect(calls).toBe(0)
  })
})

/** Returns the modes of the notification triggers of the job table of a PostgreSQL schema, of the insert and of the update. */
async function notificationModes(name: string): Promise<(string | undefined)[]> {
  const modes = await readTriggerModes(testSchema.database, "job", { schema: name })
  return [modes["job_notify_insert"], modes["job_notify_update"]]
}

/** Sets the modes of triggers of the job table of a PostgreSQL schema by actions of `ALTER TABLE`, such as `enable always trigger job_notify_insert`. */
async function alterJobTriggers(name: string, actions: string): Promise<void> {
  await testSchema.database.script(sqlText`alter table ${identifier(name, "job")} ` + actions)
}

/** Wraps a driver so that it records the text of every statement and script, on its pool and on its connections. */
function recordTexts(driver: Driver): { driver: Driver; texts: string[] } {
  const texts: string[] = []
  const record = <T extends Pick<Connection, "execute" | "executeScript">>(
    target: T,
  ): Pick<Connection, "execute" | "executeScript"> => ({
    execute(statement) {
      texts.push(statement.text)
      return target.execute(statement)
    },
    executeScript(text) {
      texts.push(text)
      return target.executeScript(text)
    },
  })
  return {
    texts,
    driver: {
      ...driver,
      ...record(driver),
      async acquire() {
        const connection = await driver.acquire()
        return { ...record(connection), release: () => connection.release() }
      },
    },
  }
}

/** Returns the statements among `texts` that lock or alter a table. */
const tableChanges = (texts: string[]) => texts.filter(text => /lock table|alter table/i.test(text))

describe("notifications of migrateJobs", () => {
  let notifications: NotificationRecord | undefined
  afterEach(() => notifications?.close())

  test("a new schema sends no notifications, true enables both triggers, false disables them, and a call without the option keeps either", async () => {
    const schemaName = table.schemaName
    await migrateJobs(testSchema.driver, { schemaName })
    expect(await notificationModes(schemaName)).toEqual(["disabled", "disabled"])
    await migrateJobs(testSchema.driver, { schemaName, notifications: true })
    expect(await notificationModes(schemaName)).toEqual(["enabled", "enabled"])
    await migrateJobs(testSchema.driver, { schemaName })
    await migrateJobs(testSchema.driver, { schemaName, notifications: undefined })
    expect(await notificationModes(schemaName)).toEqual(["enabled", "enabled"])
    await migrateJobs(testSchema.driver, { schemaName, notifications: false })
    expect(await notificationModes(schemaName)).toEqual(["disabled", "disabled"])
    await migrateJobs(testSchema.driver, { schemaName })
    expect(await notificationModes(schemaName)).toEqual(["disabled", "disabled"])
  })

  test("on a migrated schema, true delivers the notification of an enqueue, false suppresses it, and a call without the option keeps either", async () => {
    const { name: schemaName, table: migrated } = testSchema
    notifications = await recordNotifications(testSchema)
    const counts: number[] = []
    for (const options of [
      { notifications: true },
      {},
      { notifications: false },
      {},
      { notifications: true },
    ]) {
      await migrateJobs(testSchema.driver, { schemaName, ...options })
      await enqueue(testSchema.conn, migrated, { task: "t" })
      counts.push(await notifications.count())
    }
    expect(counts).toEqual([1, 1, 0, 0, 1])
  })

  test("a call without the option reads no trigger modes on a schema that is up to date", async () => {
    const schemaName = testSchema.name
    await migrateJobs(testSchema.driver, { schemaName, notifications: true })
    const recorded = recordTexts(testSchema.driver)
    await migrateJobs(recorded.driver, { schemaName })
    expect(recorded.texts.filter(text => /pg_trigger|lock table|alter table/i.test(text))).toEqual(
      [],
    )
  })

  test("a call that finds the notifications as it asks neither locks nor alters the job table", async () => {
    const schemaName = testSchema.name
    const recorded = recordTexts(testSchema.driver)
    await migrateJobs(recorded.driver, { schemaName, notifications: false })
    expect(tableChanges(recorded.texts)).toEqual([])
    await migrateJobs(recorded.driver, { schemaName, notifications: true })
    // One lock and one statement for both triggers.
    expect(tableChanges(recorded.texts).map(text => text.replace(/^\/\*.*?\*\/ /, ""))).toEqual([
      `lock table "${schemaName}".job in share row exclusive mode`,
      `ALTER TABLE "${schemaName}"."job" ENABLE TRIGGER "job_notify_insert", ENABLE TRIGGER "job_notify_update"`,
    ])
    recorded.texts.length = 0
    await migrateJobs(recorded.driver, { schemaName, notifications: true })
    expect(tableChanges(recorded.texts)).toEqual([])
  })

  test("true keeps a trigger that fires always and enables one that fires for replicas only, false disables both, and neither changes a trigger of the application", async () => {
    const schemaName = testSchema.name
    await testSchema.database.script(sqlText`
      create function ${identifier(schemaName, "audit")}() returns trigger language plpgsql as $$ begin return null; end $$;
      create trigger audit after insert on ${identifier(schemaName, "job")} for each row execute function ${identifier(schemaName, "audit")}()`)
    await alterJobTriggers(
      schemaName,
      "enable always trigger job_notify_insert, enable replica trigger job_notify_update",
    )
    const recorded = recordTexts(testSchema.driver)
    await migrateJobs(recorded.driver, { schemaName, notifications: true })
    expect(await notificationModes(schemaName)).toEqual(["always", "enabled"])
    expect(tableChanges(recorded.texts).at(-1)).toBe(
      `ALTER TABLE "${schemaName}"."job" ENABLE TRIGGER "job_notify_update"`,
    )
    await alterJobTriggers(schemaName, "enable replica trigger job_notify_update")
    await migrateJobs(testSchema.driver, { schemaName, notifications: false })
    expect(await notificationModes(schemaName)).toEqual(["disabled", "disabled"])
    const modes = await readTriggerModes(testSchema.database, "job", { schema: schemaName })
    expect(modes["audit"]).toBe("enabled")
  })

  test("true rejects a job table that lacks a notification trigger and leaves the other as it is, and false passes", async () => {
    const schemaName = testSchema.name
    await testSchema.database.script(
      sqlText`drop trigger job_notify_update on ${identifier(schemaName, "job")}`,
    )
    const recorded = recordTexts(testSchema.driver)
    await expect(migrateJobs(recorded.driver, { schemaName, notifications: true })).rejects.toThrow(
      `The job table of the schema "${schemaName}" of kern-jobs lacks the trigger job_notify_update, so its notifications cannot be turned on`,
    )
    expect(tableChanges(recorded.texts)).toEqual([])
    expect(await notificationModes(schemaName)).toEqual(["disabled", undefined])
    await alterJobTriggers(schemaName, "enable trigger job_notify_insert")
    expect(await checkJobSchema(testSchema.database, schemaName)).toEqual({ notifications: false })
    await migrateJobs(testSchema.driver, { schemaName, notifications: false })
    expect(await notificationModes(schemaName)).toEqual(["disabled", undefined])
  })

  test("with a database, the notifications change in its transaction, which rolls them back", async () => {
    const schemaName = testSchema.name
    const rollback = new Error("rollback")
    for (const [before, during] of [
      [false, true],
      [true, false],
    ] as const) {
      await migrateJobs(testSchema.driver, { schemaName, notifications: before })
      const outcome = testSchema.database.transaction(async () => {
        await migrateJobs(testSchema.database, { schemaName, notifications: during })
        expect(await checkJobSchema(testSchema.database, schemaName)).toEqual({
          notifications: during,
        })
        throw rollback
      })
      await expect(outcome).rejects.toBe(rollback)
      expect(await checkJobSchema(testSchema.database, schemaName)).toEqual({
        notifications: before,
      })
    }
  })

  test("calls at once with the same value alter the job table once", async () => {
    const schemaName = testSchema.name
    const recorded = [testSchema.createDriver(), testSchema.createDriver()].map(recordTexts)
    await Promise.all(
      recorded.map(({ driver }) => migrateJobs(driver, { schemaName, notifications: true })),
    )
    expect(await notificationModes(schemaName)).toEqual(["enabled", "enabled"])
    const alters = recorded.flatMap(({ texts }) => texts.filter(text => /alter table/i.test(text)))
    expect(alters.length).toBe(1)
  })
})

describe("checkJobSchema", () => {
  test("rejects a schema that lacks migrations with an error that names migrateJobs, and passes it once migrated", async () => {
    await expect(checkJobSchema(testSchema.database, table.schemaName)).rejects.toThrow(
      `The schema "${table.schemaName}" of kern-jobs is not up to date: call migrateJobs of kern-jobs/migrations before the worker starts (pending migrations: ${jobMigrations.keys.join(", ")})`,
    )
    await migrateJobs(testSchema.driver, { schemaName: table.schemaName })
    await checkJobSchema(testSchema.database, table.schemaName)
  })

  test("tells that the jobs notify the workers only when both triggers fire for ordinary writes", async () => {
    const schemaName = testSchema.name
    const check = async () => (await checkJobSchema(testSchema.database, schemaName)).notifications
    const results = [await check()]
    for (const actions of [
      "enable trigger job_notify_insert",
      "enable trigger job_notify_update",
      "enable always trigger job_notify_insert",
      "enable replica trigger job_notify_update",
    ]) {
      await alterJobTriggers(schemaName, actions)
      results.push(await check())
    }
    expect(results).toEqual([false, false, true, true, false])
  })
})
