// PostgreSQL restart and crash recovery under running worker processes, a reaper process, and a listening worker, on a private temporary cluster.

import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"

import type { Driver } from "kern-orm/db"

import { checkJobSchema, migrateJobs } from "../../migration/migrate"
import { enqueue } from "../../sql/enqueue"
import { startTemporaryCluster, type TemporaryCluster } from "../../test-harness/cluster"
import { createTestSchema, sleep, type TestSchema } from "../../test-harness/database"
import { claimPlain } from "../db/claim"
import { schema, type WorkerDb } from "../db/db"
import { reap } from "../db/lease"
import * as t from "../db/types"
import { recordEvents, startTestWorker, watchDriver } from "../test-harness"

import type { WorkerConfig } from "./worker"

let cluster: TemporaryCluster
beforeAll(() => {
  cluster = startTemporaryCluster(54329)
})
afterAll(() => {
  // The cluster is missing when it failed to start.
  cluster?.stop()
})

interface Event {
  t: number
  w: string
  ev: string
  [k: string]: any
}

/** Counts the jobs left, retrying while the server is unavailable; the pool reconnects after the restart. */
async function countJobs(db: WorkerDb, driver: Driver): Promise<number> {
  for (;;) {
    try {
      return await db.$queryOn(driver)`select count(*)::int from ${schema.job}`.get(t.integer)
    } catch {
      await sleep(100)
    }
  }
}

/** Runs `fn` until it succeeds, while the server is unavailable. */
async function retrying<T>(fn: () => PromiseLike<T>, timeoutMs = 10_000): Promise<T> {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    try {
      return await fn()
    } catch (e) {
      if (Date.now() > deadline) throw e
      await sleep(100)
    }
  }
}

const readEvents = (log: string): Event[] =>
  existsSync(log)
    ? readFileSync(log, "utf8")
        .trim()
        .split("\n")
        .filter(Boolean)
        .map(x => JSON.parse(x))
    : []

describe("reaper after a restart", () => {
  test("pg_ctl restart -m fast: the reaper reconnects and returns jobs that expire after the restart", async () => {
    const testSchema: TestSchema = await createTestSchema(cluster.url)
    const log = join(cluster.dir, "reaper.jsonl")
    const cfg: WorkerConfig = {
      id: "reaper",
      role: "reaper",
      schemaName: testSchema.name,
      mainUrl: cluster.url,
      heartbeatUrl: cluster.url,
      log,
      tasks: ["t"],
      slots: 0,
      lease: 1,
      heartbeatMs: 300,
      marginMs: 300,
      handlerMs: 0,
      honorAbort: true,
      pollMs: 100,
    }
    const proc = Bun.spawn(["bun", join(import.meta.dir, "worker.ts")], {
      env: { ...process.env, FAULT_CONFIG: JSON.stringify(cfg) },
      stdout: "inherit",
      stderr: "inherit",
    })
    try {
      const deadline = Date.now() + 10_000
      while (!readEvents(log).some(e => e.ev === "ready") && Date.now() < deadline) await sleep(50)
      const restartedAt = Date.now()
      cluster.restart("fast")
      // Jobs of a dead worker whose leases expire after the restart.
      await retrying(
        () =>
          testSchema.db.$queryOn(testSchema.driver)`
            insert into ${schema.job} (task, payload, run_at, window_started_at, created_at, max_attempts)
            select 't', '{}', now(), now(), now(), 25 from generate_series(1, 5)`,
      )
      const claims = await claimPlain(testSchema.db.$queryOn(testSchema.driver), {
        level: 0,
        worker: "dead",
        tasks: ["t"],
        limit: 5,
        defaultLease: 0.2,
      })
      expect(claims).toHaveLength(5)
      const until = Date.now() + 10_000
      let pending = 0
      while (Date.now() < until) {
        pending = await testSchema.db.$queryOn(testSchema.driver)`
          select count(*)::int from ${schema.job} where state = 'pending'`.get(t.integer)
        if (pending === 5) break
        await sleep(100)
      }
      const reapedAt = readEvents(log).findLast(e => e.ev === "reap")?.t
      console.log(
        `reaper after restart -m fast: ${pending} of 5 returned, ` +
          `${reapedAt ? `${reapedAt - restartedAt} ms after the restart` : "never"}, process alive: ${proc.exitCode == null}`,
      )
      expect(proc.exitCode).toBeNull()
      expect(pending).toBe(5)
    } finally {
      proc.kill(9)
      await testSchema.dispose()
    }
  }, 30_000)
})

describe("listening worker after a restart", () => {
  test("pg_ctl restart -m fast: the worker listens again, and a job that commits while it is idle starts long before its poll", async () => {
    const testSchema: TestSchema = await createTestSchema(cluster.url)
    await migrateJobs(testSchema.driver, { schemaName: testSchema.name, notifications: true })
    const log = recordEvents()
    const watched = watchDriver(testSchema.driver)
    // The peeks sent when the subscription took effect again, read as the worker reports it, before its wake.
    let sentAtRelisten: number | undefined
    const worker = startTestWorker(testSchema, {
      driver: watched.driver,
      tasks: { t: { handler: () => {} } },
      pollInterval: 30,
      checkSchema: database => checkJobSchema(database, testSchema.name),
      onEvent(event) {
        if (event.type === "listening" && log.all("listening").length === 1) {
          sentAtRelisten = watched.peeks
        }
        log.onEvent(event)
      },
    })
    try {
      await watched.idle(worker)
      cluster.restart("fast")
      await log.waitFor("listening", () => sentAtRelisten !== undefined, 20_000)
      // The claim cycle of the wake of the new subscription has ended, so the next one is of the notification.
      await watched.cycleEnded(sentAtRelisten!)
      // The connection of the test schema was lost with the restart.
      const producer = await testSchema.connect()
      const job = await enqueue(producer, testSchema.table, { task: "t" })
      const committedAt = Date.now()
      await log.waitFor("start", e => e.claim.id === job.id, 5000)
      console.log(
        `listening after restart -m fast: job started ${Date.now() - committedAt} ms after its commit; events: ${log.events
          .map(e => e.type)
          .filter(type => /^(listen|claim-error|heartbeat-(error|recovered)|start$)/.test(type))
          .join(", ")}`,
      )
      expect(watched.payloads).toContain(testSchema.name)
    } finally {
      await worker.stop({ abortAfter: 0 })
      await testSchema.dispose()
    }
  }, 60_000)
})

describe("PostgreSQL restart under load", () => {
  for (const mode of ["fast", "immediate"] as const) {
    test(`pg_ctl restart -m ${mode}: every job completes, workers recover`, async () => {
      const testSchema: TestSchema = await createTestSchema(cluster.url)
      await testSchema.conn.query`
        insert into ${schema.job} (task, queue, key, payload, run_at, window_started_at, created_at, max_attempts)
        select 't', case when i % 3 = 0 then 'q' || (i % 5) end, case when i % 3 = 1 then 'k' || i end,
               to_jsonb(i), now(), now(), now(), 25
        from generate_series(1, 300) i`
      const ids = new Set(
        await testSchema.conn.query`select id from ${schema.job}`.pluck(t.bigintText),
      )
      const observer = testSchema.createDriver({ max: 2 })

      const logs = ["a", "b", "c"].map(id => join(cluster.dir, `${mode}-${id}.jsonl`))
      const procs = ["a", "b", "c"].map((id, i) => {
        const cfg: WorkerConfig = {
          id,
          role: "worker",
          schemaName: testSchema.name,
          mainUrl: cluster.url,
          heartbeatUrl: cluster.url,
          log: logs[i]!,
          tasks: ["t"],
          slots: 2,
          lease: 2,
          heartbeatMs: 300,
          marginMs: 500,
          handlerMs: 30,
          honorAbort: true,
          pollMs: 10,
        }
        return Bun.spawn(["bun", join(import.meta.dir, "worker.ts")], {
          env: { ...process.env, FAULT_CONFIG: JSON.stringify(cfg) },
          stdout: "inherit",
          stderr: "inherit",
        })
      })
      let reaping = true
      const reaper = (async () => {
        while (reaping) {
          try {
            await reap(testSchema.db.$queryOn(observer))
          } catch {}
          await sleep(200)
        }
      })()

      await sleep(800)
      const restartedAt = Date.now()
      cluster.restart(mode)
      const downMs = Date.now() - restartedAt

      const deadline = Date.now() + 60_000
      while ((await countJobs(testSchema.db, observer)) > 0 && Date.now() < deadline)
        await sleep(200)
      const left = await countJobs(testSchema.db, observer)
      reaping = false
      await reaper
      const alive = procs.every(p => p.exitCode == null)
      for (const p of procs) p.kill(9)

      const events: Event[] = logs.flatMap(readEvents)
      const outcomes = (outcome: string) =>
        events.filter(e => e.ev === "settled" && e.outcome === outcome).map(e => e.id)
      const completed = outcomes("completed")
      const unknown = outcomes("unknown")
      const starts = new Map<string, number>()
      for (const e of events) if (e.ev === "start") starts.set(e.id, (starts.get(e.id) ?? 0) + 1)
      const duplicates = [...starts.values()].filter(n => n > 1).length
      const errors = (ev: string) => events.filter(e => e.ev === ev).length
      const recoveredAt = Math.min(
        ...events.filter(e => e.t > restartedAt + downMs && e.ev === "start").map(e => e.t),
      )
      console.log(
        `restart -m ${mode}: server down ${downMs} ms, first start after restart +${recoveredAt - restartedAt} ms, ` +
          `${completed.length} completions and ${unknown.length} of unknown outcome, ` +
          `${duplicates} jobs started more than once, errors: ${errors("claim-error")} claim, ` +
          `${errors("settle-error")} settlement, ${errors("heartbeat-error")} heartbeat; ` +
          `${outcomes("fenced").length + outcomes("lost").length} fenced or lost`,
      )
      expect(left).toBe(0)
      expect(alive).toBe(true)
      // Every job completed, and none twice: a completion of unknown outcome may be the one that applied.
      expect(new Set([...completed, ...unknown])).toEqual(ids)
      expect(new Set(completed).size).toBe(completed.length)
      expect([...outcomes("error"), ...outcomes("abandoned")]).toEqual([])
      await testSchema.dispose()
    }, 90_000)
  }
})
