// SQL for inserting a failure job, with the `JobFailure` of a terminal failure as its payload and the attempt budget of the failure job that the claim of the source job recorded.

import {
  aliasOf,
  columnNameOf,
  joinSql,
  type NamedRows,
  param,
  sql,
  type UntypedExpression,
} from "kern-orm"

import { FAILURE_TASK_SUFFIX, type FailureReason } from "../../task/failure"

import { declareRows } from "./base"
import { job } from "./tables/job"
import * as t from "./types"

/** Rows of a statement that fails jobs, which `insertFailureJobsSql` inserts the failure jobs of: the columns of the job table after the fail, and the claim id that the fail cleared. */
export const failedJobRows = declareRows({ ...job.columns, failedClaimId: t.bigintText })

/** Rows of `failedJobRows` under a name of a statement. */
export type FailedJobRows = NamedRows<typeof failedJobRows>

/**
 * SQL of the `JobFailure` of the failed row of `s`, built from the stored row so that it records what the table committed: the payload as stored rather than as a handler may have changed it, ids as text, and the time in UTC whatever `TimeZone` and `DateStyle`.
 * The top-level `payload` is omitted for a row whose payload is SQL NULL, while a JSON `null` stays; stripping nulls in general would also drop the nulls inside the payload.
 */
function jobFailureSql(s: FailedJobRows, reason: FailureReason): UntypedExpression {
  return sql`jsonb_build_object(
      'id', ${s.failedClaimId}::text,
      'reason', ${param(t.text, reason)},
      'error', jsonb_build_object('message', ${s.lastError}),
      'failedAt', to_char(${s.failedAt} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
      'job', jsonb_build_object(
        'id', ${s.id}::text, 'task', ${s.task}, 'scope', nullif(${s.scope}, ''), 'attempt', ${s.attempts},
        'maxAttempts', ${s.maxAttempts}, 'priority', ${s.priority}, 'key', ${s.key}, 'queue', ${s.queue}))
    || case when ${s.payload} is null then '{}'::jsonb else jsonb_build_object('payload', ${s.payload}) end`
}

/** Job table under the alias `f` of the failure jobs that `insertFailureJobsSql` inserts. */
const inserted = aliasOf(job, "f")

/** Columns of a failure job that `insertFailureJobsSql` inserts, in the order of its select. */
const insertedColumns = joinSql(
  (
    [
      "task",
      "scope",
      "payload",
      "runAt",
      "windowStartedAt",
      "createdAt",
      "maxAttempts",
      "priority",
    ] as const
  ).map(key => columnNameOf(inserted[key])),
)

/**
 * SQL of the statement, for a data-modifying CTE, that inserts a failure job for each row of `s` that became failed with the stamp of its claim.
 * The failure job is a fresh pending job of the failure task of the task of the failed job, with the stamped attempt budget and the scope and the priority of the failed job, due at its failure, without a key or a queue: a null key and queue cannot meet the unique indexes of pending keys and active queues, so the insert never conflicts.
 * The stamp of an inactive row is ignored, so only the stamp that the failed claim wrote counts: the fail reads it from the row that it changes from active.
 */
export function insertFailureJobsSql(s: FailedJobRows, reason: FailureReason): UntypedExpression {
  return sql`insert into ${inserted} (${insertedColumns})
     select ${s.task} || ${param(t.text, FAILURE_TASK_SUFFIX)}, ${s.scope}, ${jobFailureSql(s, reason)}, ${s.failedAt}, ${s.failedAt}, ${s.failedAt}, ${s.failureMaxAttempts}, ${s.priority}
     from ${s}
     where ${s.state} = 'failed' and ${s.failureMaxAttempts} is not null`
}
