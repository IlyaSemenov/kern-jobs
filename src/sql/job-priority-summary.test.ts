// The view `job_priority_summary`: its columns, and the summary of the pending and active jobs of each priority.

import { afterEach, beforeEach, expect, test } from "bun:test"

import { identifier, joinSql, param, sql, type SqlFragment } from "kern-orm/db"

import { createTestSchema, type TestSchema } from "../test-harness/database"
import { schema } from "../worker/db/db"
import * as t from "../worker/db/types"

let testSchema: TestSchema
beforeEach(async () => {
  testSchema = await createTestSchema()
})
afterEach(() => testSchema.dispose())

test("has the columns of its contract", async () => {
  const rows = await testSchema.conn.query`
    select column_name, data_type from information_schema.columns
    where table_schema = ${testSchema.name} and table_name = 'job_priority_summary' order by ordinal_position`.select(
    {
      column_name: t.text,
      data_type: t.text,
    },
  )
  expect(rows.map(row => [row.column_name, row.data_type])).toEqual([
    ["priority", "smallint"],
    ["due", "bigint"],
    ["oldest_due_seconds", "double precision"],
    ["running", "bigint"],
  ])
})

test("summarizes the pending and active jobs of each priority across every task and scope", async () => {
  // The rows take their times relative to a reference of the clock of the database.
  const reference = param(
    t.timestamptz,
    await testSchema.conn.query`select statement_timestamp()::text`.get(t.text),
  )
  const at = (seconds: number) =>
    sql`${reference} + make_interval(secs => ${param(t.doublePrecision, seconds)})`
  const atOrNull = (seconds: number | undefined) =>
    seconds === undefined ? sql`null` : at(seconds)
  const job = ({
    state,
    priority,
    scope = "",
    task = "a",
    queue = null,
    runAt = -1000,
    notBefore,
    claimId,
    failedAt,
  }: {
    state: "pending" | "active" | "failed"
    priority: number
    scope?: string
    task?: string
    queue?: string | null
    runAt?: number
    notBefore?: number
    claimId?: number
    failedAt?: number
  }) =>
    sql`(${scope}, ${task}, ${queue}, ${state}, ${priority}, 1, 10, ${at(runAt)}, ${atOrNull(notBefore)}, ${at(-1000)}, ${at(-1000)}, ${claimId ?? null}, ${claimId === undefined ? sql`null` : at(-100)}, ${claimId === undefined ? sql`null` : at(60)}, ${atOrNull(failedAt)})`
  const values: SqlFragment[] = [
    // Several tasks and scopes at one priority share its row.
    job({ state: "pending", priority: 0, task: "a", runAt: -10 }),
    job({ state: "pending", priority: 0, task: "b", scope: "tenant", runAt: -40 }),
    job({ state: "active", priority: 0, task: "a", claimId: 1 }),
    job({ state: "active", priority: 0, task: "c", scope: "tenant", claimId: 2 }),
    // Neither a scheduled job nor one in the backoff of a retry is due, and a failed job does not take part.
    job({ state: "pending", priority: 0, task: "a", runAt: 3600 }),
    job({ state: "pending", priority: 0, task: "a", runAt: 120, notBefore: 60 }),
    job({ state: "failed", priority: 0, task: "a", failedAt: -5000 }),
    // Once run_at has passed, the job counts as due even while its queue is busy.
    job({ state: "active", priority: 1, queue: "account", claimId: 3 }),
    job({ state: "pending", priority: 1, queue: "account", runAt: -300 }),
    // A priority with only a running job, or with only jobs that wait for their time, has a row without due jobs.
    job({ state: "active", priority: 2, claimId: 4 }),
    job({ state: "pending", priority: -1, runAt: 3600 }),
    // A priority with only failed jobs has no row.
    job({ state: "failed", priority: 5, failedAt: -50 }),
  ]
  await testSchema.conn.query`
    insert into ${schema.job}
      (scope, task, queue, state, priority, attempts, max_attempts, run_at, not_before, window_started_at, created_at, claim_id, locked_at, lease_until, failed_at)
    values ${joinSql(values)}`
  const rows = await testSchema.conn.query`
    select extract(epoch from statement_timestamp() - ${reference})::float8 as elapsed, s.*
    from ${identifier(testSchema.name, "job_priority_summary")} s order by priority desc`.select({
    elapsed: t.doublePrecision,
    priority: t.smallint,
    due: t.bigintText,
    oldest_due_seconds: t.doublePrecision.nullable(),
    running: t.bigintText,
  })
  const summaries = rows.map(({ elapsed, ...summary }) => ({
    ...summary,
    // An age less the time since the reference, rounded, since the times of the rows and of the statement are of microseconds.
    oldest_due_seconds:
      summary.oldest_due_seconds === null
        ? null
        : Math.round((summary.oldest_due_seconds - elapsed) * 1000) / 1000,
  }))
  expect(summaries).toEqual([
    { priority: 2, due: "0", oldest_due_seconds: null, running: "1" },
    { priority: 1, due: "1", oldest_due_seconds: 300, running: "1" },
    { priority: 0, due: "2", oldest_due_seconds: 40, running: "2" },
    { priority: -1, due: "0", oldest_due_seconds: null, running: "0" },
  ])
})

test("counts a job that becomes due between the start of the transaction and the statement that reads it", async () => {
  await testSchema.conn.query`begin`
  await testSchema.conn.query`
    insert into ${schema.job} (task, max_attempts, run_at, window_started_at, created_at)
    values ('a', 10, transaction_timestamp() + interval '50 milliseconds', transaction_timestamp(), transaction_timestamp())`
  await testSchema.conn.query`select pg_sleep(0.1)`
  const rows = await testSchema.conn.query`
    select priority, due, oldest_due_seconds from ${identifier(testSchema.name, "job_priority_summary")}`.select(
    {
      priority: t.smallint,
      due: t.bigintText,
      oldest_due_seconds: t.doublePrecision.nullable(),
    },
  )
  await testSchema.conn.query`commit`
  expect(rows).toEqual([{ priority: 0, due: "1", oldest_due_seconds: expect.any(Number) }])
  expect(rows[0]!.oldest_due_seconds).toBeGreaterThan(0)
})
