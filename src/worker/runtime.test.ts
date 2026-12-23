// Worker runtime: the drivers it runs on, a failed release of a connection, the check of its schema before it claims and reaps, its state and readiness, slots taken until settlement, the notifications that wake it between its polls, its subscription to them, and its poll intervals by the state of the subscription, a long settlement beside the heartbeat of other jobs, zombies of reclaimed jobs, lease origins of claims, heartbeats one at a time, claiming only with a working heartbeat, aborts of lost and unconfirmed leases, the jobs of a previous worker of an id and a worker whose id a running one holds, retries, terminal and unprintable errors, partial failures of batches, and stopping.

import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import * as timers from "node:timers/promises"

import {
  type Connection,
  type Driver,
  identifier,
  ListenNotSupportedError,
  QueryError,
  queryOn,
  sql,
} from "kern-orm/db"
import { nodePostgresDriver } from "kern-orm/db/node-postgres"
import { waitForLockedStatement } from "kern-orm/testing"
import pg from "pg"

import { checkJobSchema, migrateJobs } from "../migration/migrate"
import { defineSchedule, toWorkerSchedule } from "../schedule/schedule"
import { enqueue, enqueueItems, enqueueMany } from "../sql/enqueue"
import { toStatementLabel } from "../sql/statement"
import { BatchItemsError, RetryError, TerminalError } from "../task/errors"
import { defineTask } from "../task/task"
import {
  createTestDriver,
  createTestSchema,
  databaseUrl,
  getStatementLabel,
  isPending,
  jobs,
  only,
  pauseAt,
  sleep,
  type TestSchema,
  waitForPause,
} from "../test-harness/database"

import { claimPlain, claimQueued } from "./db/claim"
import { schema } from "./db/db"
import * as t from "./db/types"
import { type Proxy, proxyTo } from "./faults/proxy"
import { HandlerAbort } from "./heartbeat"
import { notificationChannel } from "./notifications"
import type { RuntimeOptions, WorkerTask } from "./runtime"
import { defaultPollIntervals } from "./start"
import {
  createAcquireOnlyDriver,
  type EventLog,
  reapNow,
  recordEvents,
  startTestWorker,
  stopTestWorkers,
  terminateBackends,
  testTimings,
  watchDriver,
} from "./test-harness"

let testSchema: TestSchema
const proxies: Proxy[] = []
beforeEach(async () => {
  testSchema = await createTestSchema()
})
afterEach(async () => {
  for (const open of openAll.splice(0)) open()
  await stopTestWorkers()
  await Promise.all(proxies.splice(0).map(p => p.close()))
  await testSchema.dispose()
})

const far = () => new Date(Date.now() + 3600_000)

/** Seconds after its run time within which a job that a worker has seen must be claimed, far below the poll interval of the tests of the next run time. */
const dueWindow = 1

/** Enqueues a job of task `t` due `delay` seconds after its statement. */
const enqueueDue = (delay: number) =>
  enqueue(testSchema.conn, testSchema.table, { task: "t", delay })

/** Waits for the start of job `id`, due within the 10 seconds of `waitFor`, far below the poll interval of the workers of these tests, and checks by its claim lag, which the database measures, that it was claimed within `dueWindow` after its run time. */
async function expectStartAtRunTime(log: EventLog, due: { id: string }): Promise<void> {
  const { claim } = await log.waitFor("start", e => e.claim.id === due.id)
  expect(claim.lag).toBeGreaterThanOrEqual(0)
  expect(claim.lag).toBeLessThan(dueWindow)
}
const { lease, heartbeatInterval: interval } = testTimings

/** Openers of the gates of every test, which the teardown opens so that the workers can stop. */
const openAll: (() => void)[] = []

/** Handlers that wait until the test opens their gate by claim id, ignoring the abort unless `honorAbort`. */
function createGates(o: { honorAbort?: boolean } = {}) {
  const gates = new Map<string, PromiseWithResolvers<void>>()
  const gate = (claimId: string) => {
    let g = gates.get(claimId)
    if (!g) gates.set(claimId, (g = Promise.withResolvers()))
    return g
  }
  openAll.push(() => {
    for (const g of gates.values()) g.resolve()
  })
  const task: WorkerTask = {
    async handler(job, { signal }) {
      const g = gate(job.claimId!)
      if (o.honorAbort) {
        await Promise.race([
          g.promise,
          new Promise<never>((_, reject) =>
            signal.addEventListener("abort", () => reject(signal.reason)),
          ),
        ])
      } else await g.promise
    },
  }
  return { task, open: (claimId: string) => gate(claimId).resolve() }
}

/**
 * Heartbeat driver over `base` whose connections record the text of each statement in `texts` when it is sent and in `answered` when it succeeds, and reject its `heartbeat:ping` statement with a `QueryError` at once while `failing` is set.
 * `released` resolves once a connection is released.
 */
function createWatchedHeartbeat(base: Driver) {
  const released = Promise.withResolvers<void>()
  const watched = {
    texts: [] as string[],
    answered: [] as string[],
    failing: false,
    driver: base,
    released: released.promise,
  }
  watched.driver = {
    ...base,
    async acquire(): Promise<Connection> {
      const connection = await base.acquire()
      return {
        execute(statement) {
          watched.texts.push(statement.text)
          if (watched.failing && statement.text.includes(toStatementLabel("heartbeat:ping")))
            return Promise.reject(new QueryError("canceling statement", { code: "57014" }))
          return connection.execute(statement).then(result => {
            watched.answered.push(statement.text)
            return result
          })
        },
        executeScript: text => connection.executeScript(text),
        release: async () => {
          await connection.release()
          released.resolve()
        },
      }
    },
  }
  return watched
}

/** Driver of the heartbeat through a proxy. */
async function proxiedHeartbeat() {
  const { proxy, url } = await proxyTo(databaseUrl())
  proxies.push(proxy)
  return { proxy, source: createTestDriver(url, testSchema.name, { max: 1 }) }
}

describe("drivers", () => {
  test("a worker completes and retries jobs on a driver of node-postgres", async () => {
    const driver = nodePostgresDriver(new pg.Pool({ connectionString: databaseUrl(), max: 3 }))
    try {
      const completed = await enqueue(testSchema.conn, testSchema.table, { task: "complete" })
      const retried = await enqueue(testSchema.conn, testSchema.table, { task: "retry" })
      const log = recordEvents()
      startTestWorker(testSchema, {
        driver,
        concurrency: 2,
        tasks: {
          complete: { handler: () => {} },
          retry: {
            handler: () => {
              throw new Error("boom")
            },
            backoff: () => 100,
          },
        },
        onEvent: log.onEvent,
      })
      const outcomes = await Promise.all(
        [completed, retried].map(j => log.waitFor("settled", e => e.claim.id === j.id)),
      )
      expect(outcomes.map(e => e.outcome)).toEqual(["completed", "retry"])
      const rows = await jobs(testSchema.conn.query)
      expect(rows.map(row => [row.id, row.state, row.attempts, row.lastError])).toEqual([
        [retried.id, "pending", 1, "boom"],
      ])
    } finally {
      // The pool waits for the heartbeat connection that the worker holds until it stops.
      await stopTestWorkers()
      await driver.close()
    }
  })
  test.each(["postgres.js", "node-postgres"])(
    "a failed release of the connection of fail on %s is reported without changing the outcome of the settlement",
    async client => {
      const pool =
        client === "postgres.js"
          ? testSchema.driver
          : nodePostgresDriver(new pg.Pool({ connectionString: databaseUrl(), max: 2 }))
      const job = await enqueue(testSchema.conn, testSchema.table, { task: "retry" })
      const releaseError = new Error("release failed")
      const driver: Driver = {
        ...pool,
        async acquire() {
          const connection = await pool.acquire()
          return {
            ...connection,
            async release() {
              await connection.release()
              throw releaseError
            },
          }
        },
      }
      const log = recordEvents()
      try {
        startTestWorker(testSchema, {
          driver,
          heartbeatSource: testSchema.driver,
          tasks: {
            retry: {
              handler: () => {
                throw new Error("boom")
              },
              backoff: () => 100,
            },
          },
          onEvent: log.onEvent,
        })
        const settled = await log.waitFor("settled", e => e.claim.id === job.id)
        expect([settled.outcome, log.all("release-error").map(e => e.error)]).toEqual([
          "retry",
          [releaseError],
        ])
        // The driver released the connection before the failure, so the pool gives it to the next statement.
        expect(await queryOn(pool)`select 1`.get(t.integer)).toBe(1)
      } finally {
        await stopTestWorkers()
        if (pool !== testSchema.driver) await pool.close()
      }
    },
  )
})

describe("schema check", () => {
  test("a worker claims and reaps nothing until the check of its schema passes, and checks again after the poll interval", async () => {
    // A job of a dead worker whose lease expired: the reaper returns it, and the worker then claims it.
    const hourAgo = new Date(Date.now() - 3600_000)
    const job = await enqueue(testSchema.conn, testSchema.table, { task: "t", now: hourAgo })
    await claimPlain(testSchema.conn.query, {
      level: 0,
      worker: "dead",
      tasks: ["t"],
      defaultLease: 10,
      limit: 1,
      now: hourAgo,
    })
    const log = recordEvents()
    const failure = new Error("the schema is behind")
    let checks = 0
    let statements = 0
    let statementsBeforePass: number | undefined
    startTestWorker(testSchema, {
      // Claims and the reaper run on the pool, and the heartbeat on a connection that it reserves.
      driver: {
        ...testSchema.driver,
        execute(statement) {
          statements++
          return testSchema.driver.execute(statement)
        },
      },
      tasks: { t: { handler: () => {} } },
      reaper: { interval: 0.02, limit: 10 },
      async checkSchema() {
        if (++checks <= 2) throw failure
        statementsBeforePass = statements
        return { notifications: false }
      },
      onEvent: log.onEvent,
    })
    const settled = await log.waitFor("settled", e => e.claim.id === job.id)
    expect([settled.outcome, settled.claim.job.attempts]).toEqual(["completed", 2])
    expect(log.all("schema-error").map(e => e.error)).toEqual([failure, failure])
    expect([checks, statementsBeforePass]).toEqual([3, 0])
  })

  test("a stop during the check of the schema waits for it, and the worker then neither claims, nor reaps, nor listens", async () => {
    // A job of a dead worker whose lease expired, which a reaper would return, and a pending job to claim.
    const hourAgo = new Date(Date.now() - 3600_000)
    await enqueue(testSchema.conn, testSchema.table, { task: "t", now: hourAgo })
    await claimPlain(testSchema.conn.query, {
      level: 0,
      worker: "dead",
      tasks: ["t"],
      defaultLease: 10,
      limit: 1,
      now: hourAgo,
    })
    await enqueue(testSchema.conn, testSchema.table, { task: "t" })
    const log = recordEvents()
    const checking = Promise.withResolvers<void>()
    const checked = Promise.withResolvers<void>()
    openAll.push(() => checked.resolve())
    let statements = 0
    let listens = 0
    const heartbeatSource = testSchema.createDriver({ max: 1 })
    const worker = startTestWorker(testSchema, {
      driver: {
        ...testSchema.driver,
        execute(statement) {
          statements++
          return testSchema.driver.execute(statement)
        },
        listen(channel, handlers) {
          listens++
          return testSchema.driver.listen(channel, handlers)
        },
      },
      heartbeatSource,
      tasks: { t: { handler: () => {} } },
      reaper: { interval: 0.02, limit: 10 },
      async checkSchema() {
        checking.resolve()
        await checked.promise
        return { notifications: true }
      },
      onEvent: log.onEvent,
    })
    await checking.promise
    let stopped = false
    const stop = worker.stop().then(() => (stopped = true))
    await sleep(20)
    expect(stopped).toBe(false)
    checked.resolve()
    await stop
    expect([statements, listens, log.all("reap"), log.all("start")]).toEqual([0, 0, [], []])
    expect((await jobs(testSchema.conn.query)).map(job => job.state)).toEqual(["active", "pending"])
    // The pool of one connection gives it once the heartbeat has released it.
    expect(await queryOn(heartbeatSource)`select 1`.get(t.integer)).toBe(1)
  })
})

describe("state", () => {
  test("a worker is starting until it has checked its schema and its first successful claim cycle has returned, then ready, stopping, and stopped", async () => {
    const resume = await pauseAt(testSchema.conn, "claim_peek")
    const checked = Promise.withResolvers<void>()
    openAll.push(() => checked.resolve())
    let resolved = false
    const worker = startTestWorker(testSchema, {
      driver: testSchema.createDriver({ pauses: ["claim_peek"] }),
      heartbeatSource: testSchema.createDriver({ max: 1 }),
      tasks: { t: { handler: () => {} } },
      checkSchema: () => checked.promise.then(() => ({ notifications: false })),
    })
    void worker.ready.then(() => (resolved = true))
    await sleep(50)
    const whileChecking = worker.state
    checked.resolve()
    // The activity of a backend shows the start of the text of its statement, where the pause point of the peek is not.
    await waitForLockedStatement(testSchema.conn, `/* ${toStatementLabel("claim:peek")} */`)
    const whileClaiming = [worker.state, resolved]
    await resume()
    await worker.ready
    expect([whileChecking, whileClaiming, worker.state]).toEqual([
      "starting",
      ["starting", false],
      "ready",
    ])
    const stop = worker.stop()
    expect(worker.state).toBe("stopping")
    await stop
    expect(worker.state).toBe("stopped")
  })

  test("a worker without tasks becomes ready after one statement on its pool and sends no claim statement", async () => {
    const statements: string[] = []
    const worker = startTestWorker(testSchema, {
      driver: {
        ...testSchema.driver,
        execute(statement) {
          statements.push(statement.text)
          return testSchema.driver.execute(statement)
        },
      },
      tasks: {},
    })
    await worker.ready
    // Claim cycles would run every poll interval.
    await sleep(100)
    expect(statements.map(getStatementLabel)).toEqual([toStatementLabel("worker:ping")])
  })

  test.each(["without tasks", "whose only slot runs the job it claimed"])(
    "a worker %s whose heartbeat fails during its statement on the pool becomes ready once the heartbeat recovers",
    async name => {
      const withJob = name !== "without tasks"
      if (withJob) await enqueue(testSchema.conn, testSchema.table, { task: "t" })
      const { proxy, source } = await proxiedHeartbeat()
      const log = recordEvents()
      const returned = Promise.withResolvers<void>()
      const answer = Promise.withResolvers<void>()
      const handlerGate = Promise.withResolvers<void>()
      openAll.push(answer.resolve, handlerGate.resolve)
      let statements = 0
      let resolved = false
      const worker = startTestWorker(testSchema, {
        driver: {
          ...testSchema.driver,
          async execute(statement) {
            const result = await testSchema.driver.execute(statement)
            if (++statements === 1) {
              returned.resolve()
              await answer.promise
            }
            return result
          },
        },
        heartbeatSource: source,
        tasks: withJob ? { t: { handler: () => handlerGate.promise } } : {},
        onEvent: log.onEvent,
      })
      void worker.ready.then(() => (resolved = true))
      await returned.promise
      proxy.refuse = true
      proxy.cut()
      await log.waitFor("heartbeat-error")
      answer.resolve()
      // The promise chain of the statement settles before the next macrotask.
      await timers.setImmediate()
      expect([resolved, worker.state]).toEqual([false, "starting"])
      proxy.refuse = false
      await worker.ready
      expect(statements).toBe(1)
    },
  )

  test("ready rejects once stop begins before the worker is ready", async () => {
    const worker = startTestWorker(testSchema, {
      tasks: { t: { handler: () => {} } },
      checkSchema: () => Promise.reject(new Error("the schema is behind")),
    })
    await sleep(50)
    expect(worker.state).toBe("starting")
    void worker.stop()
    await expect(worker.ready).rejects.toThrow("The worker stopped before it was ready")
  })

  test("a worker is unhealthy while its heartbeat connection is broken, and ready once a heartbeat succeeds again", async () => {
    const { proxy, source } = await proxiedHeartbeat()
    const log = recordEvents()
    const worker = startTestWorker(testSchema, {
      heartbeatSource: source,
      tasks: { t: { handler: () => {} } },
      onEvent: log.onEvent,
    })
    await worker.ready
    proxy.refuse = true
    proxy.cut()
    await log.waitFor("heartbeat-error")
    const broken = worker.state
    proxy.refuse = false
    await log.waitFor("heartbeat-recovered")
    expect([broken, worker.state]).toEqual(["unhealthy", "ready"])
  })
})

describe("slots", () => {
  test("a slot stays taken until its job is settled, and a long settlement keeps the leases of other jobs", async () => {
    const a = await enqueue(testSchema.conn, testSchema.table, { task: "fail", key: "k" })
    const c = await enqueue(testSchema.conn, testSchema.table, { task: "wait" })
    const failGate = Promise.withResolvers<void>()
    const gates = createGates()
    const log = recordEvents()
    startTestWorker(testSchema, {
      concurrency: 2,
      tasks: {
        fail: {
          async handler() {
            await failGate.promise
            throw new Error("boom")
          },
        },
        wait: gates.task,
      },
      onEvent: log.onEvent,
    })
    await log.waitFor("start", e => e.claim.id === a.id)
    // The pending job of the key, held by an open producer transaction, makes the fail of A wait.
    await enqueue(testSchema.conn, testSchema.table, { task: "fail", key: "k", runAt: far() })
    const producer = await testSchema.connect()
    await producer.query`begin`
    await enqueue(producer, testSchema.table, { task: "fail", key: "k", runAt: far() })
    failGate.resolve()
    await waitForLockedStatement(testSchema.conn, toStatementLabel("settle:lock-competitor"))
    const d = await enqueue(testSchema.conn, testSchema.table, { task: "wait" })
    const beats = log.all("heartbeat").length
    await sleep(2.5 * lease * 1000)
    // The heartbeat went on during the settlement of A, whose row the fail transaction holds.
    expect(log.all("heartbeat").length).toBeGreaterThan(beats + 10)
    expect(log.all("abort")).toEqual([])
    expect(new Set(log.all("start").map(e => e.claim.id))).toEqual(new Set([a.id, c.id]))
    expect(only(await jobs(testSchema.conn.query, sql`id = ${c.id}`)).leaseUntil!).toBeGreaterThan(
      Date.now(),
    )
    await producer.query`commit`
    expect((await log.waitFor("settled", e => e.claim.id === a.id)).outcome).toBe("superseded")
    const startD = await log.waitFor("start", e => e.claim.id === d.id)
    gates.open(log.all("start", e => e.claim.id === c.id)[0]!.claim.claimId)
    gates.open(startD.claim.claimId)
    for (const id of [c.id, d.id])
      expect((await log.waitFor("settled", e => e.claim.id === id)).outcome).toBe("completed")
    expect(only(await jobs(testSchema.conn.query)).state).toBe("pending")
  }, 20_000)

  test("a zombie of a reclaimed job keeps its slot, and the worker does not settle its lost claim", async () => {
    const job = await enqueue(testSchema.conn, testSchema.table, { task: "t" })
    const gates = createGates()
    const log = recordEvents()
    startTestWorker(testSchema, { concurrency: 2, tasks: { t: gates.task }, onEvent: log.onEvent })
    const first = await log.waitFor("start", e => e.claim.id === job.id)
    await reapNow(testSchema, job.id)
    await log.waitFor("abort", e => e.claim.claimId === first.claim.claimId && e.reason === "lost")
    const second = await log.waitFor("start", e => e.claim.job.attempts === 2)
    const other = await enqueue(testSchema.conn, testSchema.table, { task: "t" })
    await sleep(300)
    // The zombie and the second execution of the job take both slots.
    expect(log.all("start", e => e.claim.id === other.id)).toEqual([])
    gates.open(first.claim.claimId)
    expect((await log.waitFor("settled", e => e.claim === first.claim)).outcome).toBe("lost")
    const startOther = await log.waitFor("start", e => e.claim.id === other.id)
    gates.open(second.claim.claimId)
    expect((await log.waitFor("settled", e => e.claim === second.claim)).outcome).toBe("completed")
    gates.open(startOther.claim.claimId)
    await log.waitFor("settled", e => e.claim.id === other.id)
    expect(await jobs(testSchema.conn.query)).toEqual([])
  }, 20_000)
})

describe("the next run time", () => {
  // A poll interval far beyond the waits of these tests tells a wake at the run time from the poll.
  const pollInterval = 30

  test("a job due later that exists when the worker starts begins at its run time", async () => {
    const due = await enqueueDue(1)
    const log = recordEvents()
    const worker = startTestWorker(testSchema, {
      pollInterval,
      tasks: { t: { handler: () => {} } },
      onEvent: log.onEvent,
    })
    await worker.ready
    // The first cycle found the job deferred.
    expect(log.all("start")).toEqual([])
    await expectStartAtRunTime(log, due)
  })

  test("a retry begins at the end of its backoff", async () => {
    const job = await enqueue(testSchema.conn, testSchema.table, { task: "t" })
    const log = recordEvents()
    let attempts = 0
    const backoff = 0.5
    startTestWorker(testSchema, {
      pollInterval,
      tasks: {
        t: {
          handler: () => {
            if (++attempts === 1) throw new Error("boom")
          },
          backoff: () => backoff,
        },
      },
      onEvent: log.onEvent,
    })
    expect((await log.waitFor("settled", e => e.claim.id === job.id)).outcome).toBe("retry")
    const retried = await log.waitFor("start", e => e.claim.job.attempts === 2)
    expect(retried.claim.lag).toBeGreaterThanOrEqual(0)
    expect(retried.claim.lag).toBeLessThan(dueWindow)
  })

  test.each([
    "without a job",
    "with a due job behind the active job of its queue",
    "beside 60 jobs of another task due within a second",
  ])("a worker %s sends no peek after its first cycle until the poll interval", async name => {
    if (name === "with a due job behind the active job of its queue") {
      await enqueue(testSchema.conn, testSchema.table, { task: "t", queue: "q" })
      await enqueue(testSchema.conn, testSchema.table, { task: "t", queue: "q" })
      const active = await claimQueued(testSchema.conn.query, {
        level: 0,
        worker: "other",
        tasks: ["t"],
      })
      expect(active.kind).toBe("job")
    } else if (name !== "without a job") {
      // The run times of another task wake no worker of task t.
      await enqueueMany(testSchema.conn, testSchema.table, {
        task: "u",
        jobs: Array.from({ length: 60 }, (_, i) => ({ delay: dueWindow + i * 0.01 })),
      })
    }
    const watched = watchDriver(testSchema.driver)
    const worker = startTestWorker(testSchema, {
      pollInterval,
      driver: watched.driver,
      tasks: { t: { handler: () => {} } },
    })
    await worker.ready
    const peeks = watched.peeks
    await sleep(dueWindow * 2000)
    expect(watched.peeks).toBe(peeks)
  })

  test("a read of the next run time that fails is reported, and the worker becomes ready and polls", async () => {
    const failure = new Error("the read failed")
    const log = recordEvents()
    const worker = startTestWorker(testSchema, {
      pollInterval: 0.05,
      driver: {
        ...testSchema.driver,
        execute: statement =>
          statement.text.startsWith(`/* ${toStatementLabel("claim:next-due")} */`)
            ? Promise.reject(failure)
            : testSchema.driver.execute(statement),
      },
      tasks: { t: { handler: () => {} } },
      onEvent: log.onEvent,
    })
    await worker.ready
    expect((await log.waitFor("claim-error")).error).toBe(failure)
    const job = await enqueue(testSchema.conn, testSchema.table, { task: "t" })
    await log.waitFor("start", e => e.claim.id === job.id)
  })
})

describe("notifications", () => {
  /** Time in milliseconds within which a notification starts a job, far below the poll interval of the workers of these tests. */
  const window = 5000
  const pollInterval = 30

  /**
   * Turns the notifications of the test schema on and starts a worker of task `t` on a watched driver, which checks the schema as a worker of an application does and sleeps a poll interval of 30 seconds.
   * It resolves once the worker listens and sleeps, unless `idle` is false, such as for a worker that does not listen.
   */
  async function startNotifiedWorker(
    o: Partial<RuntimeOptions> & { listen?: Driver["listen"]; idle?: boolean } = {},
  ) {
    const { listen, idle = true, driver = testSchema.driver, ...options } = o
    await migrateJobs(testSchema.driver, { schemaName: testSchema.name, notifications: true })
    const log = recordEvents()
    const watched = watchDriver(driver, { listen })
    const worker = startTestWorker(testSchema, {
      tasks: { t: { handler: () => {} } },
      pollInterval,
      checkSchema: database => checkJobSchema(database, testSchema.name),
      onEvent: log.onEvent,
      ...options,
      driver: watched.driver,
    })
    if (idle) await watched.idle(worker)
    return { worker, log, watched }
  }

  /** Sends a notification with a payload on the channel of kern-jobs, as a write of a job of that schema would. */
  const notify = (payload: string) =>
    queryOn(testSchema.conn)`select pg_notify(${notificationChannel}, ${payload})`

  test("a job that commits while the worker sleeps starts within the window, and an open transaction and a rollback start no claim cycle", async () => {
    const { log, watched } = await startNotifiedWorker()
    const producer = await testSchema.connect()
    const peeks = watched.peeks
    await producer.query`begin`
    await enqueue(producer, testSchema.table, { task: "t" })
    await producer.query`rollback`
    await producer.query`begin`
    const job = await enqueue(producer, testSchema.table, { task: "t" })
    // Notifications arrive in the order of their commits, so one of the rollback would have arrived before this one, which is not of the schema.
    await notify("after the rollback")
    await watched.received("after the rollback")
    await sleep(100)
    expect([watched.peeks, log.all("start")]).toEqual([peeks, []])
    const committedAt = Date.now()
    await producer.query`commit`
    await log.waitFor("start", e => e.claim.id === job.id, window)
    expect(Date.now() - committedAt).toBeLessThan(window)
    expect(watched.peeks).toBeGreaterThan(peeks)
  })

  test("a notification of another schema starts no claim cycle", async () => {
    const { watched } = await startNotifiedWorker()
    const peeks = watched.peeks
    await notify(`${testSchema.name}_other`)
    await watched.received(`${testSchema.name}_other`)
    await sleep(100)
    expect(watched.peeks).toBe(peeks)
  })

  test("a job that commits after the snapshot of a peek starts by the claim cycle that its notification starts after that one", async () => {
    const { log, watched } = await startNotifiedWorker({
      driver: testSchema.createDriver({ pauses: ["claim_peek"] }),
    })
    // The worker listens and sleeps, so only the notifications of the test start a cycle before the poll.
    const resume = await pauseAt(testSchema.conn, "claim_peek")
    openAll.push(() => void resume())
    const peeks = watched.peeks
    await notify(testSchema.name)
    // The activity of a backend shows the start of the text of its statement, where the pause point of the peek is not.
    await waitForLockedStatement(testSchema.conn, `/* ${toStatementLabel("claim:peek")} */`)
    const job = await enqueue(testSchema.conn, testSchema.table, { task: "t" })
    await watched.received(testSchema.name, 2)
    expect(watched.peeks).toBe(peeks + 1)
    await resume()
    await log.waitFor("start", e => e.claim.id === job.id, window)
    // The subscription took effect before the paused cycle, so it started no cycle after it.
    expect(log.all("listening").length).toBe(1)
  })

  test("a notification starts a claim cycle at once after a cycle that another source started, and after its own cycle claimed nothing, the notifications within the spacing start one cycle, at its end", async () => {
    const spacing = 2
    // The cycle before the sleep of the worker claimed nothing, and its subscription started it.
    const { watched } = await startNotifiedWorker({ notificationSpacing: spacing })
    const peeks = watched.peeks
    const startedAt = Date.now()
    for (let i = 0; i < 10; i++) {
      await enqueue(testSchema.conn, testSchema.table, { task: "t", runAt: far() })
    }
    await watched.received(testSchema.name, 10)
    await sleep(200)
    const early = [watched.peeks, Date.now() - startedAt]
    await sleep(spacing * 1000 + 300)
    expect(early[1]).toBeLessThan(spacing * 1000)
    expect([early[0], watched.peeks]).toEqual([peeks + 1, peeks + 2])
  })

  test("a job due later starts at its run time without another notification", async () => {
    const { log, watched } = await startNotifiedWorker()
    const due = await enqueueDue(2)
    await watched.received(testSchema.name)
    await expectStartAtRunTime(log, due)
    expect(watched.payloads).toEqual([testSchema.name])
  })

  test("a job due later behind 50 jobs of another task that one transaction enqueues with it starts at its run time after the one notification of the transaction", async () => {
    const { log, watched } = await startNotifiedWorker()
    const producer = await testSchema.connect()
    await producer.query`begin`
    await enqueueMany(producer, testSchema.table, {
      task: "u",
      jobs: Array.from({ length: 50 }, () => ({ delay: 1.5 })),
    })
    const due = await enqueue(producer, testSchema.table, { task: "t", delay: 2 })
    await producer.query`commit`
    await expectStartAtRunTime(log, due)
    expect(watched.payloads).toEqual([testSchema.name])
  })

  test("of two read run times, each starts its job on time, also when the reads after them fail", async () => {
    let failing = false
    const failure = new Error("the read failed")
    const { log, watched } = await startNotifiedWorker({
      driver: {
        ...testSchema.driver,
        execute: statement =>
          failing && getStatementLabel(statement.text) === toStatementLabel("claim:next-due")
            ? Promise.reject(failure)
            : testSchema.driver.execute(statement),
      },
    })
    let sent = watched.peeks
    const later = await enqueueDue(3)
    await watched.cycleEnded(sent)
    sent = watched.peeks
    const earlier = await enqueueDue(1)
    await watched.cycleEnded(sent)
    // The cycles from the earlier run time on read no run time, so only the check of the first read starts the later job before the poll.
    failing = true
    await expectStartAtRunTime(log, earlier)
    expect((await log.waitFor("claim-error")).error).toBe(failure)
    await expectStartAtRunTime(log, later)
  })

  test("a job due earlier that commits while the worker sleeps until a later run time starts at its own run time", async () => {
    const { log, watched } = await startNotifiedWorker()
    const sent = watched.peeks
    const later = await enqueueDue(3)
    // The worker has read the later run time and sleeps until it.
    await watched.cycleEnded(sent)
    const earlier = await enqueueDue(1)
    await expectStartAtRunTime(log, earlier)
    await expectStartAtRunTime(log, later)
  })

  test("a job moved to a later run time does not start early, and the deletion of the earliest job leaves the next one on time", async () => {
    const { log, watched } = await startNotifiedWorker()
    const sent = watched.peeks
    // One statement, so one notification starts one cycle.
    const [, deleted, next] = await enqueueMany(testSchema.conn, testSchema.table, {
      task: "t",
      jobs: [{ key: "moved", delay: 1 }, { delay: 1.5 }, { delay: 2 }],
    })
    // The worker has read the earliest run time and sleeps until it; neither change below notifies.
    await watched.cycleEnded(sent)
    await enqueue(testSchema.conn, testSchema.table, { task: "t", key: "moved", runAt: far() })
    await testSchema.conn.query`delete from ${schema.job} where id = ${deleted!.id}`
    await expectStartAtRunTime(log, next!)
    expect(log.all("start").map(e => e.claim.id)).toEqual([next!.id])
    expect(watched.payloads).toEqual([testSchema.name])
  })

  test("reads of one run time whose answers take different times start one check at it", async () => {
    let answerDelay = 0
    const { watched } = await startNotifiedWorker({
      driver: {
        ...testSchema.driver,
        async execute(statement) {
          const result = await testSchema.driver.execute(statement)
          if (statement.text.startsWith(`/* ${toStatementLabel("claim:next-due")} */`))
            await sleep(answerDelay)
          return result
        },
      },
    })
    let sent = watched.peeks
    const due = await enqueueDue(2)
    await watched.cycleEnded(sent)
    // Each notification starts a cycle that reads the run time again, with an answer that comes later than the one before.
    for (const delay of [150, 300]) {
      answerDelay = delay
      sent = watched.peeks
      await notify(testSchema.name)
      await watched.cycleEnded(sent)
    }
    answerDelay = 0
    await testSchema.conn.query`delete from ${schema.job} where id = ${due.id}`
    const before = watched.peeks
    await sleep(2000 + dueWindow * 1000)
    expect(watched.peeks - before).toBe(1)
  })

  test("the spacing of notifications does not delay a run time", async () => {
    const { log, watched } = await startNotifiedWorker({ notificationSpacing: 5 })
    const sent = watched.peeks
    // Its notification starts a cycle that claims nothing, which starts a spacing longer than its delay.
    const due = await enqueueDue(1)
    await watched.cycleEnded(sent)
    // A notification within the spacing sets a wake for its end.
    await enqueue(testSchema.conn, testSchema.table, { task: "t", runAt: far() })
    await watched.received(testSchema.name, 2)
    await expectStartAtRunTime(log, due)
  })

  test("a job whose notification is lost starts at the next poll", async () => {
    const { log, watched } = await startNotifiedWorker({ pollInterval: 1 })
    watched.dropping = true
    const job = await enqueue(testSchema.conn, testSchema.table, { task: "t" })
    await watched.received(testSchema.name)
    await log.waitFor("start", e => e.claim.id === job.id, window)
    expect(log.all("listening").length).toBe(1)
  })

  test("after the loss of the listening connection, the worker reports it, listens again, and starts a job that committed meanwhile", async () => {
    const { proxy, url } = await proxyTo(databaseUrl())
    proxies.push(proxy)
    const listener = createTestDriver(url, testSchema.name, { max: 1 })
    try {
      const { log, watched } = await startNotifiedWorker({
        listen: (channel, handlers) => listener.listen(channel, handlers),
      })
      // The listener reconnects only after the job commits, which the cycle of the loss cannot claim.
      proxy.refuse = true
      const sent = watched.peeks
      proxy.cut()
      await log.waitFor("listen-error")
      await watched.cycleEnded(sent)
      const job = await enqueue(testSchema.conn, testSchema.table, { task: "t" })
      proxy.refuse = false
      await log.waitFor("start", e => e.claim.id === job.id, 20_000)
      const types = log.events.map(e => e.type).filter(type => /^(listening|start)$/.test(type))
      expect(types).toEqual(["listening", "listening", "start"])
    } finally {
      await stopTestWorkers()
      await listener.close()
    }
  }, 30_000)

  describe("the poll interval while the worker listens", () => {
    // The poll intervals of a worker without `pollInterval`.
    const { pollInterval, listeningPollInterval } = defaultPollIntervals

    test("an idle worker that listens checks at the listening poll interval", async () => {
      const { watched } = await startNotifiedWorker({ pollInterval: 0.2, listeningPollInterval: 1 })
      const peeks = watched.peeks
      await sleep(2500)
      expect(watched.peeks - peeks).toBeGreaterThanOrEqual(2)
      expect(watched.peeks - peeks).toBeLessThanOrEqual(3)
    })

    test.each([
      ["without a job", false],
      ["beside due jobs of another task only", false],
      ["with a due job behind the active job of its queue", true],
    ] as const)(
      "an idle worker %s checks again at the listening poll interval, or at the poll interval while a due job of its tasks waits",
      async (name, recheck) => {
        if (name === "beside due jobs of another task only") {
          await enqueueMany(testSchema.conn, testSchema.table, { task: "u", jobs: [{}, {}] })
        } else if (name === "with a due job behind the active job of its queue") {
          await enqueue(testSchema.conn, testSchema.table, { task: "t", queue: "q" })
          await enqueue(testSchema.conn, testSchema.table, { task: "t", queue: "q" })
          const active = await claimQueued(testSchema.conn.query, {
            level: 0,
            worker: "other",
            tasks: ["t"],
          })
          expect(active.kind).toBe("job")
        }
        const { watched } = await startNotifiedWorker({ pollInterval: 0.3, listeningPollInterval })
        const peeks = watched.peeks
        await sleep(1000)
        if (recheck) expect(watched.peeks - peeks).toBeGreaterThanOrEqual(2)
        else expect(watched.peeks).toBe(peeks)
      },
    )

    test("a worker checks at the poll interval until its subscription takes effect", async () => {
      const { worker, watched } = await startNotifiedWorker({
        pollInterval: 0.3,
        listeningPollInterval,
        // A subscription that never takes effect.
        listen: () => ({ close() {}, [Symbol.dispose]() {} }),
        idle: false,
      })
      await worker.ready
      const peeks = watched.peeks
      await sleep(1000)
      expect(watched.peeks - peeks).toBeGreaterThanOrEqual(2)
    })

    test("the loss of the subscription ends the sleep at once, the errors that follow start no claim cycle, and the worker checks at the poll interval until the subscription takes effect again", async () => {
      const { log, watched } = await startNotifiedWorker({ pollInterval, listeningPollInterval })
      const lost = new Error("the listening connection was lost")
      let sent = watched.peeks
      const lostAt = Date.now()
      watched.handlers!.onError!(lost)
      await watched.cycleEnded(sent)
      expect(Date.now() - lostAt).toBeLessThan(500)
      sent = watched.peeks
      const polledAt = Date.now()
      for (let i = 0; i < 5; i++) {
        watched.handlers!.onError!(new Error("the reconnection failed"))
        await sleep(50)
      }
      expect(watched.peeks).toBe(sent)
      await watched.cycleEnded(sent)
      expect(Date.now() - polledAt).toBeGreaterThanOrEqual(pollInterval * 1000 - 100)
      expect(Date.now() - polledAt).toBeLessThan(pollInterval * 2000)
      sent = watched.peeks
      watched.handlers!.onListening!()
      await watched.cycleEnded(sent)
      const peeks = watched.peeks
      await sleep(pollInterval * 1500)
      expect(watched.peeks).toBe(peeks)
      expect(log.all("listen-error").length).toBe(6)
    })

    test("a job that commits while the reconnection is refused starts at the poll interval, and once the worker listens again, a job starts at its notification", async () => {
      const { proxy, url } = await proxyTo(databaseUrl())
      proxies.push(proxy)
      const listener = createTestDriver(url, testSchema.name, { max: 1 })
      // Records the peeks sent when the subscription takes effect again, before the cycle that it starts.
      let onListening = () => {}
      try {
        const { worker, log, watched } = await startNotifiedWorker({
          pollInterval,
          listeningPollInterval,
          listen: (channel, handlers) =>
            listener.listen(channel, {
              ...handlers,
              onListening() {
                handlers.onListening?.()
                onListening()
              },
            }),
        })
        let listenedPeeks = 0
        onListening = () => {
          listenedPeeks = watched.peeks
        }
        proxy.refuse = true
        const sent = watched.peeks
        proxy.cut()
        await log.waitFor("listen-error")
        // The cycle of the loss has ended, so the next one is of the poll.
        await watched.cycleEnded(sent)
        const committedAt = Date.now()
        const missed = await enqueue(testSchema.conn, testSchema.table, { task: "t" })
        await log.waitFor("start", e => e.claim.id === missed.id, window)
        expect(Date.now() - committedAt).toBeLessThan(pollInterval * 2000)
        // A failed reconnection, after the error of the loss.
        await log.waitFor("listen-error", () => log.all("listen-error").length >= 2, window)
        // The freed slot wakes no cycle after the subscription takes effect.
        await log.waitFor("settled", e => e.claim.id === missed.id)
        proxy.refuse = false
        await log.waitFor("listening", () => log.all("listening").length >= 2, 20_000)
        // The cycle of the subscription has ended, so only the notification starts the next one.
        await watched.cycleEnded(listenedPeeks)
        const notifiedPeeks = watched.peeks
        const notified = await enqueue(testSchema.conn, testSchema.table, { task: "t" })
        await log.waitFor("settled", e => e.claim.id === notified.id, window)
        // The cycle of the notification fills the slot and reads no run time; the cycle of the freed slot follows the settlement.
        await watched.cycleEnded(notifiedPeeks + 1)
        const peeks = watched.peeks
        await sleep(pollInterval * 1500)
        expect(watched.peeks).toBe(peeks)
        await worker.stop()
      } finally {
        await stopTestWorkers()
        await listener.close()
      }
    }, 30_000)

    test("a worker that listens reads the run times within the listening poll interval, so a job due later than the poll interval starts at its run time", async () => {
      const { log, watched } = await startNotifiedWorker({ pollInterval, listeningPollInterval })
      const due = await enqueueDue(pollInterval * 3)
      await watched.received(testSchema.name)
      await expectStartAtRunTime(log, due)
    })

    test("a failed read of the next run time is followed by a check at the poll interval, so a job whose notification started the cycle starts at its run time", async () => {
      const nextDueLabel = `/* ${toStatementLabel("claim:next-due")} */`
      let failing = false
      const { log, watched } = await startNotifiedWorker({
        pollInterval,
        listeningPollInterval,
        driver: {
          ...testSchema.driver,
          execute(statement) {
            if (failing && statement.text.startsWith(nextDueLabel)) {
              failing = false
              return Promise.reject(new Error("the read failed"))
            }
            return testSchema.driver.execute(statement)
          },
        },
      })
      failing = true
      const due = await enqueueDue(pollInterval * 3)
      await watched.received(testSchema.name)
      await log.waitFor("claim-error")
      await expectStartAtRunTime(log, due)
    })
  })

  test("a worker whose driver cannot listen polls without an error, and a failure of its subscription is reported while it polls", async () => {
    const unsupported = await startNotifiedWorker({
      listen: () => {
        throw new ListenNotSupportedError("the test driver cannot listen")
      },
      pollInterval: 0.05,
      idle: false,
    })
    await enqueue(testSchema.conn, testSchema.table, { task: "t" })
    await unsupported.log.waitFor("settled")
    expect([unsupported.watched.listens, unsupported.log.all("listen-error")]).toEqual([1, []])
    await unsupported.worker.stop()

    const closing = new Error("the driver is closing")
    const failing = await startNotifiedWorker({
      listen: () => {
        throw closing
      },
      pollInterval: 0.05,
      idle: false,
    })
    await enqueue(testSchema.conn, testSchema.table, { task: "t" })
    await failing.log.waitFor("settled")
    expect(failing.log.all("listen-error").map(e => e.error)).toEqual([closing])
    await failing.worker.stop()

    // An error that the driver reports to the subscription later, such as of a lost connection.
    const listening = await startNotifiedWorker()
    const lost = new Error("the listening connection was lost")
    listening.watched.handlers!.onError!(lost)
    expect(listening.log.all("listen-error").map(e => e.error)).toEqual([lost])
  })

  test("a worker of a schema that has the notifications off, and a worker without tasks, do not listen", async () => {
    const log = recordEvents()
    const off = watchDriver(testSchema.driver)
    const worker = startTestWorker(testSchema, {
      driver: off.driver,
      tasks: { t: { handler: () => {} } },
      checkSchema: database => checkJobSchema(database, testSchema.name),
      onEvent: log.onEvent,
    })
    await worker.ready
    const withoutTasks = await startNotifiedWorker({ tasks: {}, idle: false })
    await withoutTasks.worker.ready
    await sleep(100)
    expect([off.listens, withoutTasks.watched.listens]).toEqual([0, 0])
  })

  test("stop closes the subscription at its call, also a stop that is forced while a handler runs", async () => {
    const stopped = await startNotifiedWorker()
    const stop = stopped.worker.stop()
    expect(stopped.watched.closes).toBe(1)
    await stop

    const gates = createGates()
    const forced = await startNotifiedWorker({ tasks: { t: gates.task } })
    await enqueue(testSchema.conn, testSchema.table, { task: "t" })
    await forced.log.waitFor("start")
    const force = forced.worker.stop({ force: true })
    expect(forced.watched.closes).toBe(1)
    await expect(force).rejects.toThrow("The worker stop was forced")
    expect([stopped.watched.closes, forced.watched.closes]).toEqual([1, 1])
  })

  test("a stop from a handler that the driver calls before its listen returns closes the subscription", async () => {
    const failed = new Error("the listening connection failed")
    let stop: Promise<void> | undefined
    const started = await startNotifiedWorker({
      // As a driver whose connection fails while it subscribes.
      listen(channel, handlers) {
        handlers.onError?.(failed)
        return testSchema.driver.listen(channel, handlers)
      },
      onEvent(event) {
        if (event.type === "listen-error") stop = started.worker.stop()
      },
      idle: false,
    })
    await started.worker.ready.catch(() => {})
    await stop
    expect([started.watched.listens, started.watched.closes]).toEqual([1, 1])
  })
})

describe("heartbeat", () => {
  test("a claim takes its lease from the send time of its own statement, not from the start of its cycle", async () => {
    await enqueue(testSchema.conn, testSchema.table, { task: "plain" })
    const queued = await enqueue(testSchema.conn, testSchema.table, { task: "queued", queue: "q" })
    const resume = await pauseAt(testSchema.conn, "claim_plain")
    const gates = createGates({ honorAbort: true })
    const log = recordEvents()
    startTestWorker(testSchema, {
      driver: testSchema.createDriver({ pauses: ["claim_plain"] }),
      heartbeatSource: testSchema.createDriver({ max: 1 }),
      concurrency: 2,
      tasks: { plain: gates.task, queued: gates.task },
      onEvent: log.onEvent,
    })
    await waitForPause(testSchema, "claim_plain")
    // The plain phase of the cycle takes longer than the lease.
    await sleep(lease * 1000)
    await resume()
    const start = await log.waitFor("start", e => e.claim.id === queued.id)
    await sleep(3 * interval * 1000)
    expect(log.all("abort", e => e.claim.claimId === start.claim.claimId)).toEqual([])
  })

  test("a claim cycle sends no further claim statement once the heartbeat fails during it", async () => {
    await enqueue(testSchema.conn, testSchema.table, { task: "plain" })
    const queued = await enqueue(testSchema.conn, testSchema.table, { task: "queued", queue: "q" })
    const { proxy, source } = await proxiedHeartbeat()
    const resume = await pauseAt(testSchema.conn, "claim_plain")
    const gates = createGates({ honorAbort: true })
    const log = recordEvents()
    startTestWorker(testSchema, {
      driver: testSchema.createDriver({ pauses: ["claim_plain"] }),
      heartbeatSource: source,
      concurrency: 2,
      tasks: { plain: gates.task, queued: gates.task },
      onEvent: log.onEvent,
    })
    await waitForPause(testSchema, "claim_plain")
    proxy.refuse = true
    proxy.cut()
    await log.waitFor("heartbeat-error")
    await resume()
    await log.waitFor("start", e => e.claim.job.task === "plain")
    await sleep(200)
    const claimed = log.all("start", e => e.claim.id === queued.id).length
    proxy.refuse = false
    await log.waitFor("start", e => e.claim.id === queued.id)
    expect(claimed).toBe(0)
  })

  test("a claim cycle that the heartbeat ends before its read of the next run time is followed by one once the heartbeat recovers, so a job due later starts at its run time", async () => {
    const due = await enqueueDue(3)
    const { proxy, source } = await proxiedHeartbeat()
    const peeked = Promise.withResolvers<void>()
    const answer = Promise.withResolvers<void>()
    openAll.push(answer.resolve)
    let held = false
    const log = recordEvents()
    startTestWorker(testSchema, {
      driver: {
        ...testSchema.driver,
        async execute(statement) {
          const result = await testSchema.driver.execute(statement)
          if (!held && statement.text.startsWith(`/* ${toStatementLabel("claim:peek")} */`)) {
            held = true
            peeked.resolve()
            await answer.promise
          }
          return result
        },
      },
      heartbeatSource: source,
      // Far beyond the run time, so that only the recovery of the heartbeat starts the next cycle in time.
      pollInterval: 30,
      tasks: { t: { handler: () => {} } },
      onEvent: log.onEvent,
    })
    // The peek finds no ready job, and the heartbeat fails before the cycle reads the next run time.
    await peeked.promise
    proxy.refuse = true
    proxy.cut()
    await log.waitFor("heartbeat-error")
    answer.resolve()
    // The promise chain of the peek settles, and the cycle ends, before the next macrotask.
    await timers.setImmediate()
    proxy.refuse = false
    await expectStartAtRunTime(log, due)
  })

  test("heartbeats run one at a time", async () => {
    await enqueue(testSchema.conn, testSchema.table, { task: "t" })
    const resume = await pauseAt(testSchema.conn, "heartbeat")
    const gates = createGates()
    const log = recordEvents()
    startTestWorker(testSchema, {
      heartbeatSource: testSchema.createDriver({ max: 1, pauses: ["heartbeat"] }),
      tasks: { t: gates.task },
      onEvent: log.onEvent,
    })
    const first = await log.waitFor("heartbeat")
    await sleep(5 * interval * 1000)
    expect(log.all("heartbeat")).toEqual([first])
    await resume()
    await log.waitFor("heartbeat", e => e !== first)
  })

  test("a lease whose third exceeds the longest delay of a timer is kept by heartbeats at that delay, not at once", async () => {
    await enqueue(testSchema.conn, testSchema.table, { task: "t" })
    const gates = createGates()
    const log = recordEvents()
    startTestWorker(testSchema, {
      heartbeatSource: testSchema.createDriver({ max: 1 }),
      tasks: { t: gates.task },
      // A third of this lease is about 386 days, and the longest delay of a timer is under 25.
      lease: 1e8,
      heartbeatInterval: undefined,
      abortMargin: undefined,
      onEvent: log.onEvent,
    })
    await log.waitFor("start")
    await sleep(200)
    // A timer of a longer delay fires at once, which would send heartbeats without a pause.
    expect(log.all("heartbeat").length).toBeLessThanOrEqual(1)
  })

  test("a worker whose heartbeat is stuck does not claim", async () => {
    const first = await enqueue(testSchema.conn, testSchema.table, { task: "t" })
    const resume = await pauseAt(testSchema.conn, "heartbeat")
    const gates = createGates()
    const log = recordEvents()
    startTestWorker(testSchema, {
      concurrency: 2,
      heartbeatSource: testSchema.createDriver({ max: 1, pauses: ["heartbeat"] }),
      tasks: { t: gates.task },
      onEvent: log.onEvent,
    })
    await log.waitFor("start", e => e.claim.id === first.id)
    await log.waitFor("heartbeat")
    await sleep(2 * interval * 1000)
    const late = await enqueue(testSchema.conn, testSchema.table, { task: "t" })
    await sleep(200)
    const claimed = log.all("start", e => e.claim.id === late.id).length
    await resume()
    await log.waitFor("start", e => e.claim.id === late.id)
    expect(claimed).toBe(0)
  })

  test("a lost claim aborts its handler, and the worker does not settle it", async () => {
    const job = await enqueue(testSchema.conn, testSchema.table, { task: "t" })
    const gates = createGates({ honorAbort: true })
    const log = recordEvents()
    startTestWorker(testSchema, { tasks: { t: gates.task }, onEvent: log.onEvent })
    const first = await log.waitFor("start")
    await reapNow(testSchema, job.id)
    const end = await log.waitFor("end", e => e.claim === first.claim)
    expect([end.aborted, end.outcome, (end.error as HandlerAbort).reason]).toEqual([
      "lost",
      "retry",
      "lost",
    ])
    expect((await log.waitFor("settled", e => e.claim === first.claim)).outcome).toBe("lost")
    // The worker claims the returned job again; no fail recorded the abort.
    const second = await log.waitFor("start", e => e.claim.job.attempts === 2)
    expect(only(await jobs(testSchema.conn.query, sql`id = ${second.claim.id}`)).lastError).toBe(
      "lease expired",
    )
  })

  test("a claim that returns after the deadline of its lease does not start its handler, and its job retries with the attempt spent", async () => {
    const job = await enqueue(testSchema.conn, testSchema.table, { task: "t" })
    const resume = await pauseAt(testSchema.conn, "claim_plain")
    const log = recordEvents()
    let calls = 0
    startTestWorker(testSchema, {
      driver: testSchema.createDriver({ pauses: ["claim_plain"] }),
      heartbeatSource: testSchema.createDriver({ max: 1 }),
      tasks: { t: { handler: () => void calls++, backoff: () => 3600 } },
      onEvent: log.onEvent,
    })
    await waitForPause(testSchema, "claim_plain")
    // The deadline of the abort comes the lease less the abort margin after the send time of the claim statement.
    await sleep((lease - testTimings.abortMargin) * 1000 + 100)
    await resume()
    expect((await log.waitFor("settled")).outcome).toBe("retry")
    expect([calls, log.all("start"), log.all("late-claim").map(e => e.claim.id)]).toEqual([
      0,
      [],
      [job.id],
    ])
    const row = only(await jobs(testSchema.conn.query))
    expect([row.state, row.attempts, row.lastError]).toEqual([
      "pending",
      1,
      "lease confirmation deadline passed before the handler started",
    ])
  })

  test("a claim that returns after the deadline of its lease on the last attempt fails the job with the reason late-claim of its failure job", async () => {
    await enqueue(testSchema.conn, testSchema.table, { task: "t", maxAttempts: 1 })
    const resume = await pauseAt(testSchema.conn, "claim_plain")
    const log = recordEvents()
    startTestWorker(testSchema, {
      driver: testSchema.createDriver({ pauses: ["claim_plain"] }),
      heartbeatSource: testSchema.createDriver({ max: 1 }),
      tasks: { t: { handler: () => {}, failureMaxAttempts: 2 } },
      onEvent: log.onEvent,
    })
    await waitForPause(testSchema, "claim_plain")
    await sleep((lease - testTimings.abortMargin) * 1000 + 100)
    await resume()
    expect((await log.waitFor("settled")).outcome).toBe("failed")
    const failed = only(await jobs(testSchema.conn.query, sql`task = 't:failure'`))
    expect(failed.payload).toMatchObject({
      reason: "late-claim",
      error: { message: "lease confirmation deadline passed before the handler started" },
    })
  })

  test("a broken heartbeat connection aborts handlers at their deadline and stops claiming until it reconnects", async () => {
    const job = await enqueue(testSchema.conn, testSchema.table, { task: "t" })
    const { proxy, source } = await proxiedHeartbeat()
    const gates = createGates({ honorAbort: true })
    const log = recordEvents()
    startTestWorker(testSchema, {
      concurrency: 2,
      heartbeatSource: source,
      tasks: { t: gates.task, other: gates.task },
      onEvent: log.onEvent,
    })
    const start = await log.waitFor("start")
    proxy.refuse = true
    proxy.cut()
    const cutAt = Date.now()
    await log.waitFor("abort", e => e.reason === "deadline")
    const abortedAfter = Date.now() - cutAt
    // The pool works, so the aborted job is settled as a failure with its backoff.
    expect((await log.waitFor("settled", e => e.claim === start.claim)).outcome).toBe("retry")
    const other = await enqueue(testSchema.conn, testSchema.table, { task: "other" })
    await sleep(300)
    const claimed = log.all("start", e => e.claim.id === other.id).length
    proxy.refuse = false
    await log.waitFor("heartbeat-recovered")
    await log.waitFor("start", e => e.claim.id === other.id)
    expect(claimed).toBe(0)
    expect(abortedAfter).toBeLessThan(lease * 1000)
    const row = only(await jobs(testSchema.conn.query, sql`id = ${job.id}`))
    expect([row.state, row.lastError]).toEqual(["pending", "handler aborted: deadline"])
  })

  test("a heartbeat connection whose backend died is replaced, and the handler keeps its lease", async () => {
    await enqueue(testSchema.conn, testSchema.table, { task: "t" })
    const gates = createGates({ honorAbort: true })
    const log = recordEvents()
    const applicationName = `${testSchema.name}_heartbeat`
    startTestWorker(testSchema, {
      heartbeatSource: testSchema.createDriver({ max: 1, applicationName, pauses: ["heartbeat"] }),
      lease: 10,
      tasks: { t: gates.task },
      onEvent: log.onEvent,
    })
    const { claim } = await log.waitFor("start")
    const readLeaseUntil = async () => {
      const deadline = await testSchema.db.job
        .where({ id: claim.id, claimId: claim.claimId })
        .get("leaseUntil")
      return deadline!
    }
    // Kill the original backend during its heartbeat so only its replacement can extend the observed lease.
    const resume = await pauseAt(testSchema.conn, "heartbeat")
    let leaseUntil: number
    try {
      await waitForPause(testSchema, "heartbeat")
      leaseUntil = await readLeaseUntil()
      expect(await terminateBackends(testSchema.conn, applicationName)).toBe(1)
      await log.waitFor("heartbeat-error")
    } finally {
      await resume()
    }
    await log.waitFor("heartbeat-recovered")
    expect(await readLeaseUntil()).toBeGreaterThan(leaseUntil)
    gates.open(claim.claimId)
    expect((await log.waitFor("settled", e => e.claim === claim)).outcome).toBe("completed")
    expect(log.all("abort")).toEqual([])
  })
})

describe("worker id", () => {
  test("a worker returns the jobs that an ended worker of its id claimed without waiting for their leases, and runs them with the attempt spent", async () => {
    const job = await enqueue(testSchema.conn, testSchema.table, { task: "t" })
    await claimPlain(testSchema.conn.query, {
      level: 0,
      worker: "same",
      tasks: ["t"],
      limit: 1,
      defaultLease: 3600,
    })
    const gates = createGates()
    const log = recordEvents()
    startTestWorker(testSchema, {
      id: "same",
      tasks: { t: gates.task },
      onEvent: log.onEvent,
    })
    expect((await log.waitFor("recover")).jobs).toEqual([
      { id: job.id, state: "pending", detached: false },
    ])
    const start = await log.waitFor("start")
    expect([start.claim.job.attempts, only(await jobs(testSchema.conn.query)).lastError]).toEqual([
      2,
      "worker restarted",
    ])
    gates.open(start.claim.claimId)
    expect((await log.waitFor("settled")).outcome).toBe("completed")
  })

  test("a worker whose id a running worker holds takes no jobs and leaves the jobs of that worker until it stops", async () => {
    const first = await enqueue(testSchema.conn, testSchema.table, { task: "t" })
    const gates = createGates()
    const runningLog = recordEvents()
    const running = startTestWorker(testSchema, {
      id: "same",
      heartbeatSource: testSchema.createDriver({ max: 1 }),
      tasks: { t: gates.task },
      onEvent: runningLog.onEvent,
    })
    const started = await runningLog.waitFor("start")
    const second = await enqueue(testSchema.conn, testSchema.table, { task: "t" })
    const log = recordEvents()
    const starting = startTestWorker(testSchema, {
      id: "same",
      // A pool of its own, so that a lock that the running worker left on its connection would keep this one from taking it.
      heartbeatSource: testSchema.createDriver({ max: 1 }),
      tasks: { t: { handler: () => {} } },
      onEvent: log.onEvent,
    })
    const busy = await log.waitFor("heartbeat-error")
    await log.waitFor("heartbeat-error", e => e !== busy)
    expect((busy.error as Error).message).toBe(
      `Worker id same is in use in schema ${testSchema.name}; this worker takes no jobs until the id is free`,
    )
    expect(starting.state).toBe("starting")
    expect((await jobs(testSchema.conn.query)).map(r => [r.id, r.state])).toEqual([
      [first.id, "active"],
      [second.id, "pending"],
    ])
    const stopped = running.stop()
    gates.open(started.claim.claimId)
    await stopped
    await starting.ready
    expect((await log.waitFor("settled")).claim.job.id).toBe(second.id)
    expect(log.all("recover")).toEqual([])
  })

  test("a worker stopped while it returns the jobs of its id holds the lock until its statement ends, claims no jobs, and reports no claim error", async () => {
    const job = await enqueue(testSchema.conn, testSchema.table, { task: "t" })
    await claimPlain(testSchema.conn.query, {
      level: 0,
      worker: "same",
      tasks: ["t"],
      limit: 1,
      defaultLease: 3600,
    })
    const resume = await pauseAt(testSchema.conn, "reap")
    openAll.push(() => void resume())
    let statements = 0
    const stoppedLog = recordEvents()
    const stopped = startTestWorker(testSchema, {
      id: "same",
      onEvent: stoppedLog.onEvent,
      driver: {
        ...testSchema.driver,
        execute(statement) {
          statements++
          return testSchema.driver.execute(statement)
        },
      },
      heartbeatSource: testSchema.createDriver({ max: 1, pauses: ["reap"] }),
      tasks: { t: { handler: () => {} } },
    })
    await waitForPause(testSchema, "reap")
    await expect(stopped.stop({ force: true })).rejects.toThrow("The worker stop was forced")
    const log = recordEvents()
    const next = startTestWorker(testSchema, {
      id: "same",
      heartbeatSource: testSchema.createDriver({ max: 1 }),
      tasks: { t: { handler: () => {} } },
      onEvent: log.onEvent,
    })
    await log.waitFor("heartbeat-error")
    expect(next.state).toBe("starting")
    await resume()
    expect((await log.waitFor("settled")).claim.job.id).toBe(job.id)
    expect(statements).toBe(0)
    expect(stoppedLog.all("recover").length).toBe(1)
    expect(stoppedLog.all("claim-error")).toEqual([])
  })

  test.each([false, true])(
    "a worker stopped while a batch of the return waits for a producer sends no further statement of the return, with force %p",
    async force => {
      await enqueue(testSchema.conn, testSchema.table, { task: "t", key: "k" })
      await claimPlain(testSchema.conn.query, {
        level: 0,
        worker: "same",
        tasks: ["t"],
        limit: 1,
        defaultLease: 3600,
      })
      const producer = await testSchema.connect()
      await producer.query`begin`
      await enqueue(producer, testSchema.table, { task: "t", key: "k" })
      const heartbeat = createWatchedHeartbeat(testSchema.createDriver({ max: 1 }))
      const worker = startTestWorker(testSchema, {
        id: "same",
        heartbeatSource: heartbeat.driver,
        tasks: { t: { handler: () => {} } },
      })
      await waitForLockedStatement(testSchema.conn, toStatementLabel("reap:batch"))
      const sent = heartbeat.texts.length
      const stopped = worker.stop({ force })
      if (force) await expect(stopped).rejects.toThrow("The worker stop was forced")
      else await stopped
      // The batch gives up its wait for the producer after a second, and would then return its rows one by one before the session closes.
      await heartbeat.released
      await producer.query`rollback`
      expect(
        heartbeat.texts.slice(sent).filter(text => text.includes(testSchema.table.name)),
      ).toEqual([])
    },
  )

  test("a worker whose heartbeat fails during the return claims nothing until a heartbeat succeeds", async () => {
    const job = await enqueue(testSchema.conn, testSchema.table, { task: "t" })
    await claimPlain(testSchema.conn.query, {
      level: 0,
      worker: "same",
      tasks: ["t"],
      limit: 1,
      defaultLease: 3600,
    })
    const resume = await pauseAt(testSchema.conn, "reap")
    openAll.push(() => void resume())
    const heartbeat = createWatchedHeartbeat(testSchema.createDriver({ max: 1, pauses: ["reap"] }))
    let statements = 0
    const log = recordEvents()
    startTestWorker(testSchema, {
      id: "same",
      driver: {
        ...testSchema.driver,
        execute(statement) {
          statements++
          return testSchema.driver.execute(statement)
        },
      },
      heartbeatSource: heartbeat.driver,
      tasks: { t: { handler: () => {} } },
      onEvent: log.onEvent,
    })
    await waitForPause(testSchema, "reap")
    heartbeat.failing = true
    await log.waitFor("heartbeat-error", e => e.error instanceof QueryError)
    await resume()
    await log.waitFor("recover")
    // The second batch returns none and ends the return, after which the claim cycle would claim at once.
    // With the periodic reaper disabled, every reap batch observed here belongs to the return of the jobs of the worker.
    const isBatch = (text: string) => getStatementLabel(text) === toStatementLabel("reap:batch")
    while (heartbeat.answered.filter(isBatch).length < 2) await sleep(10)
    await timers.setImmediate()
    expect(statements).toBe(0)
    heartbeat.failing = false
    expect((await log.waitFor("settled")).claim.job.id).toBe(job.id)
  })

  test(
    "a job of the id whose key a producer holds does not stop the return of the later jobs of the id",
    async () => {
      const ids: string[] = []
      for (let i = 0; i <= 100; i++)
        ids.push((await enqueue(testSchema.conn, testSchema.table, { task: "t", key: `k${i}` })).id)
      await claimPlain(testSchema.conn.query, {
        level: 0,
        worker: "same",
        tasks: ["t"],
        limit: ids.length,
        defaultLease: 3600,
      })
      const producer = await testSchema.connect()
      await producer.query`begin`
      await enqueue(producer, testSchema.table, { task: "t", key: "k0" })
      const log = recordEvents()
      startTestWorker(testSchema, { id: "same", tasks: {}, onEvent: log.onEvent })
      await log.waitFor("recover", e => e.jobs.some(j => j.id === ids.at(-1)), 15_000)
      const active = (await jobs(testSchema.conn.query))
        .filter(r => r.state === "active")
        .map(r => r.id)
      await producer.query`rollback`
      expect(active).toEqual(ids.slice(0, 1))
    },
    { timeout: 20_000 },
  )
})

describe("failures", () => {
  test("a failed handler retries after the backoff of its task or the delay of a RetryError; a TerminalError fails the job for good", async () => {
    const retried = await enqueue(testSchema.conn, testSchema.table, { task: "retry" })
    const delayed = await enqueue(testSchema.conn, testSchema.table, { task: "retryError" })
    const lastAttempt = await enqueue(testSchema.conn, testSchema.table, {
      task: "retryError",
      maxAttempts: 1,
    })
    const terminal = await enqueue(testSchema.conn, testSchema.table, { task: "terminal" })
    const log = recordEvents()
    startTestWorker(testSchema, {
      concurrency: 4,
      tasks: {
        retry: {
          handler: () => {
            throw new Error("boom")
          },
          backoff: attempt => 100 * attempt,
        },
        retryError: {
          handler: () => {
            throw new RetryError("rate limited", { delay: 200 })
          },
          backoff: () => 1,
        },
        terminal: {
          handler: () => {
            throw new TerminalError("bad payload")
          },
        },
      },
      onEvent: log.onEvent,
    })
    const outcomes = await Promise.all(
      [retried, delayed, lastAttempt, terminal].map(j =>
        log.waitFor("settled", e => e.claim.id === j.id),
      ),
    )
    // The attempt of a RetryError counts, so the last one fails for good.
    expect(outcomes.map(e => e.outcome)).toEqual(["retry", "retry", "failed", "failed"])
    const [r, d, l, t] = await jobs(testSchema.conn.query)
    expect([r, d, l, t].map(row => [row!.state, row!.lastError])).toEqual([
      ["pending", "boom"],
      ["pending", "rate limited"],
      ["failed", "rate limited"],
      ["failed", "bad payload"],
    ])
    expect(r!.notBefore! - Date.now()).toBeGreaterThan(90_000)
    expect(d!.notBefore! - Date.now()).toBeGreaterThan(190_000)
    expect(d!.notBefore! - Date.now()).toBeLessThanOrEqual(200_000)
    expect(log.all("backoff-error")).toEqual([])
  })

  test("a message with U+0000, which PostgreSQL rejects in text, is escaped, and the error decides the outcome", async () => {
    const terminal = await enqueue(testSchema.conn, testSchema.table, { task: "terminal" })
    const delayed = await enqueue(testSchema.conn, testSchema.table, { task: "retryError" })
    const log = recordEvents()
    startTestWorker(testSchema, {
      concurrency: 2,
      tasks: {
        terminal: {
          handler: () => {
            throw new TerminalError("bad\0payload")
          },
        },
        retryError: {
          handler: () => {
            throw new RetryError("rate\0limited", { delay: 200 })
          },
        },
      },
      onEvent: log.onEvent,
    })
    const outcomes = await Promise.all(
      [terminal, delayed].map(j => log.waitFor("settled", e => e.claim.id === j.id)),
    )
    expect(outcomes.map(e => e.outcome)).toEqual(["failed", "retry"])
    const [t, d] = await jobs(testSchema.conn.query)
    expect([t!.lastError, d!.lastError]).toEqual(["bad\\u0000payload", "rate\\u0000limited"])
    expect(d!.notBefore! - Date.now()).toBeGreaterThan(190_000)
  })

  test("a backoff that throws or gives a delay outside its range is reported, and the job retries with the default backoff", async () => {
    const tasks = ["throws", "nan", "infinite", "huge", "negative"]
    const ids = await Promise.all(
      tasks.map(task => enqueue(testSchema.conn, testSchema.table, { task })),
    )
    const log = recordEvents()
    const boom = () => {
      throw new Error("boom")
    }
    startTestWorker(testSchema, {
      concurrency: tasks.length,
      tasks: {
        throws: {
          handler: boom,
          backoff: () => {
            throw new Error("policy")
          },
        },
        nan: { handler: boom, backoff: () => NaN },
        infinite: { handler: boom, backoff: () => Infinity },
        // Finite, but beyond the intervals of PostgreSQL.
        huge: { handler: boom, backoff: () => 1e20 },
        negative: { handler: boom, backoff: () => -5 },
      },
      onEvent: log.onEvent,
    })
    for (const { id } of ids) {
      expect((await log.waitFor("settled", e => e.claim.id === id)).outcome).toBe("retry")
      expect(log.all("backoff-error", e => e.claim.id === id)).toHaveLength(1)
      const row = only(await jobs(testSchema.conn.query, sql`id = ${id}`))
      // The default backoff of the first attempt is 2 seconds.
      expect(row.notBefore! - Date.now()).toBeGreaterThan(1000)
    }
  })

  test("a handler that throws undefined fails its job, for good on its last attempt", async () => {
    const job = await enqueue(testSchema.conn, testSchema.table, { task: "t", maxAttempts: 1 })
    const log = recordEvents()
    startTestWorker(testSchema, {
      tasks: {
        t: {
          handler() {
            throw undefined
          },
        },
      },
      onEvent: log.onEvent,
    })
    expect((await log.waitFor("settled")).outcome).toBe("failed")
    expect(log.all("end").map(e => e.outcome)).toEqual(["terminal"])
    const row = only(await jobs(testSchema.conn.query, sql`id = ${job.id}`))
    expect([row.state, row.lastError]).toEqual(["failed", "undefined"])
  })

  test("a handler that throws a value whose inspection or string conversion throws fails its job", async () => {
    const plain = await enqueue(testSchema.conn, testSchema.table, { task: "nullPrototype" })
    const hostile = await enqueue(testSchema.conn, testSchema.table, { task: "throwingGetter" })
    const proxy = await enqueue(testSchema.conn, testSchema.table, { task: "throwingPrototype" })
    const log = recordEvents()
    const thrower = (value: () => unknown): WorkerTask => ({
      handler() {
        throw value()
      },
    })
    startTestWorker(testSchema, {
      concurrency: 3,
      tasks: {
        nullPrototype: thrower(() => Object.create(null)),
        throwingGetter: thrower(() =>
          Object.create(null, {
            [Symbol.toStringTag]: {
              get() {
                throw new Error("getter")
              },
            },
          }),
        ),
        // `instanceof` reads the prototype of the value, which the trap of the proxy refuses.
        throwingPrototype: thrower(
          () =>
            new Proxy(
              {},
              {
                getPrototypeOf() {
                  throw new Error("trap")
                },
              },
            ),
        ),
      },
      onEvent: log.onEvent,
    })
    for (const job of [plain, hostile, proxy]) {
      expect((await log.waitFor("settled", e => e.claim.id === job.id)).outcome).toBe("retry")
      expect(only(await jobs(testSchema.conn.query, sql`id = ${job.id}`)).lastError).toBe(
        "unprintable error",
      )
    }
    // Telling the error classes of the proxy fails, so its job retries with the default backoff.
    expect(log.all("backoff-error").map(e => e.claim.id)).toEqual([proxy.id])
  })
})

describe("partial failures of batches", () => {
  /** Enqueues a batch of task `t` of `items` under its own key, with up to `maxAttempts` attempts. */
  const enqueueBatch = async (key: string, items: unknown[], o: { maxAttempts?: number } = {}) =>
    only(
      await enqueueItems(testSchema.conn, testSchema.table, {
        task: "t",
        key,
        maxItems: 100,
        payload: items,
        maxAttempts: o.maxAttempts,
      }),
    )

  test("a BatchItemsError keeps only the failed items of the batch, which retry after the backoff of the task with the attempt spent, and the error records each by its index", async () => {
    const job = await enqueueBatch("k", ["a", "b", "c", "d", "e"])
    const log = recordEvents()
    const thrown = new BatchItemsError([
      [3, "d timed out"],
      [1, new Error("b\nfailed")],
    ])
    startTestWorker(testSchema, {
      tasks: {
        t: {
          handler() {
            throw thrown
          },
          backoff: attempt => 100 * attempt,
        },
      },
      onEvent: log.onEvent,
    })
    expect((await log.waitFor("settled")).outcome).toBe("retry")
    expect(log.all("end").map(e => [e.outcome, e.error])).toEqual([["retry", thrown]])
    const row = only(await jobs(testSchema.conn.query, sql`id = ${job.id}`))
    expect([row.state, row.payload, row.attempts, row.sealed, row.lastError]).toEqual([
      "pending",
      ["b", "d"],
      1,
      true,
      '2 of 5 batch items failed in attempt 1\n#1: "b\\nfailed"\n#3: "d timed out"',
    ])
    // The backoff counts from the time of the fail, which also starts the window of the returned job.
    expect(row.notBefore! - row.windowStartedAt).toBe(100_000)
  })

  test("the report and the recorded error are read before onError, whose changes of the error do not reach the settlement", async () => {
    const job = await enqueueBatch("k", ["a", "b", "c"])
    const log = recordEvents()
    startTestWorker(testSchema, {
      tasks: {
        t: {
          handler() {
            throw new BatchItemsError([[2, new Error("c failed")]])
          },
        },
      },
      onEvent: event => {
        if (event.type === "end" && event.error instanceof BatchItemsError) {
          Object.defineProperty(event.error, "indexes", { value: [0] })
          ;(event.error.errors[0] as Error).message = "changed"
        }
        log.onEvent(event)
      },
    })
    expect((await log.waitFor("settled")).outcome).toBe("retry")
    const row = only(await jobs(testSchema.conn.query, sql`id = ${job.id}`))
    expect([row.payload, row.lastError]).toEqual([
      ["c"],
      '1 of 3 batch items failed in attempt 1\n#2: "c failed"',
    ])
  })

  test("a backoff that throws is reported, and the batch keeps only its failed items with the default backoff", async () => {
    const job = await enqueueBatch("k", ["a", "b"])
    const log = recordEvents()
    startTestWorker(testSchema, {
      tasks: {
        t: {
          handler() {
            throw new BatchItemsError([[0, "a failed"]])
          },
          backoff: () => {
            throw new Error("policy")
          },
        },
      },
      onEvent: log.onEvent,
    })
    expect((await log.waitFor("settled")).outcome).toBe("retry")
    expect(log.all("backoff-error")).toHaveLength(1)
    const row = only(await jobs(testSchema.conn.query, sql`id = ${job.id}`))
    expect(row.payload).toEqual(["a"])
    // The default backoff of the first attempt is 2 seconds.
    expect(row.notBefore! - row.windowStartedAt).toBe(2000)
  })

  test("a report of a job that is not a batch job, or of an index that is not an item of the batch, fails the whole job as an ordinary error with a TypeError", async () => {
    // A job enqueued before its task became a batch task, whose payload is an array.
    const plain = await enqueue(testSchema.conn, testSchema.table, {
      task: "t",
      key: "plain",
      payload: ["a", "b"],
    })
    const batch = await enqueueBatch("batch", ["a", "b"])
    const log = recordEvents()
    const thrown = new BatchItemsError([[2, "c failed"]])
    startTestWorker(testSchema, {
      concurrency: 2,
      tasks: {
        t: {
          handler() {
            throw thrown
          },
        },
      },
      onEvent: log.onEvent,
    })
    for (const job of [plain, batch]) {
      expect((await log.waitFor("settled", e => e.claim.id === job.id)).outcome).toBe("retry")
    }
    const errors = [plain, batch].map(job => log.all("end", e => e.claim.id === job.id)[0]!.error)
    expect(errors.map(e => [e instanceof TypeError, (e as Error).cause])).toEqual([
      [true, thrown],
      [true, thrown],
    ])
    const rows = await jobs(testSchema.conn.query)
    expect(rows.map(row => [row.id, row.payload, row.attempts, row.lastError])).toEqual([
      [
        plain.id,
        ["a", "b"],
        1,
        "The BatchItemsError of task t is invalid: its job is not a batch job",
      ],
      [
        batch.id,
        ["a", "b"],
        1,
        "The BatchItemsError of task t is invalid: index 2 is not an item of the 2 items of its job",
      ],
    ])
  })

  test("a report whose indexes cannot be read as numbers, or are elements of the prototype of its array, fails the whole job as an ordinary error", async () => {
    const opaque = await enqueueBatch("opaque", ["a", "b"])
    const inherited = await enqueueBatch("inherited", ["a", "b"])
    const log = recordEvents()
    startTestWorker(testSchema, {
      concurrency: 2,
      tasks: {
        t: {
          handler(job) {
            const error = new BatchItemsError([[1, "b failed"]])
            const hole: number[] = []
            hole.length = 1
            // An index without a primitive value, or a hole of the array whose prototype has the index 1.
            const indexes =
              job.key === "opaque"
                ? [Object.create(null) as number]
                : Object.setPrototypeOf(
                    hole,
                    Object.assign(Object.create(Array.prototype) as object, [1]),
                  )
            Object.defineProperty(error, "indexes", { value: indexes })
            throw error
          },
        },
      },
      onEvent: log.onEvent,
    })
    for (const job of [opaque, inherited]) {
      expect((await log.waitFor("settled", e => e.claim.id === job.id)).outcome).toBe("retry")
    }
    const rows = await jobs(testSchema.conn.query)
    expect(rows.map(row => [row.id, row.payload, row.lastError])).toEqual([
      [
        opaque.id,
        ["a", "b"],
        "The BatchItemsError of task t is invalid: its indexes are not non-negative safe integers in strictly increasing order",
      ],
      [
        inherited.id,
        ["a", "b"],
        "The BatchItemsError of task t is invalid: its indexes and errors are not arrays without holes",
      ],
    ])
  })

  test("after the abort of stop, a partial failure returns the batch at once with its failed items and the attempt given back, and an invalid one with all its items", async () => {
    const batch = await enqueueBatch("batch", ["a", "b", "c"], { maxAttempts: 1 })
    const plain = await enqueue(testSchema.conn, testSchema.table, {
      task: "t",
      key: "plain",
      payload: ["a", "b"],
    })
    const log = recordEvents()
    const done: string[] = []
    let messagesRead = 0
    startTestWorker(testSchema, {
      concurrency: 2,
      tasks: {
        t: {
          // Finishes the first item, is interrupted on the second, and never starts the third.
          async handler(job, { signal }) {
            const [first] = job.payload as string[]
            done.push(first!)
            const interrupted = await timers
              .setTimeout(3600_000, undefined, { signal })
              .catch((e: unknown) => e)
            throw new BatchItemsError([
              [1, interrupted],
              [
                2,
                // A requeue records no error, so the worker does not read the message.
                Object.defineProperty(new Error(), "message", {
                  get() {
                    messagesRead++
                    return "not started"
                  },
                }),
              ],
            ])
          },
        },
      },
      onEvent: log.onEvent,
    })
    await Promise.all([batch, plain].map(job => log.waitFor("start", e => e.claim.id === job.id)))
    await stopTestWorkers()
    expect([done, messagesRead]).toEqual([["a", "a"], 0])
    expect(log.all("end").map(e => e.outcome)).toEqual(["requeue", "requeue"])
    expect(log.all("settled").map(e => e.outcome)).toEqual(["requeued", "requeued"])
    const rows = await jobs(testSchema.conn.query)
    expect(rows.map(row => [row.id, row.state, row.payload, row.attempts, row.lastError])).toEqual([
      [batch.id, "pending", ["b", "c"], 0, null],
      [plain.id, "pending", ["a", "b"], 0, null],
    ])
  })
})

describe("stop", () => {
  test("a handler that ends before abortAfter completes its job, and nothing is aborted", async () => {
    await enqueue(testSchema.conn, testSchema.table, { task: "t" })
    const gates = createGates({ honorAbort: true })
    const log = recordEvents()
    const worker = startTestWorker(testSchema, { tasks: { t: gates.task }, onEvent: log.onEvent })
    const start = await log.waitFor("start")
    const stopped = worker.stop({ abortAfter: 60 })
    await sleep(3 * interval * 1000)
    gates.open(start.claim.claimId)
    await stopped
    expect([log.all("abort"), log.all("settled").map(e => e.outcome)]).toEqual([[], ["completed"]])
    expect(await jobs(testSchema.conn.query)).toEqual([])
  })

  test("after abortAfter, a handler that throws, also an error that wraps the abort, returns its job at once with the attempt given back, also on its last attempt", async () => {
    const job = await enqueue(testSchema.conn, testSchema.table, { task: "t", maxAttempts: 1 })
    const log = recordEvents()
    const heartbeatSource = testSchema.createDriver({ max: 1 })
    let thrown: unknown
    const worker = startTestWorker(testSchema, {
      heartbeatSource,
      tasks: {
        t: {
          // Rejects with an AbortError whose cause is the reason of the signal.
          handler: (_job, { signal }) =>
            timers.setTimeout(3600_000, undefined, { signal }).catch((e: unknown) => {
              thrown = e
              throw e
            }),
        },
      },
      onEvent: log.onEvent,
    })
    await log.waitFor("start")
    const stopAt = Date.now()
    await worker.stop({ abortAfter: 0.2 })
    expect(log.events.map(e => e.type).filter(t => !t.startsWith("heartbeat"))).toEqual([
      "start",
      "abort",
      "end",
      "settled",
    ])
    expect(log.all("abort")[0]!.reason).toBe("stop")
    expect([(thrown as Error).name, (thrown as Error).cause instanceof HandlerAbort]).toEqual([
      "AbortError",
      true,
    ])
    expect(log.all("end")[0]!.outcome).toBe("requeue")
    expect(log.all("settled")[0]!.outcome).toBe("requeued")
    const row = only(await jobs(testSchema.conn.query, sql`id = ${job.id}`))
    expect([row.state, row.attempts, row.lastError, row.claimId]).toEqual([
      "pending",
      0,
      null,
      null,
    ])
    expect(Date.now() - stopAt).toBeGreaterThanOrEqual(200)
    // The pool of one connection gives it once the heartbeat has released it.
    expect(await queryOn(heartbeatSource)`select 1`.get(t.integer)).toBe(1)
    await heartbeatSource.close()
  })

  test("after the abort, a TerminalError fails the job, a RetryError retries it with the attempt spent, and a handler that returns completes it", async () => {
    const ids = {
      terminal: (await enqueue(testSchema.conn, testSchema.table, { task: "terminal" })).id,
      retry: (await enqueue(testSchema.conn, testSchema.table, { task: "retry" })).id,
      returns: (await enqueue(testSchema.conn, testSchema.table, { task: "returns" })).id,
    }
    const log = recordEvents()
    const afterAbort =
      (end: () => void): WorkerTask["handler"] =>
      (_job, { signal }) =>
        new Promise<void>(resolve => signal.addEventListener("abort", () => resolve())).then(end)
    const worker = startTestWorker(testSchema, {
      concurrency: 3,
      tasks: {
        terminal: {
          handler: afterAbort(() => {
            throw new TerminalError("gone")
          }),
        },
        retry: {
          handler: afterAbort(() => {
            throw new RetryError("later", { delay: 3600 })
          }),
        },
        returns: { handler: afterAbort(() => {}) },
      },
      onEvent: log.onEvent,
    })
    for (const task of ["terminal", "retry", "returns"])
      await log.waitFor("start", e => e.claim.job.task === task)
    await worker.stop({ abortAfter: 0 })
    const outcomes = Object.fromEntries(log.all("settled").map(e => [e.claim.job.task, e.outcome]))
    expect(outcomes).toEqual({ terminal: "failed", retry: "retry", returns: "completed" })
    const decided = Object.fromEntries(log.all("end").map(e => [e.claim.job.task, e.outcome]))
    expect(decided).toEqual({ terminal: "terminal", retry: "retry", returns: "complete" })
    const rows = await jobs(testSchema.conn.query)
    expect(rows.map(r => [r.id, r.state, r.attempts, r.lastError])).toEqual([
      [ids.terminal, "failed", 1, "gone"],
      [ids.retry, "pending", 1, "later"],
    ])
  })

  test("after the abort, a RetryError whose delay cannot be read spends the attempt, and the failed read is reported", async () => {
    const job = await enqueue(testSchema.conn, testSchema.table, { task: "t", maxAttempts: 1 })
    const log = recordEvents()
    const trap = new Error("trap")
    const worker = startTestWorker(testSchema, {
      tasks: {
        t: {
          handler: async (_job, { signal }) => {
            await new Promise<void>(resolve => signal.addEventListener("abort", () => resolve()))
            throw new Proxy(new RetryError("later", { delay: 3600 }), {
              get(target, property, receiver) {
                if (property === "delay") throw trap
                return Reflect.get(target, property, receiver) as unknown
              },
            })
          },
        },
      },
      onEvent: log.onEvent,
    })
    await log.waitFor("start")
    await worker.stop({ abortAfter: 0 })
    expect(log.all("end").map(e => [e.aborted, e.outcome])).toEqual([["stop", "terminal"]])
    expect(log.all("backoff-error").map(e => e.error)).toEqual([trap])
    expect(log.all("settled").map(e => e.outcome)).toEqual(["failed"])
    const row = only(await jobs(testSchema.conn.query, sql`id = ${job.id}`))
    expect([row.state, row.attempts, row.lastError]).toEqual(["failed", 1, "later"])
  })

  test("a job interrupted by stop merges with the pending job of its key", async () => {
    const job = await enqueue(testSchema.conn, testSchema.table, { task: "t", key: "k" })
    const gates = createGates({ honorAbort: true })
    const log = recordEvents()
    const worker = startTestWorker(testSchema, { tasks: { t: gates.task }, onEvent: log.onEvent })
    await log.waitFor("start")
    const next = await enqueue(testSchema.conn, testSchema.table, {
      task: "t",
      key: "k",
      runAt: far(),
    })
    await worker.stop({ abortAfter: 0 })
    expect(log.all("settled").map(e => [e.claim.id, e.outcome])).toEqual([[job.id, "superseded"]])
    expect((await jobs(testSchema.conn.query)).map(r => [r.id, r.state, r.attempts])).toEqual([
      [next.id, "pending", 0],
    ])
  })

  test("a claim that returns after stop began does not start its handler, and its job returns with the attempt given back", async () => {
    const job = await enqueue(testSchema.conn, testSchema.table, { task: "t", maxAttempts: 1 })
    const resume = await pauseAt(testSchema.conn, "claim_plain")
    const log = recordEvents()
    let calls = 0
    const worker = startTestWorker(testSchema, {
      driver: testSchema.createDriver({ pauses: ["claim_plain"] }),
      heartbeatSource: testSchema.createDriver({ max: 1 }),
      tasks: { t: { handler: () => void calls++ } },
      onEvent: log.onEvent,
    })
    await waitForPause(testSchema, "claim_plain")
    const stopped = worker.stop()
    await resume()
    await stopped
    expect([calls, log.all("start"), log.all("settled").map(e => e.outcome)]).toEqual([
      0,
      [],
      ["requeued"],
    ])
    const row = only(await jobs(testSchema.conn.query, sql`id = ${job.id}`))
    expect([row.state, row.attempts]).toEqual(["pending", 0])
  })

  test("a claim that returns after stop began and after the deadline of its lease returns its job with the attempt given back", async () => {
    await enqueue(testSchema.conn, testSchema.table, { task: "t" })
    const resume = await pauseAt(testSchema.conn, "claim_plain")
    const log = recordEvents()
    const worker = startTestWorker(testSchema, {
      driver: testSchema.createDriver({ pauses: ["claim_plain"] }),
      heartbeatSource: testSchema.createDriver({ max: 1 }),
      tasks: { t: { handler: () => {} } },
      onEvent: log.onEvent,
    })
    await waitForPause(testSchema, "claim_plain")
    // The deadline of the abort comes the lease less the abort margin after the send time of the claim statement.
    await sleep((lease - testTimings.abortMargin) * 1000 + 100)
    const stopped = worker.stop()
    await resume()
    await stopped
    expect([log.all("late-claim"), log.all("settled").map(e => e.outcome)]).toEqual([
      [],
      ["requeued"],
    ])
    expect(only(await jobs(testSchema.conn.query)).attempts).toBe(0)
  })

  test("at its timeout, stop rejects and leaves a handler that ignores the abort: nothing extends its lease or settles its claim, also after its job runs again", async () => {
    const job = await enqueue(testSchema.conn, testSchema.table, { task: "t" })
    const gates = createGates()
    const log = recordEvents()
    const worker = startTestWorker(testSchema, { tasks: { t: gates.task }, onEvent: log.onEvent })
    const orphan = await log.waitFor("start")
    const stopAt = Date.now()
    const error = await worker.stop({ abortAfter: 0, timeout: 0.3 }).catch((e: unknown) => e)
    expect((error as Error).message).toBe(
      "The worker did not stop within 0.3 s; jobs still running or settling: 1",
    )
    expect(Date.now() - stopAt).toBeLessThan(lease * 1000)
    expect(log.all("abort").map(e => e.reason)).toEqual(["stop"])
    // A heartbeat in flight at the timeout may still extend the lease once.
    await sleep(3 * interval * 1000)
    const beats = log.all("heartbeat").length
    const leaseUntil = only(await jobs(testSchema.conn.query)).leaseUntil
    await sleep(3 * interval * 1000)
    expect(log.all("heartbeat").length).toBe(beats)
    expect(only(await jobs(testSchema.conn.query)).leaseUntil).toEqual(leaseUntil)
    // Another worker runs the job again, and the orphan then ends.
    await reapNow(testSchema, job.id)
    const other = recordEvents()
    const gatesOther = createGates()
    startTestWorker(testSchema, { tasks: { t: gatesOther.task }, onEvent: other.onEvent })
    const again = await other.waitFor("start")
    gates.open(orphan.claim.claimId)
    expect((await log.waitFor("settled")).outcome).toBe("stopped")
    const row = only(await jobs(testSchema.conn.query))
    expect([row.state, row.claimId, row.attempts]).toEqual(["active", again.claim.claimId, 2])
    gatesOther.open(again.claim.claimId)
    expect((await other.waitFor("settled")).outcome).toBe("completed")
  })

  test("a timeout that comes before abortAfter aborts the handlers after the worker gave up, so a handler that ends on the abort is not settled", async () => {
    await enqueue(testSchema.conn, testSchema.table, { task: "t" })
    const gates = createGates({ honorAbort: true })
    const log = recordEvents()
    const worker = startTestWorker(testSchema, { tasks: { t: gates.task }, onEvent: log.onEvent })
    await log.waitFor("start")
    const error = await worker.stop({ abortAfter: 60, timeout: 0.2 }).catch((e: unknown) => e)
    expect((error as Error).message).toStartWith("The worker did not stop within 0.2 s")
    expect((await log.waitFor("settled")).outcome).toBe("stopped")
    const row = only(await jobs(testSchema.conn.query))
    expect([row.state, row.attempts]).toEqual(["active", 1])
  })

  test("force gives up a stop in progress at once, then aborts the handlers, so a handler that ends right after it is not settled, and its job on its last attempt fails once its lease expires", async () => {
    const job = await enqueue(testSchema.conn, testSchema.table, { task: "t", maxAttempts: 1 })
    const gates = createGates({ honorAbort: true })
    const log = recordEvents()
    const worker = startTestWorker(testSchema, { tasks: { t: gates.task }, onEvent: log.onEvent })
    const start = await log.waitFor("start")
    const stopped = worker.stop({ abortAfter: 60 })
    expect(worker.stop({ force: true })).toBe(stopped)
    gates.open(start.claim.claimId)
    const error = await stopped.catch((e: unknown) => e)
    expect((error as Error).message).toStartWith("The worker stop was forced")
    expect(log.all("abort").map(e => e.reason)).toEqual(["stop"])
    expect((await log.waitFor("settled")).outcome).toBe("stopped")
    const row = only(await jobs(testSchema.conn.query))
    expect([row.state, row.attempts]).toEqual(["active", 1])
    await reapNow(testSchema, job.id)
    expect(only(await jobs(testSchema.conn.query)).state).toBe("failed")
  })

  test("a thrown value whose inspection forces the stop does not abort the signal of its handler, which has ended, and its error is reported as a failure", async () => {
    await enqueue(testSchema.conn, testSchema.table, { task: "t" })
    const log = recordEvents()
    let handlerSignal: AbortSignal | undefined
    const worker = startTestWorker(testSchema, {
      tasks: {
        t: {
          handler(_job, { signal }) {
            handlerSignal = signal
            // `instanceof` reads the prototype of the value, and the trap forces the stop.
            throw new Proxy(new Error("boom"), {
              getPrototypeOf(target) {
                worker.stop({ force: true }).catch(() => {})
                return Reflect.getPrototypeOf(target)
              },
            })
          },
        },
      },
      onEvent: log.onEvent,
    })
    const end = await log.waitFor("end")
    expect([end.outcome, end.aborted, handlerSignal!.aborted]).toEqual(["retry", null, false])
    await expect(worker.stop()).rejects.toThrow("The worker stop was forced")
    expect(log.all("abort")).toEqual([])
  })

  test("a stop that has resolved keeps its outcome after a force", async () => {
    const worker = startTestWorker(testSchema, { tasks: {} })
    const stopped = worker.stop()
    await stopped
    expect(worker.stop({ force: true })).toBe(stopped)
    await stopped
    expect(worker.state).toBe("stopped")
  })

  test("a session that the heartbeat opens right after a force sends no statement, and a failed release of its connection is reported", async () => {
    const acquiring = Promise.withResolvers<void>()
    const arrived = Promise.withResolvers<Connection>()
    const statements: string[] = []
    let releases = 0
    const connection: Connection = {
      async execute({ text }) {
        statements.push(text)
        return { command: "SELECT", count: 0, columns: [], rows: [] }
      },
      async executeScript() {},
      async release() {
        releases++
        throw releaseError
      },
    }
    const releaseError = new Error("release failed")
    const log = recordEvents()
    const worker = startTestWorker(testSchema, {
      tasks: {},
      onEvent: log.onEvent,
      heartbeatSource: createAcquireOnlyDriver(() => {
        acquiring.resolve()
        return arrived.promise
      }),
    })
    await acquiring.promise
    const stopped = worker.stop({ force: true })
    arrived.resolve(connection)
    await expect(stopped).rejects.toThrow("The worker stop was forced")
    await log.waitFor("release-error")
    expect([statements, releases]).toEqual([[], 1])
    expect(log.all("release-error")).toEqual([{ type: "release-error", error: releaseError }])
  })

  test("a claim that returns after the timeout of stop sends nothing, and its job stays claimed until its lease expires", async () => {
    await enqueue(testSchema.conn, testSchema.table, { task: "t" })
    const resume = await pauseAt(testSchema.conn, "claim_plain")
    const log = recordEvents()
    let statements = 0
    const pool = testSchema.createDriver({ pauses: ["claim_plain"] })
    const worker = startTestWorker(testSchema, {
      driver: {
        ...pool,
        execute(statement) {
          statements++
          return pool.execute(statement)
        },
        acquire() {
          statements++
          return pool.acquire()
        },
      },
      heartbeatSource: testSchema.createDriver({ max: 1 }),
      tasks: { t: { handler: () => {} } },
      onEvent: log.onEvent,
    })
    await waitForPause(testSchema, "claim_plain")
    const sent = statements
    await expect(worker.stop({ timeout: 0.2 })).rejects.toThrow("did not stop within 0.2 s")
    await resume()
    while (only(await jobs(testSchema.conn.query)).state !== "active") await sleep(10)
    await sleep(200)
    expect([statements - sent, log.all("settled"), log.all("start")]).toEqual([0, [], []])
  })

  test.each(["its connection", "confirmation that its lock timeout was set"])(
    "a check of a schedule that gets %s after the timeout of stop writes nothing",
    async gated => {
      const reached = Promise.withResolvers<void>()
      const gate = Promise.withResolvers<void>()
      const released = Promise.withResolvers<void>()
      openAll.push(gate.resolve)
      const hold = async () => {
        reached.resolve()
        await gate.promise
      }
      let resolvedOptions = 0
      const task = defineTask("report").withOptions(() => {
        resolvedOptions++
        return {}
      })
      const worker = startTestWorker(testSchema, {
        driver: {
          ...testSchema.driver,
          async acquire() {
            if (gated === "its connection") await hold()
            const connection = await testSchema.driver.acquire()
            return {
              async execute(statement) {
                const result = await connection.execute(statement)
                if (gated !== "its connection" && statement.parameters.includes("lock_timeout")) {
                  await hold()
                }
                return result
              },
              executeScript: text => connection.executeScript(text),
              async release() {
                await connection.release()
                released.resolve()
              },
            }
          },
        },
        heartbeatSource: testSchema.createDriver({ max: 1 }),
        tasks: {},
        schedules: [toWorkerSchedule(defineSchedule(task, { cron: { minute: "*" } }))],
      })
      await reached.promise
      await expect(worker.stop({ timeout: 0 })).rejects.toThrow("did not stop within 0 s")
      gate.resolve()
      await released.promise
      expect(resolvedOptions).toBe(0)
      expect(await jobs(testSchema.conn.query)).toEqual([])
      expect(
        await testSchema.conn
          .query`select id from ${identifier(testSchema.name, "schedule")}`.pluck(t.text),
      ).toEqual([])
    },
  )

  describe("a check whose function of the scopes is pending", () => {
    /** Starts a worker with a schedule of a scoped task whose function of the scopes waits for `tenants`, counting the connections that the worker reserves from its pool. */
    async function startWithPendingScopes() {
      const called = Promise.withResolvers<void>()
      const tenants = Promise.withResolvers<string[]>()
      openAll.push(() => tenants.resolve([]))
      const counter = { acquired: 0 }
      const task = defineTask("metrics.recalculate", { scoped: true })
      const schedule = defineSchedule(task, {
        cron: { minute: "*" },
        scopes: () => {
          called.resolve()
          return tenants.promise
        },
      })
      const worker = startTestWorker(testSchema, {
        driver: {
          ...testSchema.driver,
          acquire() {
            counter.acquired++
            return testSchema.driver.acquire()
          },
        },
        heartbeatSource: testSchema.createDriver({ max: 1 }),
        tasks: {},
        schedules: [toWorkerSchedule(schedule)],
      })
      await called.promise
      return { worker, tenants, counter }
    }

    test("stop waits for it, and the check enqueues in its scopes before stop resolves", async () => {
      const { worker, tenants } = await startWithPendingScopes()
      const stopped = worker.stop()
      expect(await isPending(stopped)).toBe(true)
      tenants.resolve(["a", "b"])
      await stopped
      expect((await jobs(testSchema.conn.query)).map(job => job.scope)).toEqual(["a", "b"])
    })

    test("after the timeout of stop, the check takes no connection once the function returns, and writes nothing", async () => {
      const { worker, tenants, counter } = await startWithPendingScopes()
      await expect(worker.stop({ timeout: 0.1 })).rejects.toThrow("did not stop within 0.1 s")
      const acquired = counter.acquired
      tenants.resolve(["a"])
      await sleep(200)
      expect(counter.acquired - acquired).toBe(0)
      expect(await jobs(testSchema.conn.query)).toEqual([])
    })
  })

  test("at its timeout, stop does not wait for a stuck heartbeat, whose connection returns to its pool once the heartbeat ends", async () => {
    await enqueue(testSchema.conn, testSchema.table, { task: "t" })
    const gates = createGates({ honorAbort: true })
    const log = recordEvents()
    const heartbeatSource = testSchema.createDriver({ max: 1, pauses: ["heartbeat"] })
    const worker = startTestWorker(testSchema, {
      heartbeatSource,
      tasks: { t: gates.task },
      onEvent: log.onEvent,
    })
    await log.waitFor("start")
    await log.waitFor("heartbeat")
    const resume = await pauseAt(testSchema.conn, "heartbeat")
    await waitForPause(testSchema, "heartbeat")
    await expect(worker.stop({ abortAfter: 0, timeout: 0.5 })).rejects.toThrow(
      "did not stop within 0.5 s",
    )
    expect(log.all("settled").map(e => e.outcome)).toEqual(["requeued"])
    await resume()
    // The pool of one connection gives it once the heartbeat has released it.
    expect(await queryOn(heartbeatSource)`select 1`.get(t.integer)).toBe(1)
    await heartbeatSource.close()
  })

  test("stop aborts handlers before it waits for a claim cycle that waits for a connection a handler holds", async () => {
    await enqueue(testSchema.conn, testSchema.table, { task: "t" })
    const pool = testSchema.createDriver({ max: 1 })
    const held = Promise.withResolvers<void>()
    const log = recordEvents()
    const worker = startTestWorker(testSchema, {
      driver: pool,
      heartbeatSource: testSchema.createDriver({ max: 1 }),
      concurrency: 2,
      tasks: {
        t: {
          async handler(_job, { signal }) {
            const connection = await pool.acquire()
            held.resolve()
            await new Promise(resolve => signal.addEventListener("abort", resolve))
            await connection.release()
            throw signal.reason
          },
        },
      },
      onEvent: log.onEvent,
    })
    await held.promise
    // The next claim cycle waits for the only connection of the pool.
    await sleep(5 * testTimings.pollInterval * 1000)
    const stopped = await Promise.race([
      worker.stop({ abortAfter: 0 }).then(() => true),
      sleep(3000).then(() => false),
    ])
    expect(stopped).toBe(true)
    expect(log.all("settled").map(e => e.outcome)).toEqual(["requeued"])
  })
})
