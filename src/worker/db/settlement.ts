// Settlement of a claimed job: complete, fail with retry, merge, or a final failure, and requeue of a job whose attempt is given back; a fail or requeue of a batch job can keep only some of its items.

import {
  aliasOf,
  columnNameOf,
  param,
  rowsOf,
  sql,
  type StatementExecutor,
  type UntypedExpression,
} from "kern-orm"

import { toStatementLabel } from "../../sql/statement"
import type { FailureReason } from "../../task/failure"

import type { ClaimRef } from "./claim"
import type { WorkerDb } from "./db"
import { failedJobRows, insertFailureJobsSql } from "./failure"
import { nowSql } from "./sql"
import { job } from "./tables/job"
import * as t from "./types"
import { isUniqueViolation } from "./violation"

/** Job table under the alias `j` of the row that a fail or requeue updates. */
const returned = aliasOf(job, "j")

/** Completes a job by deleting its active row; `false` means the claim was lost. */
export async function complete(db: WorkerDb, c: ClaimRef): Promise<boolean> {
  const count = await db.job
    .where({ id: c.id, claimId: c.claimId, state: "active" })
    .comment(toStatementLabel("settle:complete"))
    .delete()
  return count === 1
}

/** Outcome of a fail. */
export type FailOutcome = "fenced" | "failed" | "retry" | "superseded" | "replaced-pending"

/** Reason of a fail, which the `JobFailure` of a failure job records if the fail is terminal: `terminal-error` fails the job for good, without retries; `handler-error` when omitted. */
export type FailReason = Extract<FailureReason, "handler-error" | "terminal-error" | "late-claim">

/** Options of a fail. */
export interface FailOptions {
  error: string
  reason?: FailReason | undefined
  /** Delay of the retry in seconds. */
  backoff: number
  /** Indexes of the items that a batch job keeps after a partial failure, ascending, each of an item of its payload; all its items when omitted. */
  items?: number[] | undefined
  /** Time of the statements; `statement_timestamp()` when omitted. */
  now?: Date | null
  /** Retries of the transaction after a `23505` on the unique index of the open keys. */
  maxRetries?: number
  /**
   * Pause points between the statements of the transaction for deterministic tests; they get the database, whose statements in them run in the transaction.
   */
  pause?: {
    afterOwnLock?: (tx: StatementExecutor) => Promise<void>
    afterCompetitorCheck?: (tx: StatementExecutor) => Promise<void>
    beforeCommit?: (tx: StatementExecutor) => Promise<void>
  }
}

/**
 * Settles an active job after an error: `failed` on a terminal error or the last attempt, with its failure job, if its claim stamped one, inserted by the same statement, otherwise back to pending with a backoff, or merged with the pending job of its key by the key mode of that job; a batch job returns to pending sealed and never merges, and a job that is not a batch returns without its key beside an open batch of its key.
 * With `items`, a batch job keeps only those items, as `failed` or pending, and its failure job gets them.
 * Runs one `READ COMMITTED` transaction of the database, which reserves a connection for it, so statements of other handlers never run inside it.
 * A lost connection throws `TransactionConnectionError` and is never retried on.
 */
export async function fail(
  db: WorkerDb,
  c: ClaimRef,
  o: FailOptions,
  stats: { uniqueViolations: number } = { uniqueViolations: 0 },
): Promise<FailOutcome> {
  return await returnClaim(db, c, { ...o, refund: false }, stats)
}

/** Outcome of a requeue. */
export type RequeueOutcome = "fenced" | "requeued" | "superseded" | "replaced-pending"

/** Options of a requeue: those of fail that do not decide the outcome, and the items that a batch job keeps. */
export type RequeueOptions = Pick<FailOptions, "now" | "maxRetries" | "pause" | "items">

/**
 * Returns an active job whose handler was interrupted or never started to pending at once, giving its claimed attempt back and keeping its `last_error`, or merges it with the pending job of its key by the key mode of that job, as fail does.
 * It never fails a job for good, also on its last attempt, since the attempt does not count.
 * Runs the transaction of fail, with its retries after a `23505`.
 */
export async function requeue(
  db: WorkerDb,
  c: ClaimRef,
  o: RequeueOptions = {},
  stats: { uniqueViolations: number } = { uniqueViolations: 0 },
): Promise<RequeueOutcome> {
  const outcome = await returnClaim(db, c, { ...o, error: null, backoff: 0, refund: true }, stats)
  // A refunded attempt never makes the job failed.
  return outcome === "retry" ? "requeued" : (outcome as Exclude<FailOutcome, "failed" | "retry">)
}

/** Options of the transaction that returns a claim: those of fail, `error: null` to keep `last_error`, and `refund` to give the attempt back. */
interface ReturnOptions extends Omit<FailOptions, "error"> {
  error: string | null
  /** Gives the claimed attempt back, and never fails the job for good. */
  refund: boolean
}

/** Runs the transaction of fail or requeue, and retries it after a `23505` on the unique index of the open keys. */
async function returnClaim(
  db: WorkerDb,
  c: ClaimRef,
  o: ReturnOptions,
  stats: { uniqueViolations: number },
): Promise<FailOutcome> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await db.$transaction(
        async () => {
          const outcome = await returnOnce(db, c, o)
          await o.pause?.beforeCommit?.(db.$database)
          return outcome
        },
        // A statement that waits for the lock of a row that a concurrent transaction changes then rechecks the new row, where a higher level fails with a serialization error.
        { isolation: "read committed" },
      )
    } catch (e) {
      // A producer inserted a pending job of the key after the competitor check: retry, now with a competitor.
      if (isUniqueViolation(e, "job_open_key_idx") && attempt < (o.maxRetries ?? 5)) {
        stats.uniqueViolations++
        continue
      }
      throw e
    }
  }
}

/** Runs the statements of one transaction of fail or requeue. */
async function returnOnce(db: WorkerDb, c: ClaimRef, o: ReturnOptions): Promise<FailOutcome> {
  // Statements of `db.$query` and on the database of `db`, which the pauses get, join the ambient transaction of `db.$transaction`, as its typed queries do.
  const tx = db.$database
  const now = nowSql(o.now)
  const payload = toKeptPayloadSql(o.items)
  const a = await db.job
    .where({ id: c.id, claimId: c.claimId, state: "active" })
    .select("id", "scope", "task", "key", "attempts", "maxAttempts", "maxItems", "priority")
    .forUpdate()
    .take()
    .optional()
    .comment(toStatementLabel("settle:lock-claim"))
  if (!a) return "fenced"
  await o.pause?.afterOwnLock?.(tx)
  // A terminal outcome is always recorded as failed and never merged away; failed rows are outside key uniqueness.
  // The failure job is inserted by the statement that fails the job, so both commit or roll back together, and only a claim that commits its own transition from active inserts one.
  if (o.reason === "terminal-error" || (!o.refund && a.attempts >= a.maxAttempts)) {
    const failed = rowsOf(failedJobRows, "failed")
    await db.$query`
      with ${failed} as (
        update ${returned} set ${columnNameOf(returned.state)} = 'failed', ${columnNameOf(returned.claimId)} = null,
          ${columnNameOf(returned.lockedBy)} = null, ${columnNameOf(returned.leaseUntil)} = null,
          ${columnNameOf(returned.lastError)} = ${o.error}, ${columnNameOf(returned.failedAt)} = ${now},
          ${columnNameOf(returned.payload)} = ${payload}
        where ${returned.id} = ${c.id}
        returning *, ${c.claimId}::bigint as ${columnNameOf(failed.failedClaimId)}
      ), i as (
        ${insertFailureJobsSql(failed, o.reason ?? "handler-error")}
      )
      select from ${failed}`.comment(toStatementLabel("settle:fail"))
    return "failed"
  }
  // A null error keeps the error of the latest failure, since a requeue records none.
  const backoff = param(t.doublePrecision, o.backoff)
  const toPending = ({ detach = false, priority = a.priority } = {}) =>
    db.$query`
      update ${returned} set ${columnNameOf(returned.state)} = 'pending',
        ${columnNameOf(returned.attempts)} = ${returned.attempts} - ${o.refund ? 1 : 0},
        ${columnNameOf(returned.key)} = case when ${param(t.boolean, detach)} then null else ${returned.key} end,
        ${columnNameOf(returned.priority)} = ${param(t.smallint, priority)},
        ${columnNameOf(returned.runAt)} = n.t + make_interval(secs => ${backoff}),
        ${columnNameOf(returned.notBefore)} = n.t + make_interval(secs => ${backoff}),
        ${columnNameOf(returned.windowStartedAt)} = n.t, ${columnNameOf(returned.claimId)} = null,
        ${columnNameOf(returned.lockedBy)} = null, ${columnNameOf(returned.leaseUntil)} = null,
        ${columnNameOf(returned.lastError)} = coalesce(${param(t.text.nullable(), o.error)}, ${returned.lastError}),
        ${columnNameOf(returned.payload)} = ${payload}
      from (select ${now} as t) n
      where ${returned.id} = ${c.id}`.comment(toStatementLabel("settle:to-pending"))
  // A batch job carries its own items, which no other job of its key has, so it never merges, and its sealed row never conflicts.
  if (a.key === null || a.maxItems !== null) {
    await toPending()
    return "retry"
  }
  // The unique index of the open keys allows at most one competitor.
  const b = await db.job
    .where({ state: "pending", scope: a.scope, task: a.task, key: a.key, sealed: false })
    .select("id", "keyMode", "maxItems", "priority")
    .forUpdate()
    .take()
    .optional()
    .comment(toStatementLabel("settle:lock-competitor"))
  await o.pause?.afterCompetitorCheck?.(tx)
  if (!b) {
    await toPending()
    return "retry"
  }
  // An open batch has none of the payload of the row, which merges into no batch, so the row runs on its own without its key, as the reaper returns it.
  if (b.maxItems !== null) {
    await toPending({ detach: true })
    return "retry"
  }
  // The pending row carries the mode of the latest enqueue, which is the newest producer code during a rolling deploy.
  // Attempts stay with their rows: neither branch moves them.
  // The surviving row takes the higher priority of the two, as a merge of an enqueue does; both rows are locked, and the priority of a pending row only rises.
  if (b.keyMode === "keep") {
    await db.job.find(b.id).comment(toStatementLabel("settle:delete-competitor")).delete()
    await toPending({ priority: Math.max(a.priority, b.priority) })
    return "replaced-pending"
  }
  await db.job.find(a.id).comment(toStatementLabel("settle:delete-claim")).delete()
  if (b.priority < a.priority) {
    await db.job
      .find(b.id)
      .comment(toStatementLabel("settle:raise-competitor"))
      .update({ priority: a.priority })
  }
  return "superseded"
}

/**
 * Returns SQL of the payload of the row `j` of a settlement: the items of its array at `items`, in their order, or the payload as it is without `items`.
 * The worker checks each index against the payload that it claimed, which is still the payload of the row: a claimed batch is sealed, and only the settlement of its claim changes it.
 */
function toKeptPayloadSql(items: number[] | undefined): UntypedExpression {
  if (!items) return sql`${returned.payload}`
  return sql`(select jsonb_agg(e order by i) from jsonb_array_elements(${returned.payload}) with ordinality x(e, i)
    where i - 1 = any(${param(t.array(t.integer), items)}))`
}
