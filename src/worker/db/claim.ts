// Worker claims identify the active jobs a worker can heartbeat and settle.
// The claim cycle fills its slots level by level, from the highest priority of ready jobs that a peek finds, and combines at each level batches of jobs without a queue with the heads of free queues; a cycle that ends with free slots reads when the next pending job is due.
// Every claim statement must run in its own autocommit transaction: claimQueued takes a transaction-level advisory lock of its queue, which an explicit transaction would hold until its commit.

import {
  aliasOf,
  columnNameOf,
  columnsOf,
  type DbSqlQueryTemplate,
  identifier,
  isUniqueViolation,
  param,
  type RecordOf,
  sql,
  type SqlPart,
  type TableAlias,
  unsafeSql,
  type UntypedExpression,
} from "kern-orm"

import { maxPriority } from "../../limits"
import { toStatementLabel } from "../../sql/statement"

import { schema } from "./db"
import { nowSql, pauseSql } from "./sql"
import { job } from "./tables/job"
import * as t from "./types"

/** Claimed job with its claim id, which every heartbeat and settlement of the claim must match. */
export interface Claim {
  id: string
  claimId: string
  /** Claim lag in seconds: the claim time minus `run_at`. */
  lag: number
  job: ClaimedJob
}

/** Reference to a claim, enough to heartbeat or settle it. */
export type ClaimRef = Pick<Claim, "id" | "claimId">

/** Job table under the alias `j` of the claimed row of a claim statement. */
const claimed = aliasOf(job, "j")

/** Columns of the claimed row `j` that the worker reads, by its handler, its settlement, and its events, which a claim statement returns and whose record `select` decodes. */
const claimedJobColumns = columnsOf(claimed, [
  "id",
  "claimId",
  "task",
  "scope",
  "key",
  "queue",
  "attempts",
  "maxAttempts",
  "priority",
  "payload",
  "maxItems",
])

/** Claimed job: the columns of its row that the worker reads, with SQL NULL of the payload as `undefined`. */
export type ClaimedJob = RecordOf<typeof claimedJobColumns>

/** Returns SQL of the claim lag of the claimed row `j` in seconds at `now`. */
const lagSql = (now: SqlPart) => sql`extract(epoch from ${now} - ${claimed.runAt})::float8`

/** Returns the claim of a job row and its claim lag that a claim statement returns; the statement sets `claim_id` before `RETURNING`, so the row has one. */
function toClaim(row: ClaimedJob, lag: number): Claim {
  return { id: row.id, claimId: row.claimId!, lag, job: row }
}

/** Options of a claim. */
export interface ClaimOptions {
  worker: string
  /** Tasks that the worker implements; it claims no others. */
  tasks: string[]
  /** Lease in seconds per task. */
  leases?: Record<string, number>
  /** Lease in seconds of tasks missing from `leases`. */
  defaultLease?: number
  /** Attempt budget of the failure jobs of each task that has a failure task, which each claim stamps on its job, and clears for a task missing from it. */
  failureMaxAttempts?: Record<string, number>
  /** Time of the statement; `statement_timestamp()` when omitted. */
  now?: Date | null
}

/**
 * Returns SQL of the assignments that claim the row `j` for the worker at `now`: a new claim id, the next attempt, and the lease end, now plus the lease of its task or the default lease.
 * A claim seals a batch job, so it never takes items again, also when it returns to pending.
 * Every claim stamps the attempt budget of the failure job of its task, or clears it for a task without one, so the claim that a terminal failure ends decides whether it inserts a failure job, and a stamp of an earlier claim never counts.
 */
function claimSetSql(o: ClaimOptions, now: SqlPart): UntypedExpression {
  return sql`${columnNameOf(claimed.state)} = 'active', ${columnNameOf(claimed.claimId)} = ${schema.claimSeq.nextval()},
    ${columnNameOf(claimed.lockedBy)} = ${o.worker}, ${columnNameOf(claimed.lockedAt)} = ${now},
    ${columnNameOf(claimed.attempts)} = ${claimed.attempts} + 1, ${columnNameOf(claimed.sealed)} = ${claimed.maxItems} is not null,
    ${columnNameOf(claimed.leaseUntil)} = ${now} + make_interval(secs => coalesce((${param(t.jsonb, o.leases ?? {})} ->> ${claimed.task})::float8, ${param(t.doublePrecision, o.defaultLease ?? 60)})),
    ${columnNameOf(claimed.failureMaxAttempts)} = (${param(t.jsonb, o.failureMaxAttempts ?? {})} ->> ${claimed.task})::int`
}

/** Claims up to `limit` ready jobs without a queue of priority `level` in one statement of `query`, a template of a `Db` of the worker ORM schema. */
export async function claimPlain(
  query: DbSqlQueryTemplate,
  o: ClaimOptions & { limit: number; level: number },
): Promise<Claim[]> {
  const now = nowSql(o.now)
  const ready = aliasOf(job, "r")
  const rows = await query`
    with c as (
      select ${ready.id} from ${ready}
      where ${ready.state} = 'pending' and ${ready.queue} is null and ${ready.priority} = ${param(t.smallint, o.level)} and ${ready.runAt} <= ${now}
        and ${ready.task} = any(${param(t.array(t.text), o.tasks)}) and ${pauseSql("claim_plain")}
      order by ${ready.runAt}
      limit ${o.limit}
      for update skip locked
    )
    update ${claimed} set ${claimSetSql(o, now)}
    from c where ${claimed.id} = c.id
    returning ${claimedJobColumns}, ${lagSql(now)} as lag_seconds`
    .comment(toStatementLabel("claim:plain"))
    .select({ job: claimedJobColumns, lag_seconds: t.doublePrecision })
  return rows.map(row => toClaim(row.job, row.lag_seconds))
}

/** Queue of a scope. */
export interface QueueRef {
  scope: string
  queue: string
}

/**
 * Result of claiming a queue head: no free queue, a queue whose head another transaction holds or changed, or a claimed job.
 */
export type QueueClaim =
  | { kind: "none" }
  | { kind: "busy"; queue: QueueRef }
  | { kind: "job"; queue: QueueRef; claim: Claim }

/**
 * Claims the head of one free queue whose head has priority `level` in one statement of `query`.
 * A loose index scan finds the queue, `pg_try_advisory_xact_lock` serializes claims of it, and the head by `(run_at, id)` is locked with `SKIP LOCKED`: when another transaction holds the head, or moved it after the snapshot, the result is `busy`, and the caller skips the queue until the end of its cycle.
 */
export async function claimQueued(
  query: DbSqlQueryTemplate,
  o: ClaimOptions & { level: number; skip?: QueueRef[]; after?: QueueRef | null },
): Promise<QueueClaim> {
  const skip = o.skip ?? []
  const now = nowSql(o.now)
  const tasks = param(t.array(t.text), o.tasks)
  const afterScope = param(t.text.nullable(), o.after?.scope ?? null)
  const afterQueue = param(t.text.nullable(), o.after?.queue ?? null)
  const pending = aliasOf(job, "p")
  const head = aliasOf(job, "h")
  const active = aliasOf(job, "a")
  const row = await query`
    with recursive qs as (
      -- Loose index scan over distinct (scope, queue) of pending rows: O(queues · log n), independent of backlog size.
      -- Starts after the worker's cursor (round-robin over queues); the caller wraps around on "none".
      (select ${pending.scope}, ${pending.queue} from ${pending}
       where ${pending.state} = 'pending' and ${pending.queue} is not null
         and (${afterScope} is null or (${pending.scope}, ${pending.queue}) > (${afterScope}, ${afterQueue}))
       order by ${pending.scope}, ${pending.queue} limit 1)
      union all
      select n.scope, n.queue from qs, lateral (
        select ${pending.scope}, ${pending.queue} from ${pending}
        where ${pending.state} = 'pending' and ${pending.queue} is not null and (${pending.scope}, ${pending.queue}) > (qs.scope, qs.queue)
        order by ${pending.scope}, ${pending.queue} limit 1) n
    ), q as (
      -- OFFSET 0 keeps the filters inside the subquery, so the lock is tried only on rows that passed them and LIMIT 1 stops after the first acquired lock under any plan.
      select f.scope, f.queue
      from (
        select c.scope, c.queue
        from qs c
        where ${pauseSql("claim_queue")}
          -- A queue is as urgent as its head, the job that it starts next, whatever the priorities of the jobs behind it.
          and (select ${head.priority} from ${head}
               where ${head.state} = 'pending' and ${head.scope} = c.scope and ${head.queue} = c.queue and ${head.runAt} <= ${now} and ${head.task} = any(${tasks})
               order by ${head.runAt}, ${head.id} limit 1) = ${param(t.smallint, o.level)}
          and not exists (select 1 from unnest(${param(
            t.array(t.text),
            skip.map(r => r.scope),
          )}, ${param(
            t.array(t.text),
            skip.map(r => r.queue),
          )}) as s(scope, queue)
                          where s.scope = c.scope and s.queue = c.queue)
          and not exists (select 1 from ${active} where ${active.state} = 'active' and ${active.scope} = c.scope and ${active.queue} = c.queue)
        offset 0
      ) f
      -- Queues whose keys collide share a lock, which only makes one of them busy for a moment.
      where pg_try_advisory_xact_lock(2, hashtext(f.scope || E'\\x1f' || f.queue))
      limit 1
    ), head as (
      -- LATERAL keeps the head an index scan; a plain join let the planner sort the whole queue.
      select n.id from q, lateral (
        select ${head.id} from ${head}
        where ${head.state} = 'pending' and ${head.scope} = q.scope and ${head.queue} = q.queue and ${head.runAt} <= ${now} and ${head.task} = any(${tasks})
        order by ${head.runAt}, ${head.id}
        limit 1) n
    ), locked as (
      -- Only the head is locked, without waiting; the recheck of run_at and of the queue stops a head that a producer moved into the future or into another queue after the snapshot.
      -- It needs no recheck of the priority, which only rises on a pending row.
      select ${claimed.id} from ${claimed} join head on ${claimed.id} = head.id cross join q
      where ${claimed.state} = 'pending' and ${claimed.runAt} <= ${now} and ${claimed.scope} = q.scope and ${claimed.queue} = q.queue
      for update of j skip locked
    ), claimed as (
      update ${claimed} set ${claimSetSql(o, now)}
      from locked l where ${claimed.id} = l.id
      returning ${claimedJobColumns}, ${lagSql(now)} as lag_seconds
    )
    select q.scope as q_scope, q.queue as q_queue, c.* from q left join claimed c on true`
    .comment(toStatementLabel("claim:queued"))
    // A busy queue returns its row without a claimed job, whose columns are all NULL.
    .select({
      q_scope: t.text,
      q_queue: t.text,
      job: claimedJobColumns.nullable(),
      lag_seconds: t.doublePrecision.nullable(),
    })
    .take()
    .optional()
  if (!row) return { kind: "none" }
  const queue = { scope: row.q_scope, queue: row.q_queue }
  if (!row.job) return { kind: "busy", queue }
  return { kind: "job", queue, claim: toClaim(row.job, row.lag_seconds!) }
}

/** Highest priorities of the ready jobs of each class under a bound, `null` for a class without one, and the time of the peek. */
export interface PeekedLevels {
  plain: number | null
  queued: number | null
  /** Time of the statement, truncated to milliseconds. */
  now: Date
}

/** Bound of a peek above every priority, outside the range of `smallint`. */
const noBound = maxPriority + 1

/**
 * Run times of a priority and class that the read of the next run time takes at most: no index orders the pending jobs of a task by `run_at`, so reading until the first job of the worker would read every deferred job of other tasks on every idle cycle.
 * A job of the worker behind them waits for a later cycle, such as of the poll, rather than the worker waking at the last of them to read on, whose cycle would reread the ready jobs of other tasks that its peek passes.
 */
const nextDueWindow = 50

/** Returns SQL of the condition that a row is pending of one class, queued jobs or jobs without a queue, which the partial indexes of the priorities of both classes have. */
function isPendingOfClassSql(row: TableAlias<typeof job>, queued: boolean): UntypedExpression {
  return sql`${row.state} = 'pending' and ${row.queue} is ${queued ? sql`not null` : sql`null`}`
}

/**
 * Returns SQL of a loose index scan over the distinct priorities of the pending rows of one class below `below`, from the highest down, with `value(priority)` of each, as a recursive query `levels(priority, value)` whose recursion goes on only while `next` of the previous row holds.
 */
function scanLevelsSql(
  queued: boolean,
  below: SqlPart,
  value: (level: SqlPart) => SqlPart,
  next: SqlPart,
): UntypedExpression {
  const nextLevel = aliasOf(job, "j")
  return sql`with recursive levels(priority, value) as (
      (select p.priority, ${value(identifier("p", "priority"))}
       from (select ${nextLevel.priority} from ${nextLevel} where ${isPendingOfClassSql(nextLevel, queued)} and ${nextLevel.priority} < ${below}
             order by ${nextLevel.priority} desc limit 1) p)
      union all
      select n.priority, ${value(identifier("n", "priority"))}
      from levels l, lateral (
        select ${nextLevel.priority} from ${nextLevel} where ${isPendingOfClassSql(nextLevel, queued)} and ${nextLevel.priority} < l.priority
        order by ${nextLevel.priority} desc limit 1) n
      where ${next}
    )`
}

/**
 * Returns SQL of the highest priority below `below` of the ready jobs of the tasks `tasks` at `now` of one class, queued jobs or jobs without a queue, or NULL for none: a scalar subquery of a loose index scan over the priorities of its pending rows, which probes each one in turn and ends at the first with a ready job.
 * The recursion goes on only from a priority without a ready job, so at most one row is ready, and the result depends neither on the order of the rows of a recursive query nor on a `limit` over them.
 * The probe orders by `run_at` under the equality of the priority, which matches the index: without the order, or as `exists`, the planner chose a sequential scan of the table for the table with statistics, which reads every row for a priority that has only deferred jobs.
 */
function topLevelSql(queued: boolean, below: SqlPart, now: SqlPart, tasks: SqlPart) {
  const probed = aliasOf(job, "r")
  const ready = (level: SqlPart) =>
    sql`coalesce((select true from ${probed}
                  where ${isPendingOfClassSql(probed, queued)} and ${probed.priority} = ${level} and ${probed.runAt} <= ${now} and ${probed.task} = any(${tasks})
                  order by ${probed.runAt} limit 1), false)`
  return sql`(${scanLevelsSql(queued, below, ready, sql`not l.value`)}
    select priority from levels where value)`
}

/**
 * Returns SQL of the earliest next run time of a job of the tasks `tasks` of one class, queued jobs or jobs without a queue, or NULL for none.
 * Of each priority, it takes the run times in `(dueAfter, until]`, at most the first `nextDueWindow` of any task, and the first of a task of `tasks` among them.
 * It is a scalar subquery of a loose index scan over all the priorities of the pending rows of the class, as `topLevelSql`, which reads the run times of each in the order of the index of the priorities of the class.
 */
function nextDueSql(queued: boolean, dueAfter: SqlPart, until: SqlPart, tasks: SqlPart) {
  const deferred = aliasOf(job, "r")
  // A literal rather than a parameter: under a generic plan, PostgreSQL estimates a limit of a parameter as a tenth of the rows, which made the estimated cost of the statement cross `jit_above_cost` and compile it on every execution.
  const window = unsafeSql(String(nextDueWindow))
  const nextRunAt = (level: SqlPart) =>
    sql`(select min(s.run_at)
       from (select ${deferred.runAt}, ${deferred.task} from ${deferred}
             where ${isPendingOfClassSql(deferred, queued)} and ${deferred.priority} = ${level} and ${deferred.runAt} > ${dueAfter} and ${deferred.runAt} <= ${until}
             order by ${deferred.runAt} limit ${window}) s
       where s.task = any(${tasks}))`
  return sql`(${scanLevelsSql(queued, param(t.integer, noBound), nextRunAt, sql`true`)}
    select min(value) from levels)`
}

/**
 * Returns the highest priority below `below` of the ready jobs of the tasks of the worker of each class, jobs without a queue and queued jobs, and the time of the statement, in one statement of `query`.
 * It counts due jobs, not the jobs that the worker can claim: a ready job behind the head of its queue, in a busy queue, or locked by a producer counts.
 * Its cost grows with the priorities of pending jobs that it passes above the first one with a ready job, not with their deferred jobs; the probe of a priority reads its ready jobs of other tasks before one of the worker.
 */
export async function peekLevels(
  query: DbSqlQueryTemplate,
  o: Pick<ClaimOptions, "tasks" | "now"> & { below?: number },
): Promise<PeekedLevels> {
  const now = nowSql(o.now)
  const tasks = param(t.array(t.text), o.tasks)
  // The bound is always a value rather than an optional condition, so that it stays an index condition under a generic plan; `int`, since the bound above every priority is outside `smallint`.
  const below = param(t.integer, o.below ?? noBound)
  const row = await query`
    select ${topLevelSql(false, below, now, tasks)} as plain, ${topLevelSql(true, below, now, tasks)} as queued,
      floor(extract(epoch from ${now}) * 1000)::float8 as now_ms
    where ${pauseSql("claim_peek")}`
    .comment(toStatementLabel("claim:peek"))
    .select({
      plain: t.smallint.nullable(),
      queued: t.smallint.nullable(),
      now_ms: t.doublePrecision,
    })
    .take()
  return { plain: row.plain, queued: row.queued, now: new Date(row.now_ms) }
}

/** Next run time of a pending job of the tasks of a worker, which `peekNextDue` reads. */
export interface NextDue {
  /** The run time in microseconds since the epoch, exact, so that reads of one run time give equal values. */
  runAt: number
  /** Seconds from the end of the read to the run time, which is not positive for a run time that has come. */
  delay: number
}

/**
 * Returns the earliest next run time of a job of the tasks of the worker, or `null` without one, in one statement of `query`.
 * It reads the run times after `dueAfter` and at most `within` seconds after the time of the statement, of each priority of the pending jobs of both classes, as `nextDueSql` reads them.
 * The server computes the delay, so the clocks of the worker and the server are never compared.
 * `within` is the longest sleep of the worker, beyond which a run time changes nothing, so that a read beside deferred jobs that are due later stops at the first of each priority.
 * `dueAfter` must not be later than the time of the first peek of the cycle: a job that was due before it and that the cycle could not claim, such as behind the active job of its queue, then gives no delay, and a job that became due during the cycle gives one that is not positive when it is among the run times that the read takes.
 * An earlier one, such as truncated to milliseconds, can add a cycle, and the jobs due between it and the first peek take places among the run times that the read takes.
 */
export async function peekNextDue(
  query: DbSqlQueryTemplate,
  o: Pick<ClaimOptions, "tasks" | "now"> & { dueAfter: Date; within: number },
): Promise<NextDue | null> {
  const now = nowSql(o.now)
  const tasks = param(t.array(t.text), o.tasks)
  const dueAfter = param(t.timestamptz, o.dueAfter)
  const until = sql`${now} + make_interval(secs => ${param(t.doublePrecision, o.within)})`
  // The delay counts from the end of the read rather than from the time of the statement, so that the time of the read does not add to the sleep; a given `now` stands for both.
  const end = o.now ? now : sql`clock_timestamp()`
  // `extract` gives an exact numeric, and microseconds since the epoch fit a double exactly until 2255; the read takes no run time beyond `within` from now.
  // OFFSET 0 keeps the subquery from being pulled up, which would copy its scans into both uses of `d.at` and run them twice.
  const row = await query`
    select (extract(epoch from d.at) * 1000000)::float8 as run_at, extract(epoch from d.at - ${end})::float8 as delay
    from (select least(${nextDueSql(false, dueAfter, until, tasks)}, ${nextDueSql(true, dueAfter, until, tasks)}) as at offset 0) d
    where ${pauseSql("claim_next_due")}`
    .comment(toStatementLabel("claim:next-due"))
    .select({ run_at: t.doublePrecision.nullable(), delay: t.doublePrecision.nullable() })
    .take()
  return row.run_at === null || row.delay === null ? null : { runAt: row.run_at, delay: row.delay }
}

/** Counters of claim cycles. */
export interface ClaimCycleStats {
  uniqueViolations: number
  busy: number
  /** Levels that peeks found, at which a cycle claimed what it could. */
  levels: number
}

/** Claim state of one priority level of a worker that persists across cycles. */
interface LevelState {
  /** Which class gets the larger half of the slots at the next fill of the level. */
  plainFirst: boolean
  /** Last queue of the level served or skipped; the next queue search of the level starts after it. */
  cursor: QueueRef | null
}

/**
 * Claim state of a worker that persists across cycles, per priority level: a cursor and a split shared by all levels would let the fills of one level decide the order of another, so that the queues before the cursor of a higher level or one class of a level that gets one slot starve.
 * It keeps only the levels that had ready jobs at their last visit by a peek.
 */
export type ClaimState = Map<number, LevelState>

/** Creates the initial claim state of a worker. */
export function createClaimState(): ClaimState {
  return new Map()
}

/** Drops the states of the levels in `(above, below)`, which a peek under `below` found without ready jobs; `above` is `null` when it found none at all. */
function dropPassedLevels(state: ClaimState, below: number, above: number | null): void {
  for (const level of state.keys()) {
    if (level < below && (above === null || level > above)) state.delete(level)
  }
}

/** Read of the next run time at the end of a claim cycle with slots left. */
export interface NextDueRead {
  /** Seconds after the time of the read beyond which it reads no run time, the longest sleep of the worker. */
  within: number
  /** Receives the next run time, or `null` without one. */
  onRead(next: NextDue | null): void
  /** Receives the error of a read that failed; the cycle ends without it, since the read only tells when to check again. */
  onError(error: unknown): void
}

/** Options of a claim cycle. */
export interface ClaimCycleOptions extends ClaimOptions {
  slots: number
  maxRetries?: number
  /**
   * Receives each claim as soon as its statement returns: the claim is committed, and if a later statement of the cycle failed, only this worker could run the job before its lease expires.
   */
  onClaim?: (claim: Claim) => void
  /**
   * Read of the next run time when the cycle ends with slots left, by `peekNextDue` in one more statement after the peek that found no ready level; a cycle that fills its slots, or that `proceed` ends, reads none, and so does a cycle without this option.
   * A read that fails goes to `onError` rather than failing the cycle.
   */
  nextDue?: NextDueRead
  /**
   * Checked before each statement after the first; the cycle ends when it returns false, such as when the worker can no longer keep new leases or stops.
   */
  proceed?: () => boolean
}

/**
 * Runs a claim cycle of a worker by statements of `query`.
 * It fills the slots level by level: a peek finds the highest priority of ready jobs of either class under the level of the previous step, and the cycle claims at that level, until the slots are full or no level is left.
 * At each level, slots are split between jobs without a queue and queued jobs, with the larger half alternating between the fills of the level; a class that has no ready jobs at the level leaves its share to the other.
 * Queues are visited round-robin from the cursor of the worker at the level, and a busy queue is skipped until the end of the cycle.
 * A `23505` on the active-queue index, from a stale snapshot, is retried at most `maxRetries` times per cycle.
 * A cycle that runs out of levels with slots left reads the next run time after the time of its first peek by `nextDue`.
 */
export async function claimCycle(
  query: DbSqlQueryTemplate,
  o: ClaimCycleOptions,
  stats: ClaimCycleStats = { uniqueViolations: 0, busy: 0, levels: 0 },
  state: ClaimState = createClaimState(),
): Promise<Claim[]> {
  const result: Claim[] = []
  const take = (claims: Claim[]) => {
    for (const claim of claims) {
      result.push(claim)
      o.onClaim?.(claim)
    }
  }
  let statements = 0
  const proceed = () => statements++ === 0 || (o.proceed?.() ?? true)
  const skip: QueueRef[] = []
  const retries = { count: 0 }
  // A job that becomes ready above a level that the cycle has left waits for the next cycle, which the read of the next run time starts at once for a job whose run time came during the cycle and that the read takes.
  let below = noBound
  let dueAfter: Date | undefined
  while (result.length < o.slots && proceed()) {
    const top = await peekLevels(query, { ...o, below })
    dueAfter ??= top.now
    const level = Math.max(top.plain ?? -Infinity, top.queued ?? -Infinity)
    if (level === -Infinity) {
      dropPassedLevels(state, below, null)
      // A separate statement, so that a peek that finds a level, as on a cycle that fills its slots, does not plan the read of the run times.
      if (o.nextDue && proceed()) {
        let next: NextDue | null
        try {
          next = await peekNextDue(query, { ...o, dueAfter, within: o.nextDue.within })
        } catch (error) {
          o.nextDue.onError(error)
          break
        }
        o.nextDue.onRead(next)
      }
      break
    }
    dropPassedLevels(state, below, level)
    stats.levels++
    let levelState = state.get(level)
    if (!levelState) {
      levelState = { plainFirst: true, cursor: null }
      state.set(level, levelState)
    }
    const filled = await fillLevel(query, o, {
      level,
      plain: top.plain === level,
      queued: top.queued === level,
      slots: o.slots - result.length,
      state: levelState,
      skip,
      retries,
      stats,
      proceed,
      take,
    })
    if (!filled) break
    below = level
  }
  return result
}

/** Fill of the slots of a cycle at one level. */
interface LevelFill {
  level: number
  /** Whether each class has ready jobs at the level by the peek; a class without them takes no statement. */
  plain: boolean
  queued: boolean
  /** Free slots of the cycle. */
  slots: number
  state: LevelState
  /** Busy queues that the cycle skips, shared by its levels. */
  skip: QueueRef[]
  /** Retries of a `23505` in the cycle, shared by its levels. */
  retries: { count: number }
  stats: ClaimCycleStats
  proceed: () => boolean
  take: (claims: Claim[]) => void
}

/**
 * Claims up to `f.slots` jobs at one level, as `claimCycle` describes, and resolves to `false` when the cycle must end because `proceed` returned false.
 */
async function fillLevel(
  query: DbSqlQueryTemplate,
  o: ClaimCycleOptions,
  f: LevelFill,
): Promise<boolean> {
  const { level, state } = f
  let claimed = 0
  const take = (claims: Claim[]) => {
    claimed += claims.length
    f.take(claims)
  }
  const plainShare = !f.plain
    ? 0
    : !f.queued
      ? f.slots
      : state.plainFirst
        ? Math.ceil(f.slots / 2)
        : Math.floor(f.slots / 2)
  state.plainFirst = !state.plainFirst
  if (plainShare > 0) {
    if (!f.proceed()) return false
    take(await claimPlain(query, { ...o, level, limit: plainShare }))
  }
  const plainExhausted = claimed < plainShare
  let wrapped = false
  while (f.queued && claimed < f.slots) {
    if (!f.proceed()) return false
    let r: QueueClaim
    try {
      r = await claimQueued(query, { ...o, level, skip: f.skip, after: state.cursor })
    } catch (e) {
      if (isUniqueViolation(e, "job_active_queue_idx") && f.retries.count++ < (o.maxRetries ?? 3)) {
        f.stats.uniqueViolations++
        continue
      }
      throw e
    }
    if (r.kind === "none") {
      if (state.cursor == null || wrapped) break
      state.cursor = null
      wrapped = true
      continue
    }
    state.cursor = r.queue
    if (r.kind === "busy") {
      f.stats.busy++
      f.skip.push(r.queue)
      continue
    }
    take([r.claim])
  }
  if (f.plain && claimed < f.slots && !plainExhausted) {
    if (!f.proceed()) return false
    take(await claimPlain(query, { ...o, level, limit: f.slots - claimed }))
  }
  return true
}
