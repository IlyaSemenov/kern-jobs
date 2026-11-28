// The SQL function `enqueue` of the schema: the same jobs and results as the enqueue of the core, its arguments, many rows of one statement, transactions and concurrent producers, and its independence of the search path and the name of the schema.

import { afterEach, beforeEach, describe, expect, test } from "bun:test"

import { identifier, joinSql, param, sql } from "kern-orm/db"
import { waitForLock } from "kern-orm/testing"

import { migrateJobs } from "../migration/migrate"
import {
  atTime,
  type Conn,
  createTestSchema,
  idsOf,
  isPending,
  jobs,
  only,
  type TestSchema,
} from "../test-harness/database"
import { createRandom } from "../test-harness/random"
import { claimPlain } from "../worker/db/claim"
import { bindWorkerDb, schema } from "../worker/db/db"
import * as t from "../worker/db/types"

import { enqueue, enqueueItems, type EnqueueParams } from "./enqueue"
import type { JobTable } from "./job-table"
import { encodeParam } from "./statement"

let testSchema: TestSchema
beforeEach(async () => {
  testSchema = await createTestSchema()
})
afterEach(async () => {
  await testSchema.dispose()
})

/** Names of the arguments of the SQL function. */
type SqlArgName =
  | "task"
  | "payload"
  | "scope"
  | "key"
  | "queue"
  | "key_mode"
  | "run_at"
  | "delay"
  | "max_wait"
  | "max_attempts"
  | "reset_attempts"
  | "priority"
  | "items"
  | "max_items"

/** Arguments of the SQL function by their names, a payload as its JSON text; an absent one is omitted from the call. */
type SqlArgs = Partial<Record<SqlArgName, string | number | boolean | null>>

/** Row of a call of the SQL function, a job that it inserted or updated, with the time of its statement as text. */
interface SqlResult {
  id: string
  created: boolean
  now: string
}

/** Calls a SQL function of a job table, `enqueue` or `enqueue_items`, with the given arguments in named notation, each passed as text of the type of the argument, and returns its rows in their order: the id of each job, whether it created the job, and the time of the statement as text. */
async function callFunction(
  conn: Conn,
  name: "enqueue" | "enqueue_items",
  args: SqlArgs,
  table: JobTable = testSchema.table,
): Promise<SqlResult[]> {
  const names = Object.keys(args) as SqlArgName[]
  const list = joinSql(
    // A parameter without a type takes the type of its argument, which PostgreSQL parses from the text.
    names.map(name => sql`${identifier(name)} => ${encodeParam(args[name])}`),
  )
  return await conn.query`
    select e.id, e.created, statement_timestamp()::text as now
    from ${identifier(table.schemaName, name)}(${list}) with ordinality e(id, created, ord)
    order by e.ord`.select({ id: t.bigintText, created: t.boolean, now: t.text })
}

/** Calls the SQL function `enqueue` as `callFunction` does, and returns its row. */
async function callEnqueue(
  conn: Conn,
  args: SqlArgs,
  table: JobTable = testSchema.table,
): Promise<SqlResult> {
  return only(await callFunction(conn, "enqueue", args, table))
}

/** Calls the SQL function `enqueue_items` as `callFunction` does, and returns its rows. */
async function callEnqueueItems(
  conn: Conn,
  args: SqlArgs,
  table: JobTable = testSchema.table,
): Promise<SqlResult[]> {
  return callFunction(conn, "enqueue_items", args, table)
}

/** Returns the rows of a scope in the order of their ids, with every column that an enqueue sets other than the id and the scope, and its JSON and times as text to compare them exactly. */
async function rowsOf(scope: string) {
  return testSchema.conn.query`
    select task, queue, key, key_mode, payload::text as payload, run_at::text as run_at, not_before::text as not_before,
           window_started_at::text as window_started_at, created_at::text as created_at, attempts, max_attempts, state,
           max_items, sealed, priority
    from ${schema.job} where scope = ${scope} order by id`.select({
    task: t.text,
    queue: t.text.nullable(),
    key: t.text.nullable(),
    key_mode: t.text,
    payload: t.text.nullable(),
    run_at: t.text,
    not_before: t.text.nullable(),
    window_started_at: t.text,
    created_at: t.text,
    attempts: t.integer,
    max_attempts: t.integer,
    state: t.text,
    max_items: t.integer.nullable(),
    sealed: t.boolean,
    priority: t.smallint,
  })
}

describe("the same jobs as the enqueue of the core", () => {
  /** Options of an enqueue in a step, those of the core without the task, the scope, and the time; with `maxItems`, an enqueue of the payload as items. */
  type Options = Omit<EnqueueParams, "task" | "scope" | "now"> & { maxItems?: number }

  /**
   * Step of a sequence that both scopes take:
   * - `enqueue`: an enqueue of task `t`, by the SQL function in scope `sql` and by the core in scope `core` at the time of the statement of the function;
   * - `wait`: moves every time of the rows back by its seconds, as the passing of that time;
   * - `claim`, `fail`, and `complete`: what a worker does to the jobs of a key, without a worker: a claim of its pending jobs, which seals a batch, a return of its earliest active job to pending with `not_before` after its seconds, unless it is not a batch and a pending job of the key exists, and a completion of its active jobs.
   */
  type Step =
    | { enqueue: Options }
    | { wait: number }
    | { claim: string }
    | { fail: string; seconds: number }
    | { complete: string }

  /** Returns the arguments of the SQL function for the options of the core, NULL for an absent option. */
  function toSqlArgs({ payload, maxItems, ...o }: Options): SqlArgs {
    const json = payload === undefined ? null : JSON.stringify(payload)
    return {
      task: "t",
      ...(maxItems === undefined ? { payload: json } : { items: json, max_items: maxItems }),
      scope: "sql",
      key: o.key ?? null,
      queue: o.queue ?? null,
      key_mode: o.mode ?? null,
      run_at: o.runAt?.toISOString() ?? null,
      delay: o.delay ?? null,
      max_wait: o.maxWait ?? null,
      max_attempts: o.maxAttempts ?? null,
      reset_attempts: o.resetAttempts ?? null,
      priority: o.priority ?? null,
    }
  }

  /** Runs a step in both scopes and checks that they give the same result and the same rows. */
  async function runStep(step: Step): Promise<void> {
    if ("enqueue" in step) {
      const { maxItems, ...options } = step.enqueue
      const args = toSqlArgs(step.enqueue)
      const called =
        maxItems === undefined
          ? [await callEnqueue(testSchema.conn, args)]
          : await callEnqueueItems(testSchema.conn, args)
      // No items return no row, so the time of an empty call is that of a statement of its own.
      const now =
        called[0]?.now ??
        (await testSchema.conn.query`select statement_timestamp()::text`.get(t.text))
      const params = { task: "t", scope: "core", ...options }
      const core =
        maxItems === undefined
          ? [await enqueue(atTime(testSchema.conn, now), testSchema.table, params)]
          : await enqueueItems(atTime(testSchema.conn, now), testSchema.table, {
              ...params,
              maxItems,
            })
      expect(called.map(r => r.created)).toEqual(core.map(r => r.created))
      // The rows of the two scopes match by their order, so each result is the row of the same position.
      const [sqlIds, coreIds] = [
        await idsOf(testSchema.conn.query, "sql"),
        await idsOf(testSchema.conn.query, "core"),
      ]
      expect(called.map(r => sqlIds.indexOf(r.id))).toEqual(core.map(r => coreIds.indexOf(r.id)))
    } else if ("wait" in step) {
      const wait = param(t.doublePrecision, step.wait)
      await testSchema.conn.query`
        update ${schema.job} set run_at = run_at - make_interval(secs => ${wait}),
          not_before = not_before - make_interval(secs => ${wait}),
          window_started_at = window_started_at - make_interval(secs => ${wait}),
          created_at = created_at - make_interval(secs => ${wait})`
    } else if ("claim" in step) {
      await testSchema.conn.query`
        update ${schema.job} j set state = 'active', attempts = attempts + 1, sealed = j.max_items is not null,
          claim_id = ${schema.claimSeq.nextval()},
          lease_until = statement_timestamp() + interval '1 hour', locked_by = 'w', locked_at = statement_timestamp()
        where key = ${step.claim} and state = 'pending'
          and not exists (select from ${schema.job} a where a.scope = j.scope and a.queue = j.queue and a.state = 'active')`
    } else if ("fail" in step) {
      const backoff = param(t.doublePrecision, step.seconds)
      await testSchema.conn.query`
        update ${schema.job} j set state = 'pending', claim_id = null, lease_until = null,
          not_before = statement_timestamp() + make_interval(secs => ${backoff}),
          run_at = statement_timestamp() + make_interval(secs => ${backoff}), window_started_at = statement_timestamp()
        where j.id = (select min(a.id) from ${schema.job} a where a.scope = j.scope and a.key = ${step.fail} and a.state = 'active')
          and (j.max_items is not null
               or not exists (select from ${schema.job} p
                              where p.scope = j.scope and p.task = j.task and p.key = j.key and p.state = 'pending' and not p.sealed))`
    } else {
      await testSchema.conn
        .query`delete from ${schema.job} where key = ${step.complete} and state = 'active'`
    }
    expect(await rowsOf("sql")).toEqual(await rowsOf("core"))
  }

  /** Runs the steps in their order, checking both scopes after each. */
  async function runSteps(steps: readonly Step[]): Promise<void> {
    for (const step of steps) await runStep(step)
    expect((await rowsOf("sql")).length).toBeGreaterThan(0)
  }

  /** Returns the time that is the given seconds from the clock of the test. */
  const fromNow = (seconds: number) => new Date(Date.now() + seconds * 1000)

  const debounce = { mode: "debounce", delay: 2, maxWait: 10 } as const

  test("inserts a job by each of its options", async () => {
    await runSteps([
      { enqueue: {} },
      { enqueue: { payload: null } },
      { enqueue: { payload: { a: [1, "x"] }, queue: "q", maxAttempts: 3, delay: 5 } },
      { enqueue: { key: "", runAt: fromNow(-30) } },
      { enqueue: { key: "k", mode: "keep", runAt: fromNow(60) } },
      // The first event of a debounce is due after the smaller of delay and maxWait.
      { enqueue: { key: "d", mode: "debounce", delay: 7, maxWait: 3 } },
    ])
  })

  test("replace takes the payload, the queue, the attempt budget, and the run time, not below the backoff, and keeps or resets the attempts", async () => {
    await runSteps([
      { enqueue: { key: "k", payload: 1, queue: "q", maxAttempts: 5 } },
      { claim: "k" },
      { fail: "k", seconds: 30 },
      { enqueue: { key: "k", payload: 2, queue: null, maxAttempts: 2, delay: 5 } },
      { enqueue: { key: "k", payload: 3, runAt: fromNow(60) } },
      { enqueue: { key: "k", payload: 4, resetAttempts: true } },
    ])
  })

  test("keep keeps the pending job and takes only its key mode", async () => {
    await runSteps([
      { enqueue: { key: "k", payload: 1, queue: "q", maxAttempts: 5, delay: 9 } },
      { claim: "k" },
      { fail: "k", seconds: 3 },
      { enqueue: { key: "k", mode: "keep", payload: 2, queue: "r", maxAttempts: 1, delay: 0 } },
      { enqueue: { key: "k", mode: "keep", resetAttempts: true } },
    ])
  })

  test("debounce postpones the job within its window, never earlier, and another key mode ends the window", async () => {
    await runSteps([
      { enqueue: { key: "k", ...debounce } },
      { wait: 1.5 },
      { enqueue: { key: "k", ...debounce, payload: 2 } },
      // A smaller delay or maxWait does not make the job due earlier.
      { wait: 1 },
      { enqueue: { key: "k", ...debounce, delay: 0, maxWait: 0 } },
      { wait: 6 },
      // The delay would put the run time past the end of the window.
      { enqueue: { key: "k", ...debounce } },
      { enqueue: { key: "k", ...debounce, maxWait: 30 } },
      { enqueue: { key: "k", mode: "replace", delay: 1 } },
      { wait: 5 },
      { enqueue: { key: "k", ...debounce } },
      { enqueue: { key: "k", mode: "keep" } },
      { enqueue: { key: "k", ...debounce, resetAttempts: true } },
    ])
  })

  test("debounce after a failure keeps the window that the failure opened and the run time at the end of its backoff", async () => {
    await runSteps([
      { enqueue: { key: "k", ...debounce } },
      { claim: "k" },
      { fail: "k", seconds: 30 },
      { enqueue: { key: "k", ...debounce } },
      { wait: 4 },
      { enqueue: { key: "k", ...debounce, maxWait: 60 } },
    ])
  })

  test("a merge keeps the higher priority in every key mode, also after a failure", async () => {
    await runSteps([
      { enqueue: { key: "k", priority: 1 } },
      { enqueue: { key: "k", priority: -1 } },
      { enqueue: { key: "k", mode: "keep", priority: 3 } },
      { enqueue: { key: "k", ...debounce, priority: 2 } },
      { enqueue: { key: "k", ...debounce, priority: 5 } },
      { claim: "k" },
      { fail: "k", seconds: 30 },
      { enqueue: { key: "k", priority: -32768 } },
      { enqueue: { key: "k", priority: 32767 } },
    ])
  })

  test("an enqueue while the job of the key is active inserts the next pending job", async () => {
    await runSteps([
      { enqueue: { key: "k", payload: 1 } },
      { claim: "k" },
      { enqueue: { key: "k", mode: "keep", payload: 2 } },
      { enqueue: { key: "k", mode: "keep", payload: 3 } },
      { complete: "k" },
    ])
  })

  for (const seed of [1, 2, 3]) {
    test(`random sequences of enqueues and of the steps of a worker, seed ${seed}`, async () => {
      const random = createRandom(seed)
      const pick = <T>(items: readonly T[]): T => items[random.int(0, items.length - 1)]!
      const keys = ["a", "b", null] as const
      for (let i = 0; i < 120; i++) {
        const kind = random.float()
        const key = pick(["a", "b"])
        if (kind < 0.08) await runStep({ wait: pick([0.5, 1, 2.5, 8]) })
        else if (kind < 0.16) await runStep({ claim: key })
        else if (kind < 0.24) await runStep({ fail: key, seconds: pick([0, 3, 15]) })
        else if (kind < 0.3) await runStep({ complete: key })
        else {
          const mode = pick(["replace", "keep", "debounce", undefined] as const)
          const time =
            mode === "debounce"
              ? { delay: pick([0, 0.5, 2, 10]), maxWait: pick([0, 1, 5, 10]) }
              : pick([{}, { delay: pick([0, 1, 5]) }, { runAt: fromNow(pick([-5, 0, 3, 20])) }])
          await runStep({
            enqueue: {
              key: pick(keys),
              mode,
              ...time,
              payload: pick([undefined, null, { i }]),
              queue: pick([undefined, null, "q1", "q2"]),
              maxAttempts: pick([undefined, 1, 4]),
              resetAttempts: pick([undefined, false, true]),
              priority: pick([undefined, -1, 0, 2]),
            },
          })
        }
      }
    })
  }

  test("enqueue_items appends items, seals and splits batches, and returns a row of each job, as the core does", async () => {
    const batch = { key: "p", maxItems: 3 }
    await runSteps([
      { enqueue: { ...batch, payload: [1], ...debounce } },
      { wait: 1 },
      { enqueue: { ...batch, payload: [2, 3, 3, 4, 5, 6, 7], ...debounce } },
      { enqueue: { ...batch, payload: [] } },
      { enqueue: { ...batch, payload: [1, 2] } },
      { enqueue: { ...batch, key: "q", payload: [1, 2, 3, 4, 5, 6], queue: "q", maxAttempts: 2 } },
      { claim: "p" },
      { enqueue: { ...batch, payload: [7], delay: 5 } },
      { fail: "p", seconds: 30 },
      { enqueue: { ...batch, payload: [8, 9], resetAttempts: true } },
      { enqueue: { ...batch, maxItems: 2, payload: [10, 11, 12] } },
      { complete: "p" },
    ])
  })

  test("enqueue_items raises the open batch that takes items to the higher priority, gives its priority to the new jobs, and leaves a batch that it seals without items", async () => {
    const batch = { key: "p", maxItems: 3 }
    await runSteps([
      { enqueue: { ...batch, payload: [1], priority: 1 } },
      { enqueue: { ...batch, payload: [2], priority: -1 } },
      { enqueue: { ...batch, payload: [3, 4, 5, 6], priority: 2 } },
      { enqueue: { ...batch, maxItems: 2, payload: [7], priority: 4 } },
    ])
  })

  for (const seed of [1, 2, 3]) {
    test(`random sequences of batches and of the steps of a worker, seed ${seed}`, async () => {
      const random = createRandom(seed)
      const pick = <T>(items: readonly T[]): T => items[random.int(0, items.length - 1)]!
      for (let i = 0; i < 80; i++) {
        const kind = random.float()
        const key = pick(["a", "b"])
        if (kind < 0.08) await runStep({ wait: pick([0.5, 1, 2.5, 8]) })
        else if (kind < 0.16) await runStep({ claim: key })
        else if (kind < 0.24) await runStep({ fail: key, seconds: pick([0, 3, 15]) })
        else if (kind < 0.3) await runStep({ complete: key })
        else {
          const mode = pick(["replace", "debounce", undefined] as const)
          const time =
            mode === "debounce"
              ? { delay: pick([0, 0.5, 2, 10]), maxWait: pick([0, 1, 5, 10]) }
              : pick([{}, { delay: pick([0, 1, 5]) }, { runAt: fromNow(pick([-5, 0, 3, 20])) }])
          await runStep({
            enqueue: {
              key,
              maxItems: 3,
              mode,
              ...time,
              payload: Array.from({ length: random.int(0, 7) }, () => i),
              // The step of a claim claims every pending job of a key, which one queue would not allow.
              queue: pick([undefined, null]),
              maxAttempts: pick([undefined, 1, 4]),
              resetAttempts: pick([undefined, false, true]),
              priority: pick([undefined, -1, 0, 2]),
            },
          })
        }
      }
    })
  }
})

describe("arguments", () => {
  test("an argument that is NULL takes its default, as an omitted one: no payload, key, or queue, replace, the time of the statement, 25 attempts, and priority 0", async () => {
    const omitted = await callEnqueue(testSchema.conn, { task: "t" })
    const nulls = await callEnqueue(testSchema.conn, {
      task: "t",
      payload: null,
      key: null,
      queue: null,
      key_mode: null,
      run_at: null,
      delay: null,
      max_wait: null,
      max_attempts: null,
      reset_attempts: null,
      priority: null,
    })
    expect([omitted.created, nulls.created]).toEqual([true, true])
    const rows = await testSchema.conn.query`
      select j.id, scope, payload is null as no_payload, key, queue, key_mode, max_attempts, priority,
             (run_at = window_started_at and run_at = created_at) as at_now
      from ${schema.job} j order by j.id`.select({
      id: t.bigintText,
      scope: t.text,
      no_payload: t.boolean,
      key: t.text.nullable(),
      queue: t.text.nullable(),
      key_mode: t.text,
      max_attempts: t.integer,
      priority: t.smallint,
      at_now: t.boolean,
    })
    const defaults = {
      scope: "",
      no_payload: true,
      key: null,
      queue: null,
      key_mode: "replace",
      max_attempts: 25,
      priority: 0,
      at_now: true,
    }
    expect(rows).toEqual([
      { id: omitted.id, ...defaults },
      { id: nulls.id, ...defaults },
    ])
  })

  test("takes the bounds of the options of the jobs API: delay and max_wait of 1e12 seconds, run_at in the years 1 and 9999, max_attempts of 2^31 − 1, and priorities of -32768 and 32767", async () => {
    const base = { task: "t" }
    await callEnqueue(testSchema.conn, {
      ...base,
      run_at: "0001-01-01T00:00:00Z",
      max_attempts: 2 ** 31 - 1,
      priority: -32768,
    })
    await callEnqueue(testSchema.conn, {
      ...base,
      run_at: "9999-12-31T23:59:59.999999Z",
      priority: 32767,
    })
    await callEnqueue(testSchema.conn, { ...base, delay: 1e12 })
    await callEnqueue(testSchema.conn, {
      ...base,
      key_mode: "debounce",
      delay: 1e12,
      max_wait: 1e12,
    })
    // Outside debounce, max_wait is ignored.
    await callEnqueue(testSchema.conn, { ...base, key_mode: "replace", max_wait: -1 })
    expect(
      await testSchema.conn.query`select count(*)::int from ${schema.job}`.get(t.integer),
    ).toBe(5)
  })

  test("priority is the last input argument, so that a positional call of every earlier argument keeps its meaning", async () => {
    const fn = (name: string) => identifier(testSchema.table.schemaName, name)
    await testSchema.conn.query`
      select ${fn("enqueue")}('t', '1', 's', 'k', 'q', 'keep', null, 5, null, 3, true, 2)`
    await testSchema.conn.query`
      select ${fn("enqueue_items")}('t', '[1]', 4, 's', 'b', null, 'replace', null, null, null, 6, null, null, -1)`
    expect(
      await testSchema.conn.query`
        select key, queue, key_mode, max_attempts, max_items, priority from ${schema.job} order by id`.select(
        {
          key: t.text,
          queue: t.text.nullable(),
          key_mode: t.text,
          max_attempts: t.integer,
          max_items: t.integer.nullable(),
          priority: t.smallint,
        },
      ),
    ).toEqual([
      { key: "k", queue: "q", key_mode: "keep", max_attempts: 3, max_items: null, priority: 2 },
      { key: "b", queue: null, key_mode: "replace", max_attempts: 6, max_items: 4, priority: -1 },
    ])
  })

  test("enqueue_items of an empty array needs no key and returns no row", async () => {
    expect(
      await callEnqueueItems(testSchema.conn, { task: "t", items: "[]", max_items: 3 }),
    ).toEqual([])
  })

  test("rejects a wrong argument with its error, and the table rejects a value over its limit", async () => {
    const base = { task: "t" }
    const debounce = { key_mode: "debounce", delay: 2, max_wait: 10 }
    const cases: [SqlArgs, string, string][] = [
      [{ task: null }, "22004", "task must not be null"],
      [
        { task: "t:failure" },
        "22023",
        "The name of a task must not end with :failure, which names the failure task of a task, got t:failure",
      ],
      [{ ...base, scope: null }, "22004", "scope must not be null: omit it for an unscoped job"],
      [
        { ...base, key_mode: "merge" },
        "22023",
        "key_mode must be replace, keep, or debounce, got merge",
      ],
      [
        { ...base, delay: 1, run_at: "2030-01-01T00:00:00Z" },
        "22023",
        "Pass either delay or run_at, not both",
      ],
      [
        { ...debounce, ...base, delay: null },
        "22023",
        "key_mode debounce takes delay and max_wait, and no run_at",
      ],
      [
        { ...debounce, ...base, max_wait: null },
        "22023",
        "key_mode debounce takes delay and max_wait, and no run_at",
      ],
      [
        { ...base, key_mode: "debounce", max_wait: 10, run_at: "2030-01-01T00:00:00Z" },
        "22023",
        "key_mode debounce takes delay and max_wait, and no run_at",
      ],
      [{ ...base, delay: -1 }, "22023", "delay must be a number of seconds from 0 to 1e12, got -1"],
      [{ ...base, delay: 1e13 }, "22023", "delay must be a number of seconds from 0 to 1e12"],
      [
        { ...base, delay: "NaN" },
        "22023",
        "delay must be a number of seconds from 0 to 1e12, got NaN",
      ],
      [{ ...base, delay: "Infinity" }, "22023", "delay must be a number of seconds from 0 to 1e12"],
      [
        { ...debounce, ...base, max_wait: -1 },
        "22023",
        "max_wait must be a number of seconds from 0 to 1e12, got -1",
      ],
      [
        { ...base, run_at: "infinity" },
        "22023",
        "run_at must be a time in the years 1 to 9999, got infinity",
      ],
      [{ ...base, run_at: "-infinity" }, "22023", "run_at must be a time in the years 1 to 9999"],
      [
        { ...base, run_at: "10000-01-01T00:00:00Z" },
        "22023",
        "run_at must be a time in the years 1 to 9999",
      ],
      [
        { ...base, max_attempts: 0 },
        "22023",
        "max_attempts must be an integer from 1 to 2147483647, got 0",
      ],
      [
        { ...base, priority: 32768 },
        "22023",
        "priority must be an integer from -32768 to 32767, got 32768",
      ],
      [
        { ...base, priority: -32769 },
        "22023",
        "priority must be an integer from -32768 to 32767, got -32769",
      ],
      [{ task: "t".repeat(129) }, "23514", 'violates check constraint "job_task_check"'],
      [{ ...base, scope: "s".repeat(129) }, "23514", 'violates check constraint "job_scope_check"'],
      [{ ...base, key: "k".repeat(1025) }, "23514", 'violates check constraint "job_key_check"'],
      [
        { ...base, queue: "q".repeat(1025) },
        "23514",
        'violates check constraint "job_queue_check"',
      ],
    ]
    for (const [args, code, message] of cases) {
      const outcome = callEnqueue(testSchema.conn, args)
      await expect(outcome).rejects.toMatchObject({ code })
      await expect(outcome).rejects.toThrow(message)
    }
    expect(
      await testSchema.conn.query`select count(*)::int from ${schema.job}`.get(t.integer),
    ).toBe(0)
  })

  test("enqueue_items rejects invalid common and batch arguments", async () => {
    const base = { task: "t", key: "k", items: "[1]", max_items: 3 }
    const cases: [SqlArgs, string, string][] = [
      [{ ...base, task: null }, "22004", "task must not be null"],
      [{ ...base, delay: -1 }, "22023", "delay must be a number of seconds from 0 to 1e12, got -1"],
      [
        { ...base, priority: 32768 },
        "22023",
        "priority must be an integer from -32768 to 32767, got 32768",
      ],
      [
        { ...base, max_items: 0 },
        "22023",
        "max_items must be an integer from 1 to 2147483647, got 0",
      ],
      [{ ...base, max_items: null }, "22023", "max_items must be an integer from 1 to 2147483647"],
      [
        { ...base, items: "[]", max_items: null },
        "22023",
        "max_items must be an integer from 1 to 2147483647",
      ],
      [{ ...base, key: null }, "22023", "A batch requires a key"],
      [{ ...base, key_mode: "keep" }, "22023", "key_mode keep does not apply to a batch"],
      [{ ...base, items: '{"a":1}' }, "22023", "items must be a JSON array"],
      [{ ...base, items: null }, "22023", "items must be a JSON array"],
      [{ ...base, key: "k".repeat(1025) }, "23514", 'violates check constraint "job_key_check"'],
    ]
    for (const [args, code, message] of cases) {
      const outcome = callEnqueueItems(testSchema.conn, args)
      await expect(outcome).rejects.toMatchObject({ code })
      await expect(outcome).rejects.toThrow(message)
    }
    expect(
      await testSchema.conn.query`select count(*)::int from ${schema.job}`.get(t.integer),
    ).toBe(0)
  })

  test("rejects a merge into a pending job of another kind and changes nothing", async () => {
    await callEnqueue(testSchema.conn, { task: "t", key: "plain", payload: "[1]" })
    await callEnqueueItems(testSchema.conn, { task: "t", key: "batch", items: "[1]", max_items: 3 })
    const before = await jobs(testSchema.conn.query)
    const cases: [() => Promise<unknown>, string][] = [
      [
        () =>
          callEnqueueItems(testSchema.conn, {
            task: "t",
            key: "plain",
            items: "[2]",
            max_items: 3,
          }),
        "is not a batch",
      ],
      [
        () => callEnqueue(testSchema.conn, { task: "t", key: "batch", payload: "[2]" }),
        "is a batch",
      ],
    ]
    for (const [call, message] of cases) {
      const outcome = call()
      await expect(outcome).rejects.toMatchObject({ code: "55000" })
      await expect(outcome).rejects.toThrow(message)
    }
    expect(await jobs(testSchema.conn.query)).toEqual(before)
  })
})

describe("many rows of one statement", () => {
  test("enqueues a job for each row, merging the rows of one key one after another, as separate enqueues", async () => {
    const results = await testSchema.conn.query`
      select e.id, e.created
      from (values (1, 'a'), (2, 'a'), (3, null), (4, 'b'), (5, 'a')) v(n, k)
      cross join lateral ${identifier(testSchema.name, "enqueue")}(task => 't', key => v.k, payload => to_jsonb(v.n)) e
      order by v.n`.select({ id: t.bigintText, created: t.boolean })
    const [a, b] = [results[0]!.id, results[3]!.id]
    expect(results.map(r => r.created)).toEqual([true, false, true, true, false])
    expect(results.map(r => r.id)).toEqual([a, a, results[2]!.id, b, a])
    const rows = await testSchema.conn.query`
      select key, payload from ${schema.job} order by id`.select({
      key: t.text.nullable(),
      payload: t.jsonb,
    })
    expect(rows).toEqual([
      { key: "a", payload: 5 },
      { key: null, payload: 3 },
      { key: "b", payload: 4 },
    ])
  })

  test("every row takes the time of the statement that calls the function, not of its transaction, so the debounce of repeated keys keeps the run time of the first", async () => {
    const producer = await testSchema.connect()
    await producer.query`begin`
    await producer.query`select pg_sleep(0.01)`
    const call = await producer.query`
      select statement_timestamp()::text as now, transaction_timestamp()::text as began, count(*)::int as n
      from (
        select ${identifier(testSchema.name, "enqueue")}(task => 't', key => v.k, key_mode => 'debounce', delay => 2, max_wait => 10)
        from (values ('a'), ('a'), ('b')) v(k)
      ) e`
      .select({ now: t.text, began: t.text, n: t.integer })
      .take()
    await producer.query`commit`
    expect(call.n).toBe(3)
    expect(call.now).not.toBe(call.began)
    const rows = await testSchema.conn.query`
      select key, created_at::text as created_at, (run_at - created_at)::text as wait
      from ${schema.job} order by id`.select({
      key: t.text,
      created_at: t.text,
      wait: t.text,
    })
    expect(rows).toEqual([
      { key: "a", created_at: call.now, wait: "00:00:02" },
      { key: "b", created_at: call.now, wait: "00:00:02" },
    ])
  })
})

describe("transactions", () => {
  const W = { worker: "w1", tasks: ["t"], limit: 10, level: 0, now: null }

  test("the job is invisible to workers until the transaction of the caller commits, and a rollback removes it", async () => {
    const producer = await testSchema.connect()
    await producer.query`begin`
    await callEnqueue(producer, { task: "t", key: "rolled-back" })
    expect(await claimPlain(testSchema.conn.query, W)).toEqual([])
    await producer.query`rollback`
    await producer.query`begin`
    const { id } = await callEnqueue(producer, { task: "t", key: "committed" })
    expect(await claimPlain(testSchema.conn.query, W)).toEqual([])
    await producer.query`commit`
    expect((await claimPlain(testSchema.conn.query, W)).map(claim => claim.id)).toEqual([id])
  })

  for (const outcome of ["commit", "rollback"] as const) {
    test(`a producer of a key waits for an uncommitted enqueue of the key, and after its ${outcome} ${outcome === "commit" ? "merges into the job" : "inserts its own"}`, async () => {
      const [first, second] = [await testSchema.connect(), await testSchema.connect()]
      await first.query`begin`
      const a = await callEnqueue(first, { task: "t", key: "k", payload: "1" })
      const event = callEnqueue(second, { task: "t", key: "k", payload: "2" })
      await waitForLock(testSchema.conn, second.pid)
      expect(await isPending(event)).toBe(true)
      await (outcome === "commit" ? first.query`commit` : first.query`rollback`)
      const b = await event
      expect(b.created).toBe(outcome === "rollback")
      expect(b.id === a.id).toBe(outcome === "commit")
      expect(await testSchema.conn.query`select payload from ${schema.job}`.pluck(t.jsonb)).toEqual(
        [2],
      )
    })
  }

  test("keep holds the pending job until the transaction of the caller ends, so a claim skips it", async () => {
    const { id } = await callEnqueue(testSchema.conn, { task: "t", key: "k" })
    const producer = await testSchema.connect()
    await producer.query`begin`
    expect(await callEnqueue(producer, { task: "t", key: "k", key_mode: "keep" })).toMatchObject({
      id,
      created: false,
    })
    expect(await claimPlain(testSchema.conn.query, W)).toEqual([])
    await producer.query`commit`
    expect((await claimPlain(testSchema.conn.query, W)).map(claim => claim.id)).toEqual([id])
  })
})

describe("schema", () => {
  /** Migrates the schema of kern-jobs of a name that needs quotes, beside the schema of the test. */
  async function migrateQuoted(): Promise<JobTable> {
    const table = testSchema.unmigratedTable('Jobs "x"')
    await migrateJobs(testSchema.driver, { schemaName: table.schemaName })
    return table
  }

  test("enqueues into its own schema, whatever the search path of the caller and its temporary table of the same name", async () => {
    const table = await migrateQuoted()
    const caller: Conn = await testSchema.connect()
    await caller.query`set search_path = pg_temp, ${identifier(testSchema.name)}`
    await caller.query`create temporary table job (id bigint, task text)`
    const { id } = await callEnqueue(caller, { task: "t", scope: "tenant" }, table)
    const quoted = await jobs(bindWorkerDb(testSchema.database, table.schemaName).$query)
    expect(quoted.map(job => ({ id: job.id, scope: job.scope }))).toEqual([{ id, scope: "tenant" }])
    expect(await jobs(testSchema.conn.query)).toEqual([])
  })

  test("checks its arguments by the operators of PostgreSQL, whatever operators the search path of the caller gives", async () => {
    const ops = identifier(testSchema.unmigratedTable("ops").schemaName)
    await testSchema.conn.query`create schema ${ops}`
    await testSchema.conn.query`
      create function ${ops}.accept(float8, int) returns boolean language sql immutable return true`
    await testSchema.conn.query`
      create operator ${ops}.>= (leftarg = float8, rightarg = int, function = ${ops}.accept)`
    const caller = await testSchema.connect()
    await caller.query`set search_path = ${ops}, pg_catalog`
    const outcome = callEnqueue(caller, { task: "t", delay: -1 })
    await expect(outcome).rejects.toMatchObject({ code: "22023" })
  })

  test("keeps enqueueing into its table after the schema is renamed", async () => {
    const table = await migrateQuoted()
    const renamed = testSchema.unmigratedTable("renamed")
    await testSchema.conn.query`
      alter schema ${identifier(table.schemaName)} rename to ${identifier(renamed.schemaName)}`
    const { id } = await callEnqueue(testSchema.conn, { task: "t" }, renamed)
    expect(
      (await jobs(bindWorkerDb(testSchema.database, renamed.schemaName).$query)).map(job => job.id),
    ).toEqual([id])
  })
})
