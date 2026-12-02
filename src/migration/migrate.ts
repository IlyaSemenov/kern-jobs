// Migration of the schema of kern-jobs by an application, and the check of the schema by a worker at its start.

import {
  buildTriggerModesSql,
  getMigrationStatus,
  getTargetDatabase,
  migrate,
  type MigrationTarget,
  readTriggerModes,
  type TriggerMode,
} from "kern-migrations"
import type { Database } from "kern-orm/db"

import { checkSchemaName, createJobTable, DEFAULT_SCHEMA_NAME } from "../sql/job-table"
import { labelSql } from "../sql/statement"

import { jobMigrations } from "./migrations"

/** Options of `migrateJobs`. */
export interface MigrateJobsOptions {
  /** PostgreSQL schema of the tables of kern-jobs, as of `createJobs` and `startWorker`; `kern_jobs` by default. */
  schemaName?: string | undefined
  /**
   * Whether a committed job notifies the workers of the schema, by `NOTIFY` of PostgreSQL, so that an idle worker looks for it without waiting for its next poll; `false` by default.
   * Every call sets it, so a call without the option turns the notifications off: give every call for a schema the same value.
   * A worker reads it when it starts, so restart the workers after a change.
   */
  notifications?: boolean | undefined
}

/**
 * Creates the PostgreSQL schema of kern-jobs with its tables, or updates the schema that an earlier version of kern-jobs created, and turns the notifications of its jobs on or off by `notifications`.
 * It runs on `target`: a driver of kern-db over a database client, such as `postgresJsDriver(sql)` of `kern-jobs/drivers/postgres-js`, as `startWorker` takes, a database of kern-db of the application, or a `Db` of kern-orm, whose own schema it ignores for `schemaName`.
 * Inside a transaction of the database, such as of a test, the migrations and the notifications commit or roll back with that transaction.
 * It changes nothing in a schema that is up to date and has the notifications as the call asks, and processes that call it at once change the schema once.
 * A call in a transaction at `REPEATABLE READ` or `SERIALIZABLE` reads the notifications as of the snapshot of the transaction, so it may alter the job table again for the value that another call has set meanwhile.
 * It throws `TypeError` for a wrong target or option before it runs a statement, and rejects with an `Error` when `notifications` is true and the job table lacks a notification trigger, such as one that was dropped, before it changes the other.
 */
export async function migrateJobs(
  target: MigrationTarget,
  options: MigrateJobsOptions = {},
): Promise<void> {
  const { schemaName = DEFAULT_SCHEMA_NAME, notifications = false } = options
  checkSchemaName(schemaName)
  if (typeof notifications !== "boolean") {
    throw new TypeError("notifications must be a boolean")
  }
  // The database also checks the target before the first statement.
  const database = getTargetDatabase(target)
  await migrate(target, jobMigrations, { schemaName })
  await setNotifications(database, schemaName, notifications)
}

/** Name of the job table within its schema, as the trigger helpers of kern-migrations take it. */
const jobTableName = "job"

/** Names of the notification triggers of the job table, which `0011_job_notifications` creates. */
const notificationTriggers = ["job_notify_insert", "job_notify_update"] as const

/** Tells whether a trigger of a mode fires for the writes of an ordinary session, whose `session_replication_role` is `origin`. */
function firesOnWrites(mode: TriggerMode | undefined): boolean {
  return mode === "enabled" || mode === "always"
}

/**
 * Returns the modes to set for the notification triggers whose mode in `modes` differs from what `enabled` asks, or `null` when none differs.
 * Enabling keeps a trigger that already fires for ordinary writes, so one that the owner set to `always` stays so, and disabling changes every trigger that is not disabled.
 * Enabling throws an `Error` for a trigger that the job table lacks, since a worker listens only when both fire, and the other alone would cost the producers for nothing; disabling skips it, since it sends nothing.
 */
function toNotificationModeChanges(
  schemaName: string,
  modes: Readonly<Record<string, TriggerMode>>,
  enabled: boolean,
): Record<string, TriggerMode> | null {
  const changes: Record<string, TriggerMode> = {}
  for (const trigger of notificationTriggers) {
    const mode = modes[trigger]
    if (mode === undefined) {
      if (!enabled) continue
      throw new Error(
        `The job table of the schema "${schemaName}" of kern-jobs lacks the trigger ${trigger}, so its notifications cannot be turned on`,
      )
    }
    if (enabled ? !firesOnWrites(mode) : mode !== "disabled") {
      changes[trigger] = enabled ? "enabled" : "disabled"
    }
  }
  return Object.keys(changes).length > 0 ? changes : null
}

/**
 * Turns the notifications of the jobs of a schema on or off: sets the modes of the notification triggers that differ from what `enabled` asks, in one `ALTER TABLE`, in the current transaction of `database`, if any.
 * It reads the modes first, which takes no lock, and sends nothing more when none differs, since `ALTER TABLE` waits for the transactions that write the table and blocks those that follow.
 * Otherwise it takes the lock of that `ALTER TABLE` and reads the modes again, so that it neither repeats nor undoes a change that another session made meanwhile, such as of a call at the same time.
 * In a transaction whose snapshot is older than that change, at `REPEATABLE READ` or `SERIALIZABLE`, the second read does not see it, so the call may repeat it.
 */
async function setNotifications(
  database: Database,
  schemaName: string,
  enabled: boolean,
): Promise<void> {
  const readChanges = async () =>
    toNotificationModeChanges(
      schemaName,
      await readTriggerModes(database, jobTableName, { schema: schemaName }),
      enabled,
    )
  if ((await readChanges()) === null) return
  await database.ensureTransaction(async () => {
    await database.script(
      labelSql(
        "migrate:lock",
        `lock table ${createJobTable(schemaName).name} in share row exclusive mode`,
      ),
    )
    const changes = await readChanges()
    if (changes !== null) {
      await database.script(buildTriggerModesSql(jobTableName, changes, { schema: schemaName }))
    }
  })
}

/** What the check of a schema tells a worker about its installation. */
export interface JobSchemaCheck {
  /** Whether a committed job notifies the workers: both notification triggers fire for ordinary writes. */
  notifications: boolean
}

/**
 * Checks that a schema has applied every migration of this version of kern-jobs, for a worker before it takes jobs, and reads whether its jobs notify the workers.
 * It rejects with an `Error` that tells to call `migrateJobs` otherwise.
 * Migrations that a newer version of kern-jobs applied, such as during a rolling deploy, pass.
 * It reads the catalog alone for the notifications, so it needs no privilege on the job table.
 */
export async function checkJobSchema(
  database: Database,
  schemaName: string,
): Promise<JobSchemaCheck> {
  const { pending } = await getMigrationStatus(database, jobMigrations, { schemaName })
  if (pending.length > 0) {
    throw new Error(
      `The schema "${schemaName}" of kern-jobs is not up to date: call migrateJobs of kern-jobs/migrations before the worker starts (pending migrations: ${pending.join(", ")})`,
    )
  }
  const modes = await readTriggerModes(database, jobTableName, { schema: schemaName })
  return { notifications: notificationTriggers.every(trigger => firesOnWrites(modes[trigger])) }
}
