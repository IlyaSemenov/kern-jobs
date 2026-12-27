// Entry of the transfer from Graphile Worker, `kern-jobs/transfer/graphile-worker`: what moves the pending jobs of Graphile Worker into kern-jobs when an application switches to kern-jobs.

import { getTargetDatabase, type MigrationTarget } from "kern-migrations"
import {
  type Database,
  identifier,
  isQueryError,
  param,
  queryOn,
  sql,
  type SqlFragment,
  sqlText,
  unsafeSql,
} from "kern-orm/db"
import * as t from "kern-orm/types"

import { toJobsTarget } from "../producer/client"
import { createJobsApi, createSqlJobStore, type Jobs, type JobStore } from "../producer/jobs"
import {
  enqueue,
  type EnqueueParams,
  type EnqueueResult,
  enqueueUnlessPending,
} from "../sql/enqueue"
import {
  checkSchemaName,
  createJobTable,
  DEFAULT_SCHEMA_NAME,
  type JobTable,
} from "../sql/job-table"
import { pauseCondition } from "../sql/postgres"
import { toStatementLabel, type ValuesTarget } from "../sql/statement"
import type { BatchEnqueueOverrides, EnqueueOverrides } from "../task/options"
import { getTaskEnqueueParams } from "../task/options"
import type { BatchTask, Task, TaskBase } from "../task/task"

/** Pending job of Graphile Worker, as `map` of `transferGraphileWorkerJobs` gets it. */
export interface GraphileWorkerJob {
  /** Id of the job in Graphile Worker, as decimal text. */
  readonly id: string
  /** Identifier of the task of the job in Graphile Worker. */
  readonly identifier: string
  readonly payload: unknown
  /** Name of the named queue of the job, or `null` for none. */
  readonly queue: string | null
  /** Job key of the job, or `null` for none. */
  readonly key: string | null
  /** Priority of the job in Graphile Worker, where a smaller number is more urgent, unlike in kern-jobs. */
  readonly priority: number
  readonly runAt: Date
  /** Attempts that the job has made. */
  readonly attempts: number
  readonly maxAttempts: number
  readonly lastError: string | null
}

/**
 * Enqueue of kern-jobs that a job of Graphile Worker turns into: a payload of a task, or items of a batch task, in the scope of a scoped task, with the overrides of the enqueue.
 */
export type GraphileWorkerJobTarget =
  | {
      readonly task: Task<string, unknown>
      readonly payload: unknown
      readonly scope?: string | undefined
      readonly overrides?: EnqueueOverrides | undefined
    }
  | {
      readonly task: BatchTask<string, unknown>
      readonly items: readonly unknown[]
      readonly scope?: string | undefined
      readonly overrides?: BatchEnqueueOverrides | undefined
    }

/** Options of `transferGraphileWorkerJobs`. */
export interface TransferGraphileWorkerJobsOptions {
  /** Tasks of kern-jobs that take the jobs of Graphile Worker whose identifier is the name of the task. */
  tasks: readonly TaskBase<string, unknown>[]
  /**
   * Returns the enqueues of a job of Graphile Worker, an empty array to delete the job without an enqueue, `null` to leave the job in Graphile Worker, or `undefined` to transfer it to the task of `tasks` with the name of its identifier.
   */
  map?:
    | ((
        job: GraphileWorkerJob,
      ) =>
        | GraphileWorkerJobTarget
        | readonly GraphileWorkerJobTarget[]
        | null
        | undefined
        | PromiseLike<
            GraphileWorkerJobTarget | readonly GraphileWorkerJobTarget[] | null | undefined
          >)
    | undefined
  /** PostgreSQL schema of the tables of kern-jobs, as of `migrateJobs`; `kern_jobs` by default. */
  schemaName?: string | undefined
  /** PostgreSQL schema of Graphile Worker; `graphile_worker` by default. */
  graphileSchemaName?: string | undefined
  /**
   * Whether to drop the schema of Graphile Worker, with everything in it and the objects of other schemas that depend on it, in the transaction of the transfer when no job stays in it, including skipped jobs and jobs without attempts.
   * While Graphile Worker is still in use, such as by an `add_job` that has not committed, a call may leave the schema for a later call.
   */
  dropGraphileSchemaIfEmpty?: boolean | undefined
}

/** Jobs of Graphile Worker of one identifier by what the transfer did with them. */
export interface GraphileWorkerTransferCounts {
  /** Jobs that the transfer deleted from Graphile Worker after their enqueues in kern-jobs, without an enqueue for an empty array of `map`. */
  transferred: number
  /** Jobs that `map` left in Graphile Worker. */
  skipped: number
  /** Jobs left in Graphile Worker without attempts, which it no longer runs. */
  exhausted: number
  /** Jobs left in Graphile Worker since it runs them or a job of their queue, or since they were added after the transfer read the jobs. */
  unavailable: number
}

/** Result of `transferGraphileWorkerJobs`. */
export interface GraphileWorkerTransferReport {
  /** Jobs of kern-jobs that the enqueues inserted. */
  created: number
  /** Enqueues that merged into a pending job of kern-jobs of their key that the transfer inserted, and enqueues of items that appended to the open batch of their key. */
  merged: number
  /** Enqueues that left the pending job of kern-jobs of their key unchanged, since the transfer did not insert it. */
  kept: number
  /** Jobs that the transfer deleted from Graphile Worker after their enqueues in kern-jobs, without an enqueue for an empty array of `map`. */
  transferred: number
  /** Jobs left in Graphile Worker. */
  remaining: number
  /** Counts of the jobs of Graphile Worker by their identifier. */
  byIdentifier: Record<string, GraphileWorkerTransferCounts>
  /** Whether this call dropped the schema of Graphile Worker. */
  graphileSchemaDropped: boolean
}

/** Default PostgreSQL schema of Graphile Worker. */
const DEFAULT_GRAPHILE_SCHEMA_NAME = "graphile_worker"

/**
 * Revisions of the schema of Graphile Worker, the ids of its table `migrations`, whose jobs the transfer reads: those of Graphile Worker 0.16 to 0.18, which share the tables `_private_jobs`, `_private_tasks`, and `_private_job_queues`.
 */
const supportedRevisions = { min: 16, max: 20 }

/**
 * Age after which the transfer treats the lock of a job or of a queue as the lock of a worker that died, as Graphile Worker does: its `complete_jobs` deletes such a job, and its worker unlocks such rows when it starts and periodically.
 */
const staleLockAge = unsafeSql("interval '4 hours'")

/** Condition of a job of the alias `j` that Graphile Worker could run but for its queue: with attempts left, and without a lock that is not stale. */
const isAvailableJob = sql`j.attempts < j.max_attempts and (j.locked_at is null or j.locked_at < now() - ${staleLockAge})`

/**
 * Moves the pending jobs of Graphile Worker into kern-jobs: enqueues each job in kern-jobs and deletes it from Graphile Worker, in one transaction.
 * It runs on `target`, as `migrateJobs` does: a driver of kern-db, a database of kern-db of the application, or a `Db` of kern-orm; inside a transaction of the database, it commits or rolls back with that transaction.
 * A job of an identifier that `map` does not map transfers to the task of `tasks` with that name, with its payload and its run time, other than to a debounced task, which runs `delay` seconds after the transfer; it rejects a job that it cannot transfer so.
 * The enqueue applies the options of the task, so the job takes its key, queue, priority, and attempts from the task rather than from Graphile Worker.
 * A job merges into the pending job of its key only when an earlier enqueue of the same call inserted that job, so the jobs of Graphile Worker merge in the order of their ids; an enqueue that meets a pending job of its key that the call did not insert, such as one that the application enqueued after it switched to kern-jobs, adds no job and leaves that job unchanged, with its payload, run time, queue, priority, and key mode.
 * The items of a batch task append to the open batch of their key, as any enqueue of items does.
 * It leaves in Graphile Worker the jobs without attempts, those that Graphile Worker runs or whose queue runs a job, and those that `map` skips, and returns their counts.
 * With `dropGraphileSchemaIfEmpty`, it then tries to drop the schema of Graphile Worker if no job stays in it.
 * It does nothing and returns an empty report when the schema of Graphile Worker does not exist, and rejects a schema of a revision it does not support.
 * An error that it throws rolls the transfer back.
 */
export async function transferGraphileWorkerJobs(
  target: MigrationTarget,
  options: TransferGraphileWorkerJobsOptions,
): Promise<GraphileWorkerTransferReport> {
  const {
    tasks,
    map,
    schemaName = DEFAULT_SCHEMA_NAME,
    graphileSchemaName = DEFAULT_GRAPHILE_SCHEMA_NAME,
  } = options
  // Literal `true`, so that a value such as the string "false" cannot enable the drop.
  const dropGraphileSchema = options.dropGraphileSchemaIfEmpty === true
  checkSchemaName(schemaName)
  checkSchemaName(graphileSchemaName)
  if (dropGraphileSchema && schemaName === graphileSchemaName) {
    throw new TypeError(
      `dropGraphileSchemaIfEmpty would drop the schema ${schemaName} of kern-jobs, which is also the schema of Graphile Worker`,
    )
  }
  const tasksByName = indexTasks(tasks)
  // A database from another copy of kern-db rejects our SQL fragments and types, so use queryOn from the same copy that creates them.
  const database = getTargetDatabase(target)
  const transfer = new Transfer(database, schemaName)
  const emptyReport: GraphileWorkerTransferReport = {
    created: 0,
    merged: 0,
    kept: 0,
    transferred: 0,
    remaining: 0,
    byIdentifier: {},
    graphileSchemaDropped: false,
  }
  // Without the schema, which nothing recreates, a call that an application makes at each start long after the transfer runs one statement, before the transaction of the transfer and the lock; inside a transaction of the application, the statement runs in it.
  if (!(await hasGraphileSchema(database, graphileSchemaName))) return emptyReport
  return await database.transaction(async () => {
    if (dropGraphileSchema) await checkReadCommitted(database)
    // Transfers of one schema at once would each skip the jobs that the other locked and report them as unavailable.
    await database.lock(`kern-jobs:transfer:graphile-worker:${graphileSchemaName}`)
    const graphile = identifier(graphileSchemaName)
    // The application may have dropped the schema since the first check.
    if (!(await hasGraphileSchema(database, graphileSchemaName))) return emptyReport
    await checkGraphileRevision(database, graphileSchemaName)
    const jobs = await readAvailableJobs(database, graphile)
    const transferredIds: string[] = []
    const skipped = new Map<string, number>()
    for (const job of jobs) {
      const mapped = await map?.(job)
      if (mapped === null) {
        skipped.set(job.identifier, (skipped.get(job.identifier) ?? 0) + 1)
        continue
      }
      const targets = mapped === undefined ? [toDefaultTarget(job, tasksByName)] : toArray(mapped)
      for (const jobTarget of targets) await transfer.enqueue(jobTarget)
      transferredIds.push(job.id)
    }
    await completeJobs(database, graphile, transferredIds)
    const report = await createReport(database, graphile, jobs, transferredIds, skipped, transfer)
    const graphileSchemaDropped =
      dropGraphileSchema &&
      report.remaining === 0 &&
      (await dropEmptyGraphileSchema(database, graphile))
    return { ...report, graphileSchemaDropped }
  })
}

/** Indexes tasks by their names, and throws `TypeError` for two tasks of one name. */
function indexTasks(
  tasks: readonly TaskBase<string, unknown>[],
): Map<string, TaskBase<string, unknown>> {
  const byName = new Map<string, TaskBase<string, unknown>>()
  for (const task of tasks) {
    if (byName.has(task.name)) throw new TypeError(`tasks has two tasks named ${task.name}`)
    byName.set(task.name, task)
  }
  return byName
}

/** Enqueues of a transfer, through the jobs API of each scope, and the counts of their results. */
class Transfer {
  readonly #target: () => ValuesTarget
  readonly #table: JobTable
  readonly #store: JobStore
  readonly #jobsByScope = new Map<string | null, Jobs>()
  /** Scopes, tasks, and keys of the pending jobs that the transfer inserted, each as a JSON array. */
  readonly #insertedKeys = new Set<string>()
  created = 0
  merged = 0
  kept = 0

  constructor(database: Database, schemaName: string) {
    this.#target = toJobsTarget(database)
    this.#table = createJobTable(schemaName)
    this.#store = {
      ...createSqlJobStore(this.#target, this.#table),
      enqueueMany: async ({ task, scope, jobs }) => {
        const results: EnqueueResult[] = []
        for (const job of jobs) results.push(await this.#enqueueJob({ ...job, task, scope }))
        return results
      },
    }
  }

  /** Enqueues a target in the transaction of the transfer and counts its results. */
  async enqueue(target: GraphileWorkerJobTarget): Promise<void> {
    // The jobs API gives the job of a task that is not scoped the empty scope whatever the scope of the jobs API, which would drop the scope of the target.
    if (target.scope !== undefined && !target.task.scoped) {
      throw new TypeError(
        `map gave a scope to task ${target.task.name}, which is not scoped: define it with scoped: true, or omit the scope`,
      )
    }
    const jobs = this.#jobsOf(target.scope ?? null)
    if (!("items" in target)) {
      await jobs.enqueue(target.task, target.payload, target.overrides)
      return
    }
    for (const { created } of await jobs.enqueueItems(
      target.task,
      target.items,
      target.overrides,
    )) {
      if (created) this.created++
      else this.merged++
    }
  }

  /**
   * Enqueues a job and counts its result: it merges the job into the pending job of its key that the transfer inserted, or inserts it unless its key has a pending job, which it keeps.
   */
  async #enqueueJob(job: EnqueueParams & { scope: string }): Promise<EnqueueResult> {
    const key = job.key == null ? null : JSON.stringify([job.scope, job.task, job.key])
    // The pending job that the transfer inserted is uncommitted, so it is still the pending job of its key, which no one else has changed.
    if (key !== null && this.#insertedKeys.has(key)) {
      const result = await enqueue(this.#target(), this.#table, job)
      this.merged++
      return result
    }
    const result = await enqueueUnlessPending(this.#target(), this.#table, job)
    if (!result.created) this.kept++
    else {
      this.created++
      if (key !== null) this.#insertedKeys.add(key)
    }
    return result
  }

  #jobsOf(scope: string | null): Jobs {
    let jobs = this.#jobsByScope.get(scope)
    if (!jobs) {
      jobs = createJobsApi(this.#store, scope)
      this.#jobsByScope.set(scope, jobs)
    }
    return jobs
  }
}

/** Returns the target of a job of an identifier that `map` does not map: its payload for the task of that name, at its run time unless the task debounces it. */
function toDefaultTarget(
  job: GraphileWorkerJob,
  tasks: ReadonlyMap<string, TaskBase<string, unknown>>,
): GraphileWorkerJobTarget {
  const task = tasks.get(job.identifier)
  if (!task) {
    throw new Error(
      `No task of tasks is named ${job.identifier}, the identifier of job ${job.id} of Graphile Worker: add the task, or map the job with map, to null to leave it in Graphile Worker`,
    )
  }
  if (task.maxItems !== undefined) {
    throw new Error(
      `Task ${task.name} of job ${job.id} of Graphile Worker is a batch task: map the job to its items with map`,
    )
  }
  if (task.scoped) {
    throw new Error(
      `Task ${task.name} of job ${job.id} of Graphile Worker is scoped: map the job to its scope with map`,
    )
  }
  const plain = task as Task<string, unknown>
  return {
    task: plain,
    payload: job.payload,
    overrides: isDebounced(plain, job.payload) ? undefined : { runAt: job.runAt },
  }
}

/** Tells whether an enqueue of a payload of a task debounces it, so that the enqueue rejects a run time. */
function isDebounced(task: Task<string, unknown>, payload: unknown): boolean {
  return getTaskEnqueueParams(task, payload).mode === "debounce"
}

function toArray<T>(value: T | readonly T[]): readonly T[] {
  return Array.isArray(value) ? value : [value as T]
}

/** Tells whether the schema of Graphile Worker exists, by its table of migrations, which Graphile Worker creates first. */
async function hasGraphileSchema(database: Database, graphileSchemaName: string): Promise<boolean> {
  return await queryOn(database)`
    select to_regclass(${param(t.text, sqlText(identifier(graphileSchemaName, "migrations")))}) is not null`
    .comment(toStatementLabel("transfer:graphile-worker:schema"))
    .get(t.boolean)
}

/** Throws an `Error` for a schema of Graphile Worker of a revision whose tables the transfer does not know. */
async function checkGraphileRevision(
  database: Database,
  graphileSchemaName: string,
): Promise<void> {
  const revision = await queryOn(database)`
    select max(id) from ${identifier(graphileSchemaName, "migrations")}`
    .comment(toStatementLabel("transfer:graphile-worker:revision"))
    .get(t.integer.nullable())
  if (revision === null || revision < supportedRevisions.min || revision > supportedRevisions.max) {
    throw new Error(
      `The schema ${graphileSchemaName} of Graphile Worker has revision ${revision ?? "none"}, but the transfer supports revisions ${supportedRevisions.min} to ${supportedRevisions.max}, of Graphile Worker 0.16 to 0.18`,
    )
  }
}

/**
 * Locks and returns the jobs of Graphile Worker that it could run but does not, in the order of their ids: with attempts left, whose lock and the lock of whose queue are absent or stale.
 * It locks the queues of those jobs first, as a worker of Graphile Worker does when it takes a job, so that a worker that takes a job of a queue after the snapshot of the statement cannot run it together with a job of that queue that the transfer moves; a row that the transfer waits for is checked again in its latest version.
 * It skips the rows that another transaction locks, such as a worker that is taking them.
 */
async function readAvailableJobs(
  database: Database,
  graphile: SqlFragment,
): Promise<GraphileWorkerJob[]> {
  return await queryOn(database)`
    with queues as (
      select q.id from ${graphile}._private_job_queues q
      where q.id in (select j.job_queue_id from ${graphile}._private_jobs j where ${isAvailableJob})
        and (q.locked_at is null or q.locked_at < now() - ${staleLockAge}) and ${unsafeSql(pauseCondition("transfer_queues"))}
      for update skip locked
    )
    select j.id::text as id, tk.identifier, j.payload::text as payload, q.queue_name as queue, j.key,
      j.priority,
      -- The text that timestamptzPortable reads, independent of the settings of the session.
      (to_jsonb(j.run_at at time zone interval '00:00') #>> '{}') as run_at, j.attempts, j.max_attempts, j.last_error
    from ${graphile}._private_jobs j
    join ${graphile}._private_tasks tk on tk.id = j.task_id
    left join ${graphile}._private_job_queues q on q.id = j.job_queue_id
    where ${isAvailableJob}
      and (j.job_queue_id is null or j.job_queue_id in (select id from queues))
    order by j.id
    for update of j skip locked`
    .comment(toStatementLabel("transfer:graphile-worker:jobs"))
    .select({
      id: t.text,
      identifier: t.text,
      payload: t.text,
      queue: t.text.nullable(),
      key: t.text.nullable(),
      priority: t.smallint,
      run_at: t.timestamptzPortable,
      attempts: t.smallint,
      max_attempts: t.smallint,
      last_error: t.text.nullable(),
    })
    .then(rows =>
      rows.map(row => ({
        id: row.id,
        identifier: row.identifier,
        // Read as text, so that the payload does not depend on how the client parses JSON.
        payload: JSON.parse(row.payload) as unknown,
        queue: row.queue,
        key: row.key,
        priority: row.priority,
        runAt: new Date(row.run_at),
        attempts: row.attempts,
        maxAttempts: row.max_attempts,
        lastError: row.last_error,
      })),
    )
}

/**
 * Deletes the transferred jobs from Graphile Worker by its function `complete_jobs`, and throws an `Error` unless it deleted each of them, which rolls the transfer back.
 */
async function completeJobs(
  database: Database,
  graphile: SqlFragment,
  ids: readonly string[],
): Promise<void> {
  if (ids.length === 0) return
  const deleted = await queryOn(database)`
    select count(*)::int from ${graphile}.complete_jobs(${param(t.array(t.text), [...ids])}::bigint[])`
    .comment(toStatementLabel("transfer:graphile-worker:complete"))
    .get(t.integer)
  if (deleted !== ids.length) {
    throw new Error(
      `Graphile Worker deleted ${deleted} of the ${ids.length} transferred jobs, so the transfer rolled back`,
    )
  }
}

/** Isolation levels at which a statement takes a snapshot of its own; PostgreSQL runs READ UNCOMMITTED as READ COMMITTED. */
const statementSnapshotLevels = new Set(["read committed", "read uncommitted"])

/**
 * Throws an `Error` unless each statement of the transaction takes a snapshot of its own, so that the check of `dropEmptyGraphileSchema` sees the jobs that committed after the count of the report.
 */
async function checkReadCommitted(database: Database): Promise<void> {
  const isolation = await queryOn(database)`select current_setting('transaction_isolation')`
    .comment(toStatementLabel("transfer:graphile-worker:isolation"))
    .get(t.text)
  if (!statementSnapshotLevels.has(isolation)) {
    throw new Error(
      `dropGraphileSchemaIfEmpty needs a transaction at READ COMMITTED, but the transfer runs at ${isolation.toUpperCase()}`,
    )
  }
}

/** Error that rolls back the savepoint of `dropEmptyGraphileSchema` when it keeps the schema. */
class KeepGraphileSchema extends Error {}

/**
 * Tries to drop the schema of Graphile Worker unless a job is in it, and tells whether it dropped it.
 * It locks the tables that `add_job` writes without waiting, and keeps the schema when another transaction holds a lock of one of them, so that no job commits between the check and the drop, and an `add_job` that waits for a job that the transfer locked cannot deadlock with the drop.
 * It runs in a savepoint, which it rolls back when it keeps the schema, so that the transaction of the transfer holds none of the ACCESS EXCLUSIVE locks of the drop after it.
 */
async function dropEmptyGraphileSchema(
  database: Database,
  graphile: SqlFragment,
): Promise<boolean> {
  try {
    await database.transaction(async () => {
      await queryOn(database)`
        lock table ${graphile}._private_tasks, ${graphile}._private_job_queues, ${graphile}._private_jobs
        in access exclusive mode nowait`.comment(toStatementLabel("transfer:graphile-worker:lock"))
      // At READ COMMITTED, the statement sees a job that committed after the count of the report.
      const empty = await queryOn(database)`
        select not exists (select from ${graphile}._private_jobs)`
        .comment(toStatementLabel("transfer:graphile-worker:empty"))
        .get(t.boolean)
      if (!empty) throw new KeepGraphileSchema()
      await queryOn(database)`drop schema ${graphile} cascade`.comment(
        toStatementLabel("transfer:graphile-worker:drop"),
      )
    })
    return true
  } catch (e) {
    // A lock conflict of `NOWAIT`, or the `lock_timeout` of the application on another object of the schema that the drop locks, leaves the schema for a later call.
    if (e instanceof KeepGraphileSchema || isQueryError(e, "lock_not_available")) return false
    throw e
  }
}

/** Counts the jobs that stay in Graphile Worker by identifier, and returns the report of the transfer without the drop of the schema. */
async function createReport(
  database: Database,
  graphile: SqlFragment,
  jobs: readonly GraphileWorkerJob[],
  transferredIds: readonly string[],
  skipped: ReadonlyMap<string, number>,
  transfer: Transfer,
): Promise<Omit<GraphileWorkerTransferReport, "graphileSchemaDropped">> {
  const left = await queryOn(database)`
    select tk.identifier,
      count(*)::int as remaining,
      (count(*) filter (where j.attempts >= j.max_attempts and (j.locked_at is null or j.locked_at < now() - ${staleLockAge})))::int as exhausted
    from ${graphile}._private_jobs j
    join ${graphile}._private_tasks tk on tk.id = j.task_id
    where ${unsafeSql(pauseCondition("transfer_left"))}
    group by tk.identifier`
    .comment(toStatementLabel("transfer:graphile-worker:left"))
    .select({ identifier: t.text, remaining: t.integer, exhausted: t.integer })
  // A map, so that an identifier such as `__proto__` counts as any other.
  const byIdentifier = new Map<string, GraphileWorkerTransferCounts>()
  const countsOf = (name: string) => {
    let counts = byIdentifier.get(name)
    if (!counts) {
      counts = { transferred: 0, skipped: 0, exhausted: 0, unavailable: 0 }
      byIdentifier.set(name, counts)
    }
    return counts
  }
  const transferred = new Set(transferredIds)
  for (const job of jobs) if (transferred.has(job.id)) countsOf(job.identifier).transferred++
  let remaining = 0
  for (const row of left) {
    const counts = countsOf(row.identifier)
    counts.skipped = skipped.get(row.identifier) ?? 0
    counts.exhausted = row.exhausted
    counts.unavailable = row.remaining - row.exhausted - counts.skipped
    remaining += row.remaining
  }
  return {
    created: transfer.created,
    merged: transfer.merged,
    kept: transfer.kept,
    transferred: transferredIds.length,
    remaining,
    byIdentifier: Object.fromEntries(byIdentifier),
  }
}
