// Workers through the public API on the drivers that the documentation connects: jobs that `createJobs` enqueued run with their payloads and metadata, the errors of handlers decide their retries and reach `onError`, a batch retries only the items that its handler reports as failed and fails for good with them, a job that failed for good runs again after `jobs.retry`, a job taken too late to keep its lease fails without running, `stop` aborts the signal of a running handler, whose job returns without spending its attempt, and with the notifications that `migrateJobs` turned on, a job that commits starts long before the next poll, also on a worker of a role that cannot alter the job table, and how often an idle worker without `pollInterval` checks for jobs.

import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { setTimeout as sleep } from "node:timers/promises"

import { createJobs, defineTask, fixedBackoff, type JobFailure, type JobInfo } from "kern-jobs"
import { nodePostgresDriver } from "kern-jobs/drivers/node-postgres"
import { postgresJsDriver } from "kern-jobs/drivers/postgres-js"
import { migrateJobs } from "kern-jobs/migrations"
import {
  BatchItemsError,
  defineManifest,
  type Driver,
  HandlerAbort,
  type Manifest,
  RetryError,
  startWorker,
  TerminalError,
  type Worker,
  type WorkerErrorInfo,
} from "kern-jobs/worker"
import pg from "pg"
import postgres from "postgres"

import { createTestSchema, databaseUrl, type TestSchema } from "../testing/database"

/** Drivers of the test database, whose connections take `role` as their role when it is given. */
const drivers: [string, (role?: string) => Driver][] = [
  [
    "postgres.js",
    role =>
      postgresJsDriver(
        postgres(databaseUrl(), {
          max: 3,
          ...(role ? { connection: { options: `-c role=${role}` } } : {}),
        }),
      ),
  ],
  [
    "node-postgres",
    role =>
      nodePostgresDriver(
        new pg.Pool({
          connectionString: databaseUrl(),
          max: 3,
          ...(role ? { options: `-c role=${role}` } : {}),
        }),
      ),
  ],
]

/**
 * Wraps the driver of a worker so that a test counts the peeks that start its claim cycles, sees the parameters of its latest read of the next run time, and waits until the worker listens for notifications and sleeps.
 */
function watchWorkerDriver(driver: Driver) {
  // The peeks sent before the latest read of the next run time that the pool answered.
  let peeksBeforeRead = 0
  // `idle` keeps `onListening` of the driver from the worker.
  let holding = false
  const held = Promise.withResolvers<void>()
  // Tells the worker that it listens.
  let tell: (() => void) | undefined
  let answer: (() => void) | undefined
  const watched = {
    /** Number of peeks that the worker sent. */
    peeks: 0,
    /** Parameters of the latest read of the next run time that the worker sent, among them its horizon in seconds, the longest sleep of the worker. */
    nextDueParameters: [] as readonly unknown[],
    /**
     * Resolves once the worker listens and sleeps, so that the next claim cycle before its poll is one that a notification starts.
     * It keeps the first `onListening` of the driver from the worker until the worker is ready, so that the cycles of its start have ended, then passes it, which starts one cycle, and waits for the end of that cycle, whose peek finds no job, by its read of the next run time.
     * Call it as the worker starts, before its driver listens.
     */
    async idle(worker: Pick<Worker, "ready">): Promise<void> {
      holding = true
      await worker.ready
      await held.promise
      holding = false
      const sent = watched.peeks
      const ended = Promise.withResolvers<void>()
      answer = () => {
        if (peeksBeforeRead > sent) ended.resolve()
      }
      tell!()
      await ended.promise
    },
    driver: {
      ...driver,
      async execute(statement) {
        const isPeek = statement.text.startsWith("/* kern-jobs:claim:peek */")
        const isNextDue = statement.text.startsWith("/* kern-jobs:claim:next-due */")
        if (isPeek) watched.peeks++
        if (isNextDue) watched.nextDueParameters = statement.parameters
        const peeks = watched.peeks
        try {
          return await driver.execute(statement)
        } finally {
          if (isNextDue) peeksBeforeRead = peeks
          answer?.()
        }
      },
      listen(channel, handlers) {
        tell = () => handlers.onListening?.()
        return driver.listen(channel, {
          ...handlers,
          onListening() {
            if (holding) held.resolve()
            else handlers.onListening?.()
          },
        })
      },
    } satisfies Driver,
  }
  return watched
}

const indexProduct = defineTask("search.indexProduct", { maxAttempts: 3 })
  .withPayload<{ productId: string }>()
  .withKey(({ productId }) => `product:${productId}`)
const renderPreview = defineTask("documents.renderPreview", {
  backoff: fixedBackoff(100),
}).withPayload<{ documentId: string }>()
const syncAccount = defineTask("accounts.sync").withPayload<{ accountId: string }>()
const importFeed = defineTask("feeds.import", { maxAttempts: 1 }).withPayload<{ feedId: string }>()
const rebuildPages = defineTask("pages.rebuild", {
  key: true,
  maxAttempts: 2,
  backoff: fixedBackoff(0.2),
}).withBatchPayload<{ pageId: string; token: string }>({ maxItems: 5 })

/** Rebuilds each page of a batch, and reports the pages whose rebuild throws, with their ids in the messages of their errors. */
function rebuildEach(rebuild: (pageId: string) => void) {
  return (pages: { pageId: string }[]) => {
    const failures = new Map<number, unknown>()
    for (const [index, { pageId }] of pages.entries()) {
      try {
        rebuild(pageId)
      } catch (error) {
        let reason: string
        try {
          reason = String(error instanceof Error ? error.message : error)
        } catch {
          reason = "unprintable error"
        }
        failures.set(index, new Error(`rebuild ${pageId}: ${reason}`, { cause: error }))
      }
    }
    if (failures.size > 0) throw new BatchItemsError(failures)
  }
}

/** Returns pages of the ids 1 to `count`, each with a token that no error may copy. */
const pagesOf = (count: number) =>
  Array.from({ length: count }, (_, i) => ({ pageId: String(i + 1), token: `secret-${i + 1}` }))

let testSchema: TestSchema
beforeEach(async () => {
  testSchema = await createTestSchema()
})
afterEach(async () => {
  await testSchema.dispose()
})

/**
 * Returns the task, state, attempts, error, and seconds until the run time of the jobs of the test schema by id; the seconds are rounded to tens, so that the time that the test takes does not change them.
 */
async function jobRows() {
  const { rows } = await testSchema.pool.query(
    `select task, state, attempts, last_error, round(extract(epoch from run_at - now()), -1)::int as due
     from "${testSchema.name}".job order by id`,
  )
  return rows.map(row => [row.task, row.state, row.attempts, row.last_error, row.due])
}

for (const [name, createDriver] of drivers) {
  describe(name, () => {
    let driver: Driver
    let worker: Worker | undefined
    beforeEach(() => {
      driver = createDriver()
    })
    afterEach(async () => {
      await worker?.stop()
      worker = undefined
      await driver.close()
    })

    const createTestJobs = () => createJobs(() => testSchema.pool, { schemaName: testSchema.name })

    /** Starts the worker of the test, which polls fast, with the reports of its `onError`. */
    function start(
      manifest: Manifest,
      o: { concurrency?: number; driver?: Driver; lease?: number } = {},
    ) {
      const reports: [unknown, WorkerErrorInfo][] = []
      worker = startWorker(o.driver ?? driver, {
        manifest,
        schemaName: testSchema.name,
        concurrency: o.concurrency,
        lease: o.lease,
        pollInterval: 0.02,
        onError: (error, info) => reports.push([error, info]),
      })
      return { worker, reports }
    }

    test("runs an enqueued job with its payload and metadata and deletes it", async () => {
      const ran = Promise.withResolvers<[{ productId: string }, JobInfo]>()
      const { id } = await createTestJobs().enqueue(indexProduct, { productId: "42" })
      const { worker, reports } = start(
        defineManifest({
          tasks: [indexProduct.implement((payload, { job }) => ran.resolve([payload, job]))],
        }),
      )
      expect(await ran.promise).toEqual([
        { productId: "42" },
        {
          id,
          scope: null,
          attempt: 1,
          maxAttempts: 3,
          priority: 0,
          key: "product:42",
          queue: null,
        },
      ])
      await worker.stop()
      expect([await jobRows(), reports]).toEqual([[], []])
    })

    test("retries a failed job after the backoff of its task or the delay of a RetryError, and fails it for good after a TerminalError", async () => {
      const jobs = createTestJobs()
      await jobs.enqueue(indexProduct, { productId: "" })
      await jobs.enqueue(renderPreview, { documentId: "7" })
      await jobs.enqueue(syncAccount, { accountId: "3" })
      const errors = [
        new TerminalError("no product"),
        new Error("the renderer is down"),
        new RetryError("the account is busy", { delay: 30 }),
      ]
      const thrown = errors.map(() => Promise.withResolvers<void>())
      const fail = (index: number) => () => {
        thrown[index]!.resolve()
        throw errors[index]
      }
      const { worker, reports } = start(
        defineManifest({
          tasks: [
            indexProduct.implement(fail(0)),
            renderPreview.implement(fail(1)),
            syncAccount.implement(fail(2)),
          ],
        }),
        { concurrency: 3 },
      )
      await Promise.all(thrown.map(t => t.promise))
      await worker.stop()
      expect(await jobRows()).toEqual([
        ["search.indexProduct", "failed", 1, "no product", 0],
        ["documents.renderPreview", "pending", 1, "the renderer is down", 100],
        ["accounts.sync", "pending", 1, "the account is busy", 30],
      ])
      const byTask = new Map(
        reports.map(([error, info]) =>
          info.source === "handler" ? [info.task, [error, info.decision]] : ["", [error]],
        ),
      )
      expect(byTask).toEqual(
        new Map<string, unknown[]>([
          ["search.indexProduct", [errors[0], "terminal"]],
          ["documents.renderPreview", [errors[1], "retry"]],
          ["accounts.sync", [errors[2], "retry"]],
        ]),
      )
    })

    test("a batch retries only the items that its handler reports as failed, after the backoff of the task, and an ordinary error retries all its items", async () => {
      const jobs = createTestJobs()
      await jobs.enqueueItems(rebuildPages, pagesOf(5))
      const runs: [string[], number][] = []
      const done = Promise.withResolvers<void>()
      const { worker, reports } = start(
        defineManifest({
          tasks: [
            rebuildPages.implement((pages, { job }) => {
              runs.push([pages.map(page => page.pageId), job.attempt])
              if (job.attempt === 2) return done.resolve()
              return rebuildEach(pageId => {
                if (pageId === "2") throw new Error("timeout")
              })(pages)
            }),
          ],
        }),
      )
      await done.promise
      await worker.stop()
      expect(runs).toEqual([
        [["1", "2", "3", "4", "5"], 1],
        [["2"], 2],
      ])
      expect(reports.map(([error, info]) => [error instanceof BatchItemsError, info])).toEqual([
        [true, expect.objectContaining({ source: "handler", decision: "retry" })],
      ])
      expect(await jobRows()).toEqual([])

      // An ordinary error keeps every item.
      await jobs.enqueueItems(rebuildPages, pagesOf(2))
      const retried = Promise.withResolvers<string[]>()
      const second = start(
        defineManifest({
          tasks: [
            rebuildPages.implement((pages, { job }) => {
              if (job.attempt === 1) throw new Error("the renderer is down")
              retried.resolve(pages.map(page => page.pageId))
            }),
          ],
        }),
      )
      expect(await retried.promise).toEqual(["1", "2"])
      await second.worker.stop()
    })

    test("a batch whose item fails on every attempt fails for good with only that item, which its error names and onFailure gets", async () => {
      await createTestJobs().enqueueItems(rebuildPages, pagesOf(5))
      const failed = Promise.withResolvers<JobFailure<{ pageId: string; token: string }[]>>()
      const { worker } = start(
        defineManifest({
          tasks: [
            rebuildPages.implement(
              rebuildEach(pageId => {
                if (pageId === "2") throw new Error("timeout")
              }),
              { onFailure: failure => failed.resolve(failure) },
            ),
          ],
        }),
      )
      const failure = await failed.promise
      await worker.stop()
      const message = '1 of 1 batch item failed in attempt 2\n#0: "rebuild 2: timeout"'
      expect([failure.payload, failure.error.message, failure.job.attempt]).toEqual([
        [{ pageId: "2", token: "secret-2" }],
        message,
        2,
      ])
      expect(await jobRows()).toEqual([["pages.rebuild", "failed", 2, message, 0]])
    })

    test("a job that failed for good runs again from its first attempt after jobs.retry", async () => {
      const jobs = createTestJobs()
      const { id } = await jobs.enqueue(importFeed, { feedId: "9" })
      const runs: JobInfo[] = []
      const completed = Promise.withResolvers<void>()
      const error = new Error("the feed is down")
      const { worker, reports } = start(
        defineManifest({
          tasks: [
            importFeed.implement((_payload, { job }) => {
              runs.push(job)
              if (runs.length === 1) throw error
              completed.resolve()
            }),
          ],
        }),
      )
      while ((await jobRows())[0]?.[1] !== "failed") await new Promise(r => setTimeout(r, 20))
      expect(await jobs.retry(id)).toEqual({ retried: true })
      await completed.promise
      await worker.stop()
      expect(runs.map(job => [job.id, job.attempt])).toEqual([
        [id, 1],
        [id, 1],
      ])
      // The only attempt of the first run is its last one, so the worker decides to fail the job for good.
      const decisions = reports.map(([reported, info]) => [
        reported,
        info.source === "handler" && info.decision,
      ])
      expect([await jobRows(), decisions]).toEqual([[], [[error, "terminal"]]])
    })

    test("a job whose claim returns after the deadline of its lease fails without running its handler, and onError gets it", async () => {
      const { id } = await createTestJobs().enqueue(importFeed, { feedId: "9" })
      let slowed = false
      // Returns the result of the first claim of a job after the lease would need a heartbeat.
      const slow: Driver = {
        ...driver,
        async execute(statement) {
          const result = await driver.execute(statement)
          // The peek of a claim cycle returns a row also without a job.
          if (
            !slowed &&
            result.rows.length > 0 &&
            /\/\* kern-jobs:claim:(plain|queued) /.test(statement.text)
          ) {
            slowed = true
            await new Promise(resolve => setTimeout(resolve, 1000))
          }
          return result
        },
      }
      let calls = 0
      const { worker, reports } = start(
        defineManifest({ tasks: [importFeed.implement(() => void calls++)] }),
        { driver: slow, lease: 1 },
      )
      while ((await jobRows())[0]?.[1] !== "failed") await new Promise(r => setTimeout(r, 20))
      await worker.stop()
      expect([calls, await jobRows()]).toEqual([
        0,
        [
          [
            "feeds.import",
            "failed",
            1,
            "lease confirmation deadline passed before the handler started",
            0,
          ],
        ],
      ])
      expect(reports.map(([error, info]) => [(error as Error).message, info])).toEqual([
        [
          `Job ${id} of task feeds.import was taken after the deadline of its lease, so its handler did not run, and the attempt counts`,
          { source: "claim" },
        ],
      ])
    })

    test("stop aborts the signal of a running handler with a HandlerAbort, and its job returns without spending its attempt or reaching onError", async () => {
      const aborted = Promise.withResolvers<unknown>()
      await createTestJobs().enqueue(syncAccount, { accountId: "3" })
      const started = Promise.withResolvers<void>()
      const { worker, reports } = start(
        defineManifest({
          tasks: [
            syncAccount.implement(
              (_, { signal }) =>
                new Promise((_resolve, reject) => {
                  signal.addEventListener("abort", () => {
                    aborted.resolve(signal.reason)
                    reject(signal.reason)
                  })
                  started.resolve()
                }),
            ),
          ],
        }),
      )
      await started.promise
      await worker.stop({ abortAfter: 0 })
      const reason = await aborted.promise
      expect(reason).toBeInstanceOf(HandlerAbort)
      expect([(reason as HandlerAbort).reason, reports]).toEqual(["stop", []])
      expect((await jobRows()).map(row => row.slice(0, 4))).toEqual([
        ["accounts.sync", "pending", 0, null],
      ])
    })

    describe("with the notifications on", () => {
      /** Poll interval of the workers in seconds, far above the window of the tests. */
      const pollInterval = 30
      /** Time in milliseconds within which a committed job must start. */
      const window = 5000

      /**
       * Starts a worker of `syncAccount` on a watched driver that sleeps the poll interval, and resolves once it listens and sleeps.
       * `started` resolves to the time at which the handler of the first job starts, or to `Infinity` once the window has passed since `waitForStart` was called.
       */
      async function startSleepingWorker(workerDriver: Driver) {
        const reports: [unknown, WorkerErrorInfo][] = []
        const watched = watchWorkerDriver(workerDriver)
        const started = Promise.withResolvers<number>()
        let starts = 0
        worker = startWorker(watched.driver, {
          manifest: defineManifest({
            tasks: [
              syncAccount.implement(() => {
                starts++
                started.resolve(Date.now())
              }),
            ],
          }),
          schemaName: testSchema.name,
          pollInterval,
          onError: (error, info) => reports.push([error, info]),
        })
        await watched.idle(worker)
        return {
          watched,
          reports,
          starts: () => starts,
          waitForStart: () => Promise.race([started.promise, sleep(window).then(() => Infinity)]),
        }
      }

      test("a job that commits while the worker sleeps a poll interval of 30 seconds starts within a few seconds, and an open transaction and a rollback start nothing", async () => {
        await migrateJobs(driver, { schemaName: testSchema.name, notifications: true })
        const { watched, reports, starts, waitForStart } = await startSleepingWorker(driver)
        const client = await testSchema.pool.connect()
        try {
          const jobs = createJobs(() => client, { schemaName: testSchema.name })
          const peeks = watched.peeks
          await client.query("begin")
          await jobs.enqueue(syncAccount, { accountId: "1" })
          await sleep(300)
          await client.query("rollback")
          await sleep(300)
          expect([watched.peeks, starts()]).toEqual([peeks, 0])
          await client.query("begin")
          await jobs.enqueue(syncAccount, { accountId: "2" })
          await sleep(300)
          expect([watched.peeks, starts()]).toEqual([peeks, 0])
          const committedAt = Date.now()
          await client.query("commit")
          expect((await waitForStart()) - committedAt).toBeLessThan(window)
        } finally {
          client.release()
        }
        await worker!.stop()
        expect([await jobRows(), reports]).toEqual([[], []])
      }, 20_000)

      test("a worker of a role that cannot alter the job table listens for the notifications that the owner of the schema turned on", async () => {
        const role = `worker_${testSchema.name}`
        const schemaName = `"${testSchema.name}"`
        await migrateJobs(driver, { schemaName: testSchema.name, notifications: true })
        await testSchema.pool.query(`
            create role ${role};
            grant usage on schema ${schemaName} to ${role};
            grant select, insert, update, delete on all tables in schema ${schemaName} to ${role};
            grant usage on all sequences in schema ${schemaName} to ${role}`)
        const restricted = createDriver(role)
        try {
          const { reports, waitForStart } = await startSleepingWorker(restricted)
          // The role cannot change the notifications: a call without the option would turn them off.
          await expect(migrateJobs(restricted, { schemaName: testSchema.name })).rejects.toThrow(
            "must be owner of table job",
          )
          const committedAt = Date.now()
          await createTestJobs().enqueue(syncAccount, { accountId: "3" })
          expect((await waitForStart()) - committedAt).toBeLessThan(window)
          await worker!.stop()
          expect([await jobRows(), reports]).toEqual([[], []])
        } finally {
          await worker?.stop()
          await restricted.close()
          await testSchema.pool.query(`drop owned by ${role}; drop role ${role}`)
        }
      }, 20_000)
    })

    describe("without pollInterval", () => {
      /** Milliseconds during which the tests count the peeks of an idle worker. */
      const span = 2500
      /** Time in milliseconds within which a job must start that a worker checking every second finds, far below the 30 seconds of a worker that listens. */
      const window = 3000

      /**
       * Starts a worker of `syncAccount` without `pollInterval`, or with the given one, on a watched driver.
       * `waitForStart` resolves to the time at which the handler of its first job starts, or to `Infinity` once `timeout` milliseconds have passed since its call.
       */
      function startDefaultWorker(o: { pollInterval?: number } = {}) {
        const watched = watchWorkerDriver(driver)
        const started = Promise.withResolvers<number>()
        const reports: [unknown, WorkerErrorInfo][] = []
        const defaultWorker = startWorker(watched.driver, {
          manifest: defineManifest({
            tasks: [syncAccount.implement(() => started.resolve(Date.now()))],
          }),
          schemaName: testSchema.name,
          pollInterval: o.pollInterval,
          onError: (error, info) => reports.push([error, info]),
        })
        return {
          worker: defaultWorker,
          watched,
          reports,
          waitForStart: (timeout = window) =>
            Promise.race([started.promise, sleep(timeout).then(() => Infinity)]),
        }
      }

      /** Returns the peeks that each watched worker sends during the span. */
      async function countPeeks(...watched: { peeks: number }[]): Promise<number[]> {
        const before = watched.map(w => w.peeks)
        await sleep(span)
        return watched.map((w, i) => w.peeks - before[i]!)
      }

      test("an idle worker checks every second with the notifications off, and every 30 seconds while it listens, unless pollInterval is given", async () => {
        const polling = startDefaultWorker()
        try {
          await polling.worker.ready
          const [peeks] = await countPeeks(polling.watched)
          expect(peeks).toBeGreaterThanOrEqual(2)
          expect(peeks).toBeLessThanOrEqual(3)
          expect(polling.watched.nextDueParameters).toContain("1")
        } finally {
          await polling.worker.stop()
        }

        await migrateJobs(driver, { schemaName: testSchema.name, notifications: true })
        const listening = startDefaultWorker()
        const explicit = startDefaultWorker({ pollInterval: 0.5 })
        try {
          await Promise.all([
            listening.watched.idle(listening.worker),
            explicit.watched.idle(explicit.worker),
          ])
          const [idle, given] = await countPeeks(listening.watched, explicit.watched)
          expect(idle).toBe(0)
          expect(given).toBeGreaterThanOrEqual(3)
          expect(given).toBeLessThanOrEqual(5)
          // The span is too short to tell a poll every 30 seconds from a longer one.
          expect(listening.watched.nextDueParameters).toContain("30")
          expect(explicit.watched.nextDueParameters).toContain("0.5")
          expect([listening.reports, explicit.reports]).toEqual([[], []])
        } finally {
          await Promise.all([listening.worker.stop(), explicit.worker.stop()])
        }
      }, 20_000)

      test("a worker that has seen the next job of a queue wait for the active job of another worker starts it about a second after that job ends, with no notification", async () => {
        await migrateJobs(driver, { schemaName: testSchema.name, notifications: true })
        const jobs = createTestJobs()
        const ran = Promise.withResolvers<void>()
        const held = Promise.withResolvers<void>()
        await jobs.enqueue(importFeed, { feedId: "1" }, { queue: "account:1" })
        await jobs.enqueue(syncAccount, { accountId: "1" }, { queue: "account:1" })
        const holder = startWorker(driver, {
          manifest: defineManifest({
            tasks: [
              importFeed.implement(async () => {
                ran.resolve()
                await held.promise
              }),
            ],
          }),
          schemaName: testSchema.name,
        })
        try {
          await ran.promise
          const waiting = startDefaultWorker()
          worker = waiting.worker
          // The cycle of the subscription has found the next job due and its queue busy.
          await waiting.watched.idle(waiting.worker)
          held.resolve()
          await holder.stop()
          const endedAt = Date.now()
          expect((await waiting.waitForStart()) - endedAt).toBeLessThan(window)
          await waiting.worker.stop()
          expect([await jobRows(), waiting.reports]).toEqual([[], []])
        } finally {
          held.resolve()
          await holder.stop()
        }
      }, 20_000)

      test("a delayed job starts at its run time while the worker listens", async () => {
        await migrateJobs(driver, { schemaName: testSchema.name, notifications: true })
        const listening = startDefaultWorker()
        worker = listening.worker
        await listening.watched.idle(listening.worker)
        const enqueuedAt = Date.now()
        await createTestJobs().enqueue(syncAccount, { accountId: "1" }, { delay: 3 })
        const delay = (await listening.waitForStart(3000 + window)) - enqueuedAt
        expect(delay).toBeGreaterThanOrEqual(2900)
        expect(delay).toBeLessThan(4500)
      }, 20_000)
    })
  })
}
