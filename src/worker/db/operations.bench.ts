// Measurements of the SQL core: hot-key upsert churn, claim latency under backlog, idle cycle cost, reaper and fail latency, the cost of failure jobs, and claim cycles by priority with the plans of their statements.
// Run: bun --env-file=.env.test.local src/worker/db/operations.bench.ts [name...], where a name, such as `priorities`, selects the benchmarks to run.

import { type DbSqlQueryTemplate, sql } from "kern-orm"
import { param, type SqlStatement, type StatementExecutor, unsafeSql } from "kern-orm/db"
import { explainStatement } from "kern-orm/testing"

import { enqueue } from "../../sql/enqueue"
import type { KeyMode } from "../../sql/job"
import { createTestSchema, type TestSchema } from "../../test-harness/database"

import {
  type Claim,
  claimCycle,
  claimPlain,
  claimQueued,
  createClaimState,
  peekLevels,
} from "./claim"
import { schema } from "./db"
import { reap } from "./lease"
import { complete, fail } from "./settlement"
import * as t from "./types"

const percentile = (xs: number[], p: number) =>
  [...xs].sort((a, b) => a - b)[Math.min(xs.length - 1, Math.floor(xs.length * p))]!
const fmt = (xs: number[]) =>
  `avg ${(xs.reduce((a, b) => a + b, 0) / xs.length).toFixed(2)} ms, p95 ${percentile(xs, 0.95).toFixed(2)} ms`

async function time<T>(fn: () => Promise<T>): Promise<[number, T]> {
  const t = performance.now()
  const r = await fn()
  return [performance.now() - t, r]
}

async function sizes(testSchema: TestSchema) {
  await testSchema.conn.query`analyze ${schema.job}`
  const table = param(t.text, testSchema.table.name)
  const r = await testSchema.conn.query`
    select pg_relation_size(${table}::regclass) as heap, pg_indexes_size(${table}::regclass) as idx,
           (select n_dead_tup from pg_stat_user_tables where relid = ${table}::regclass) as dead,
           (select n_live_tup from pg_stat_user_tables where relid = ${table}::regclass) as live`
    .select({ heap: t.bigintText, idx: t.bigintText, dead: t.bigintText, live: t.bigintText })
    .take()
  return `heap ${(Number(r.heap) / 1024).toFixed(0)} KiB, indexes ${(Number(r.idx) / 1024).toFixed(0)} KiB, live ${r.live}, dead ${r.dead}`
}

async function hotKey(mode: KeyMode) {
  const testSchema = await createTestSchema()
  const conns = await Promise.all(Array.from({ length: 8 }, () => testSchema.connect()))
  const total = 20_000
  const [ms] = await time(() =>
    Promise.all(
      conns.map(async c => {
        for (let i = 0; i < total / conns.length; i++)
          await enqueue(c, testSchema.table, {
            task: "t",
            key: "hot",
            mode,
            payload: { i },
            runAt: new Date(Date.now() + 60_000),
            delay: 60,
            maxWait: 600,
          })
      }),
    ),
  )
  console.log(
    `hot key ${mode}: ${total} upserts from 8 connections in ${ms.toFixed(0)} ms (${((total / ms) * 1000).toFixed(0)}/s)`,
  )
  console.log(`  before vacuum: ${await sizes(testSchema)}`)
  await testSchema.conn.query`vacuum ${schema.job}`
  console.log(`  after vacuum:  ${await sizes(testSchema)}`)
  await testSchema.dispose()
}

async function claimBacklog() {
  const testSchema = await createTestSchema()
  await testSchema.conn.query`
    insert into ${schema.job} (task, payload, run_at, window_started_at, created_at, max_attempts)
    select 't', '{}', now() + interval '1 day', now(), now(), 25 from generate_series(1, 100000)`
  await testSchema.conn.query`
    insert into ${schema.job} (task, payload, run_at, window_started_at, created_at, max_attempts)
    select 't', '{}', now() - interval '1 second', now(), now(), 25 from generate_series(1, 10000)`
  await testSchema.conn.query`analyze ${schema.job}`
  const lat: number[] = []
  for (let i = 0; i < 200; i++) {
    const [ms, claims] = await time(() =>
      claimPlain(testSchema.conn.query, { level: 0, worker: "w", tasks: ["t"], limit: 4 }),
    )
    lat.push(ms)
    for (const c of claims) await complete(testSchema.db, c)
  }
  console.log(`claimPlain, 100k future + 10k ready plain rows, limit 4: ${fmt(lat)}`)
  await testSchema.dispose()
}

async function queueBacklog(queues: number) {
  const testSchema = await createTestSchema()
  await testSchema.conn.query`
    insert into ${schema.job} (task, queue, payload, run_at, window_started_at, created_at, max_attempts)
    select 't', 'q' || (i % ${queues}::int), '{}', now() - interval '1 second', now(), now(), 25 from generate_series(1, 100000) i`
  await testSchema.conn.query`analyze ${schema.job}`
  const measure = async (label: string) => {
    const lat: number[] = []
    for (let i = 0; i < 100; i++) {
      const [ms, r] = await time(() =>
        claimQueued(testSchema.conn.query, { level: 0, worker: "w", tasks: ["t"] }),
      )
      lat.push(ms)
      if (r.kind === "job") await complete(testSchema.db, r.claim)
    }
    console.log(`claimQueued, 100k ready rows in ${queues} queues, ${label}: ${fmt(lat)}`)
  }
  await measure("all queues free")
  // A long job keeps the first queue busy; its backlog stays ready.
  const busy = await claimQueued(testSchema.conn.query, { level: 0, worker: "long", tasks: ["t"] })
  await measure("first queue busy")
  const cycles: number[] = []
  const workers = Array.from({ length: 8 }, () => testSchema.createDb({ max: 1 }))
  let done = 0
  const [ms] = await time(() =>
    Promise.all(
      workers.map(async (db, wi) => {
        for (let i = 0; i < 25; i++) {
          const [t, claims] = await time(() =>
            claimCycle(testSchema.db.$queryOn(db.$database), {
              worker: `w${wi}`,
              tasks: ["t"],
              slots: 4,
            }),
          )
          cycles.push(t)
          for (const cl of claims) if (await complete(db, cl)) done++
        }
      }),
    ),
  )
  console.log(
    `  8 workers × 25 cycles × 4 slots, queue jobs only: ${done} jobs in ${ms.toFixed(0)} ms; cycle ${fmt(cycles)}`,
  )
  void busy
  await testSchema.dispose()
}

async function idleCycle() {
  const testSchema = await createTestSchema()
  const lat: number[] = []
  for (let i = 0; i < 500; i++) {
    const [ms] = await time(() =>
      claimCycle(testSchema.conn.query, { worker: "w", tasks: ["t"], slots: 4 }),
    )
    lat.push(ms)
  }
  console.log(`idle claim cycle on empty table (1 statement, the peek): ${fmt(lat)}`)
  await testSchema.dispose()
}

async function reapAndFail() {
  const testSchema = await createTestSchema()
  await testSchema.conn.query`
    insert into ${schema.job} (task, key, payload, run_at, window_started_at, created_at, max_attempts)
    select 't', 'k' || i, '{}', now(), now(), now(), 25 from generate_series(1, 1000) i`
  await claimPlain(testSchema.conn.query, {
    level: 0,
    worker: "dead",
    tasks: ["t"],
    limit: 1000,
    defaultLease: 0.001,
  })
  await new Promise(r => setTimeout(r, 10))
  const [ms, reaped] = await time(() => reap(testSchema.conn.query, { limit: 1000 }))
  console.log(
    `reap 1000 expired rows in one statement: ${ms.toFixed(1)} ms (${reaped.length} reaped)`,
  )

  const claims = await claimPlain(testSchema.conn.query, {
    level: 0,
    worker: "w",
    tasks: ["t"],
    limit: 1000,
  })
  for (let i = 0; i < 500; i++)
    await enqueue(testSchema.conn, testSchema.table, { task: "t", key: `k${i + 1}` })
  const lat: number[] = []
  for (const c of claims) {
    const [t] = await time(() => fail(testSchema.db, c, { error: "e", backoff: 10 }))
    lat.push(t)
  }
  console.log(
    `fail transition (4–5 statements in a transaction, half with competitor): ${fmt(lat)}`,
  )
  await testSchema.dispose()
}

/** Claims, a reap, and terminal fails with and without stamps of failure jobs, alternating so that both see the same table. */
async function failureJobs() {
  const testSchema = await createTestSchema()
  const failureMaxAttempts = { t: 25 }
  await testSchema.conn.query`
    insert into ${schema.job} (task, queue, payload, run_at, window_started_at, created_at, max_attempts)
    select 't', case when i % 2 = 0 then 'q' || ((i / 2) % 100) end, '{"id": 1}', now() - interval '1 second', now(), now(), 1
    from generate_series(1, 20000) i`
  await testSchema.conn.query`analyze ${schema.job}`
  const plain = { without: [] as number[], with: [] as number[] }
  const queued = { without: [] as number[], with: [] as number[] }
  for (let i = 0; i < 400; i++) {
    const variant = i % 2 === 0 ? "without" : "with"
    const o = {
      worker: "w",
      tasks: ["t"],
      failureMaxAttempts: variant === "with" ? failureMaxAttempts : {},
    }
    const [p, claims] = await time(() =>
      claimPlain(testSchema.conn.query, { level: 0, ...o, limit: 4 }),
    )
    plain[variant].push(p)
    const [q, r] = await time(() => claimQueued(testSchema.conn.query, { ...o, level: 0 }))
    queued[variant].push(q)
    for (const c of [...claims, ...(r.kind === "job" ? [r.claim] : [])])
      await complete(testSchema.db, c)
  }
  console.log(
    `claimPlain, limit 4, without stamps: ${fmt(plain.without)}; with: ${fmt(plain.with)}`,
  )
  console.log(
    `claimQueued, 100 queues, without stamps: ${fmt(queued.without)}; with: ${fmt(queued.with)}`,
  )
  for (const variant of ["without", "with"] as const) {
    const o = {
      worker: "dead",
      tasks: ["t"],
      failureMaxAttempts: variant === "with" ? failureMaxAttempts : {},
    }
    await claimPlain(testSchema.conn.query, { level: 0, ...o, limit: 1000, defaultLease: 0.001 })
    await new Promise(r => setTimeout(r, 10))
    const [ms, reaped] = await time(() => reap(testSchema.conn.query, { limit: 1000 }))
    console.log(
      `reap 1000 expired rows on their last attempt ${variant} stamps: ${ms.toFixed(1)} ms (${reaped.length} failed)`,
    )
  }
  const fails = { without: [] as number[], with: [] as number[] }
  for (let i = 0; i < 400; i++) {
    const variant = i % 2 === 0 ? "without" : "with"
    const o = {
      worker: "w",
      tasks: ["t"],
      failureMaxAttempts: variant === "with" ? failureMaxAttempts : {},
    }
    const [c] = await claimPlain(testSchema.conn.query, { level: 0, ...o, limit: 1 })
    const [t] = await time(() => fail(testSchema.db, c!, { error: "e", backoff: 10 }))
    fails[variant].push(t)
  }
  console.log(`terminal fail without stamps: ${fmt(fails.without)}; with: ${fmt(fails.with)}`)
  await testSchema.dispose()
}

/** Plan that `explainStatement` explains: the generic plan, which ignores the values of the parameters, or the custom plan, which PostgreSQL makes for them. */
type PlanMode = Parameters<typeof explainStatement>[2]["plan"]

/** Plan of a statement under a plan cache mode: the shared buffers that it read or hit, its execution time, and whether it scans the job table sequentially. */
interface Plan {
  label: string
  mode: PlanMode
  buffers: number
  ms: number
  seqScan: boolean
  /** The plan as the JSON of `EXPLAIN`, printed when a check of it fails. */
  json: unknown
}

/**
 * Explains a statement under the plan of `mode` on the database of a test schema, which rolls back what the statement changes, such as a claim.
 * A driver that prepares its statements runs custom plans for its first executions and may then run a generic plan, when PostgreSQL finds it no costlier than the custom plans, so the benchmark forces each mode; an `int` bound must stay an index condition under the generic plan.
 */
async function explain(
  testSchema: TestSchema,
  statement: SqlStatement,
  mode: PlanMode,
): Promise<Plan> {
  const label = /^\/\* kern-jobs:(\S+) \*\//.exec(statement.text)?.[1] ?? "?"
  const plan = await explainStatement(testSchema.database, statement, { plan: mode })
  return {
    label,
    mode,
    buffers: plan.sharedBlocks,
    ms: plan.executionMs,
    seqScan:
      plan.findNodes(node => node["Node Type"] === "Seq Scan" && node["Relation Name"] === "job")
        .length > 0,
    json: plan.json,
  }
}

/** Formats plans by their labels, buffers, and times. */
const fmtPlans = (plans: Plan[]) =>
  plans
    .map(
      p =>
        `${p.label}${p.mode === "custom" ? " (custom)" : ""} ${p.buffers} buf ${p.ms.toFixed(2)} ms${p.seqScan ? " SEQ" : ""}`,
    )
    .join("; ")

/** Returns a target of the statements of a test schema that counts them and explains each under the plan of each of `modes` before it runs it. */
function createMeasuredTarget(
  testSchema: TestSchema,
  modes: PlanMode[] = [],
): StatementExecutor & { statements: number; plans: Plan[] } {
  const target = {
    statements: 0,
    plans: [] as Plan[],
    async execute(statement: SqlStatement) {
      target.statements++
      for (const mode of modes) target.plans.push(await explain(testSchema, statement, mode))
      return await testSchema.conn.execute(statement)
    },
  }
  return target
}

/** Options of a measurement of claim cycles. */
interface CycleRun {
  slots?: number
  cycles?: number
  tasks?: string[]
  /** Called after each cycle with its claims, which it completes by default. */
  after?: (claims: Claim[]) => Promise<void>
}

/** Runs claim cycles of one worker with its state, prints their time, statements, and claims per cycle, and the plans of the statements of the first cycle. */
async function measureCycles(testSchema: TestSchema, label: string, o: CycleRun = {}) {
  const { slots = 4, cycles = 50, tasks = ["t"] } = o
  const after = o.after ?? (async claims => void (await completeAll(testSchema, claims)))
  const state = createClaimState()
  const first = createMeasuredTarget(testSchema, ["generic"])
  const firstClaims = await claimCycle(
    testSchema.db.$queryOn(first),
    { worker: "w", tasks, slots },
    undefined,
    state,
  )
  await after(firstClaims)
  const lat: number[] = []
  let statements = 0
  let claimed = 0
  for (let i = 0; i < cycles; i++) {
    const counting = createMeasuredTarget(testSchema)
    const [ms, claims] = await time(() =>
      claimCycle(testSchema.db.$queryOn(counting), { worker: "w", tasks, slots }, undefined, state),
    )
    lat.push(ms)
    statements += counting.statements
    claimed += claims.length
    await after(claims)
  }
  console.log(
    `  ${label}: cycle ${fmt(lat)}, ${(statements / cycles).toFixed(2)} statements, ${(claimed / cycles).toFixed(2)} claims per cycle`,
  )
  console.log(`    first cycle: ${fmtPlans(first.plans)}`)
}

/** Completes claims. */
async function completeAll(testSchema: TestSchema, claims: Claim[]) {
  for (const claim of claims) await complete(testSchema.db, claim)
}

/** Inserts `count` pending jobs of task `task` at a priority, due `seconds` from now, with `queues` queues, or without a queue for 0. */
async function insertJobs(
  testSchema: TestSchema,
  o: {
    count: number
    priority: number
    seconds: number
    queues?: number
    task?: string
    prefix?: string
  },
) {
  const queues = o.queues ?? 0
  await testSchema.conn.query`
    insert into ${schema.job} (task, queue, payload, run_at, window_started_at, created_at, max_attempts, priority)
    select ${o.task ?? "t"}, case when ${queues}::int > 0 then ${o.prefix ?? "q"} || (i % greatest(${queues}::int, 1)) end, '{}',
           now() + make_interval(secs => ${o.seconds}::float8), now(), now(), 25, ${o.priority}::smallint
    from generate_series(1, ${o.count}::int) i`
}

/** Returns the statement of the plain form of the peek, which PostgreSQL 18 answers by a skip scan, for the decision between the two forms. */
function plainPeek(query: DbSqlQueryTemplate, tasks: string[]) {
  const top = (queued: boolean) =>
    sql`(select priority from ${schema.job}
         where state = 'pending' and queue is ${unsafeSql(queued ? "not null" : "null")} and run_at <= statement_timestamp()
           and task = any(${param(t.array(t.text), tasks)}) and priority < ${param(t.integer, 32768)}
         order by priority desc limit 1)`
  return query`/* kern-jobs:claim:peek-plain */ select ${top(false)} as plain, ${top(true)} as queued`.select(
    {
      plain: t.smallint.nullable(),
      queued: t.smallint.nullable(),
    },
  )
}

/** Explains the peek and its plain form on the table as it is, and fails when the peek scans the table sequentially under the generic or the custom plan. */
async function comparePeeks(testSchema: TestSchema, label: string, tasks = ["t"]) {
  const recursive = createMeasuredTarget(testSchema, ["generic", "custom"])
  await peekLevels(testSchema.db.$queryOn(recursive), { tasks })
  const plain = createMeasuredTarget(testSchema, ["generic"])
  await plainPeek(testSchema.db.$queryOn(plain), tasks)
  console.log(`  ${label}: ${fmtPlans([...recursive.plans, ...plain.plans])}`)
  const seqScan = recursive.plans.find(p => p.seqScan)
  if (seqScan) {
    console.log(JSON.stringify(seqScan.json, null, 2))
    throw new Error(
      `The peek scans the job table sequentially under the ${seqScan.mode} plan: ${label}`,
    )
  }
}

/** Claim cycles by priority on PostgreSQL of `DATABASE_URL`: the cases of the decision of the claim by levels, each on a table with statistics. */
async function priorities() {
  const version = await (async () => {
    const testSchema = await createTestSchema()
    const v = await testSchema.conn.query`select current_setting('server_version')`.get(t.text)
    await testSchema.dispose()
    return v
  })()
  console.log(`claim cycles by priority, PostgreSQL ${version}:`)

  /** Runs a case on a schema of its own, which `setup` fills before an ANALYZE. */
  const run = async (
    label: string,
    setup: (s: TestSchema) => Promise<void>,
    body: (s: TestSchema) => Promise<void>,
  ) => {
    const testSchema = await createTestSchema()
    await setup(testSchema)
    await testSchema.conn.query`analyze ${schema.job}`
    console.log(`${label}:`)
    await body(testSchema)
    await testSchema.dispose()
  }

  await run(
    "a large ready backlog at -1 and a few ready jobs at 0, of each class",
    async s => {
      await insertJobs(s, { count: 100_000, priority: -1, seconds: -1 })
      await insertJobs(s, { count: 50_000, priority: -1, seconds: -1, queues: 500 })
      await insertJobs(s, { count: 20, priority: 0, seconds: -1 })
      await insertJobs(s, { count: 20, priority: 0, seconds: -1, queues: 20, prefix: "u" })
    },
    async s => {
      await comparePeeks(s, "peek")
      await measureCycles(s, "cycles", { cycles: 20 })
    },
  )
  await run(
    "a large deferred backlog at 0 above ready jobs at -1",
    async s => {
      await insertJobs(s, { count: 100_000, priority: 0, seconds: 86_400 })
      await insertJobs(s, { count: 50_000, priority: 0, seconds: 86_400, queues: 500 })
      await insertJobs(s, { count: 100_000, priority: -1, seconds: -1 })
      await insertJobs(s, { count: 50_000, priority: -1, seconds: -1, queues: 500 })
    },
    async s => {
      await comparePeeks(s, "peek, a priority of deferred jobs only above the ready one")
      await measureCycles(s, "cycles")
    },
  )
  await run(
    "every job deferred: the idle cycle",
    async s => {
      await insertJobs(s, { count: 100_000, priority: 0, seconds: 86_400 })
      await insertJobs(s, { count: 50_000, priority: 0, seconds: 86_400, queues: 500 })
    },
    async s => {
      await comparePeeks(s, "peek")
      await measureCycles(s, "idle cycles", { cycles: 200 })
    },
  )
  for (const levels of [3, 100]) {
    await run(
      `${levels} levels with ready jobs, one of each class at each level, 8 slots`,
      async s => {
        for (let level = 0; level < levels; level++) {
          await insertJobs(s, { count: 1000, priority: level, seconds: -1 })
          await insertJobs(s, {
            count: 1000,
            priority: level,
            seconds: -1,
            queues: 1,
            prefix: `l${level}-`,
          })
        }
      },
      async s => {
        await comparePeeks(s, "peek")
        await measureCycles(s, "cycles, the top level fills the slots", { slots: 8 })
      },
    )
    await run(
      `${levels} levels with one ready job without a queue and one queued at each, 8 slots`,
      async s => {
        for (let level = 0; level < levels; level++) {
          await insertJobs(s, { count: 1, priority: level, seconds: -1 })
          await insertJobs(s, {
            count: 1,
            priority: level,
            seconds: -1,
            queues: 1,
            prefix: `l${level}-`,
          })
        }
      },
      async s => {
        // Each cycle claims at the 4 top levels; the jobs return at their levels for the next cycle.
        await measureCycles(s, "cycles", {
          slots: 8,
          after: async claims => {
            await completeAll(s, claims)
            for (const c of claims) {
              await insertJobs(s, {
                count: 1,
                priority: c.job.priority,
                seconds: -1,
                queues: c.job.queue ? 1 : 0,
                prefix: c.job.queue?.slice(0, -1),
              })
            }
          },
        })
      },
    )
  }
  await run(
    "500 queues, 450 busy and 50 with a head locked by a producer, and an urgent job behind a background head",
    async s => {
      await insertJobs(s, { count: 5000, priority: 0, seconds: -1, queues: 500 })
      await insertJobs(s, { count: 10_000, priority: 0, seconds: -1 })
      await s.conn.query`
        update ${schema.job} j set state = 'active', claim_id = j.id, lease_until = now() + interval '1 hour'
        where j.id in (select distinct on (queue) id from ${schema.job} where queue is not null order by queue, run_at, id)
          and j.queue not in (select 'q' || i from generate_series(0, 49) i)`
      await insertJobs(s, { count: 1, priority: 0, seconds: -2, queues: 1, prefix: "urgent" })
      await insertJobs(s, { count: 1, priority: 1, seconds: -1, queues: 1, prefix: "urgent" })
    },
    async s => {
      const producer = await s.connect()
      await producer.query`begin`
      await producer.query`
        select from ${schema.job} j
        where j.id in (select distinct on (queue) id from ${schema.job} where state = 'pending' and queue in (select 'q' || i from generate_series(0, 49) i) order by queue, run_at, id)
        for update`
      await comparePeeks(s, "peek")
      await measureCycles(s, "cycles")
      await producer.query`rollback`
    },
  )
  for (const above of [3, 100]) {
    await run(
      `500 queues with heads at -1 and jobs of ${above} higher priorities behind them`,
      async s => {
        await insertJobs(s, { count: 500, priority: -1, seconds: -2, queues: 500 })
        for (let p = 0; p < above; p++)
          await insertJobs(s, { count: 500, priority: p, seconds: -1, queues: 500 })
        await insertJobs(s, { count: 10_000, priority: -1, seconds: -1 })
      },
      async s => {
        await comparePeeks(s, "peek")
        // A cycle scans the queues at each level above -1 before it claims at -1; completing a head lets the next job of its queue become the head.
        await measureCycles(s, "cycles", { cycles: 10 })
      },
    )
  }
  await run(
    "200 priorities of deferred jobs above the ready one",
    async s => {
      for (let p = 1; p <= 200; p++) {
        await insertJobs(s, { count: 500, priority: p, seconds: 86_400 })
        await insertJobs(s, { count: 250, priority: p, seconds: 86_400, queues: 50 })
      }
      await insertJobs(s, { count: 10_000, priority: 0, seconds: -1 })
      await insertJobs(s, { count: 5000, priority: 0, seconds: -1, queues: 50 })
    },
    async s => {
      await comparePeeks(s, "peek")
      await measureCycles(s, "cycles")
    },
  )
  for (const [label, priority] of [
    ["above", 1],
    ["at", 0],
  ] as const) {
    await run(
      `a ready backlog of 100k jobs of a task that the worker does not implement, ${label} the priority of its own ready jobs`,
      async s => {
        await insertJobs(s, { count: 100_000, priority, seconds: -2, task: "u" })
        await insertJobs(s, { count: 50_000, priority, seconds: -2, task: "u", queues: 500 })
        await insertJobs(s, { count: 10_000, priority: 0, seconds: -1 })
        await insertJobs(s, { count: 5000, priority: 0, seconds: -1, queues: 50 })
      },
      async s => {
        await comparePeeks(s, "peek")
        await measureCycles(s, "cycles")
      },
    )
  }
  await run(
    "8 workers with 4 slots and 4 producers that enqueue at random priorities of 3 levels",
    async s => {
      await insertJobs(s, { count: 20_000, priority: 0, seconds: -1 })
      await insertJobs(s, { count: 10_000, priority: 0, seconds: -1, queues: 100 })
    },
    async s => {
      let producing = true
      let enqueued = 0
      const producers = Array.from({ length: 4 }, async (_, pi) => {
        const c = await s.connect()
        while (producing) {
          await enqueue(c, s.table, {
            task: "t",
            queue: enqueued % 3 === 0 ? `q${(enqueued + pi) % 100}` : null,
            priority: (enqueued % 3) - 1,
          })
          enqueued++
        }
      })
      const workers = Array.from({ length: 8 }, () => s.createDb({ max: 1 }))
      const lat: number[] = []
      let done = 0
      const [ms] = await time(() =>
        Promise.all(
          workers.map(async (db, wi) => {
            const state = createClaimState()
            for (let i = 0; i < 50; i++) {
              const [t, claims] = await time(() =>
                claimCycle(
                  db.$queryOn(db.$database),
                  { worker: `w${wi}`, tasks: ["t"], slots: 4 },
                  undefined,
                  state,
                ),
              )
              lat.push(t)
              for (const c of claims) if (await complete(db, c)) done++
            }
          }),
        ),
      )
      producing = false
      await Promise.all(producers)
      console.log(
        `  ${done} jobs in ${ms.toFixed(0)} ms while ${enqueued} were enqueued; cycle ${fmt(lat)}`,
      )
    },
  )
}

/** Claim cycles of the shapes of `claimBacklog`, `queueBacklog`, and `idleCycle`, every job at priority 0, for the comparison with the revision before priorities. */
async function defaultPriorityCycles() {
  console.log("claim cycles of the benchmarks before priorities, every job at priority 0:")
  const run = async (label: string, setup: (s: TestSchema) => Promise<void>, o: CycleRun = {}) => {
    const testSchema = await createTestSchema()
    await setup(testSchema)
    await testSchema.conn.query`analyze ${schema.job}`
    await measureCycles(testSchema, label, o)
    await testSchema.dispose()
  }
  await run("100k future + 10k ready plain rows", async s => {
    await insertJobs(s, { count: 100_000, priority: 0, seconds: 86_400 })
    await insertJobs(s, { count: 10_000, priority: 0, seconds: -1 })
  })
  for (const queues of [3, 1000]) {
    await run(`100k ready rows in ${queues} queues`, s =>
      insertJobs(s, { count: 100_000, priority: 0, seconds: -1, queues }),
    )
  }
  await run("empty table", async () => {}, { cycles: 500 })
}

const benchmarks: Record<string, () => Promise<void>> = {
  hotKey: async () => {
    for (const mode of ["replace", "keep", "debounce"] as KeyMode[]) await hotKey(mode)
  },
  claimBacklog,
  queueBacklog: async () => {
    await queueBacklog(3)
    await queueBacklog(1000)
  },
  idleCycle,
  reapAndFail,
  failureJobs,
  defaultPriorityCycles,
  priorities,
}
const selected = process.argv.slice(2)
for (const [name, run] of Object.entries(benchmarks)) {
  if (selected.length === 0 || selected.includes(name)) await run()
}
