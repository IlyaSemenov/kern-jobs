// Measurements of the notifications of jobs: the delay from the commit of a job to the start of its handler with the notifications on and off, the claim cycles of idle workers under a stream of jobs of another task by the spacing of the cycles that notifications start, and the commits a second of concurrent producers and the time of an enqueue of many jobs with the triggers disabled and enabled.
// The delay spans the delivery of the notification, the wait for the claim cycle, its statements, and the start of the handler, and the measurements do not tell these apart.
// Run: bun --env-file=.env.test.local src/worker/notifications.bench.ts [dispatch|stream|producers|bulk]

import { migrateJobs } from "../migration/migrate"
import { enqueue, enqueueMany } from "../sql/enqueue"
import { toStatementLabel } from "../sql/statement"
import {
  createTestSchema,
  getStatementLabel,
  sleep,
  type TestSchema,
} from "../test-harness/database"
import { type NotificationRecord, recordNotifications } from "../test-harness/notifications"

import { startRuntime, type Worker } from "./runtime"

/** Returns the value at a quantile of numbers, such as the median at 0.5. */
function quantile(values: number[], q: number): number {
  const sorted = [...values].sort((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))] ?? Number.NaN
}

/** Creates a generator of numbers from 0 to 1 that repeats its sequence for a seed (mulberry32), so that the measurements to compare enqueue at the same times. */
function createRandom(seed: number): () => number {
  let state = seed
  return () => {
    state = (state + 0x6d2b79f5) | 0
    let n = Math.imul(state ^ (state >>> 15), 1 | state)
    n = (n + Math.imul(n ^ (n >>> 7), 61 | n)) ^ n
    return ((n ^ (n >>> 14)) >>> 0) / 4294967296
  }
}

/** Formats the median and the 95th and 99th percentiles of delays in milliseconds. */
const describeDelays = (delays: number[]) =>
  `median ${quantile(delays, 0.5).toFixed(1)} ms, p95 ${quantile(delays, 0.95).toFixed(1)} ms, p99 ${quantile(delays, 0.99).toFixed(1)} ms, min ${Math.min(...delays).toFixed(1)} ms`

/** Options of the idle workers of a measurement. */
interface WorkersOptions {
  workers: number
  /** Whether the jobs of the schema notify, and the workers listen. */
  notifications: boolean
  pollInterval: number
  spacing?: number
}

/** Workers of task `t` of a schema of their own, with the count of their peeks and the start time of each job by its id. */
interface Workers {
  testSchema: TestSchema
  /** Number of peeks of claim cycles that the workers sent. */
  peeks(): number
  /** Monotonic time at which the handler of each job started, by its id. */
  startedAt: Map<string, number>
  stop(): Promise<void>
}

/** Starts idle workers of task `t` on one driver, in a schema of their own, and resolves once all are ready and, with the notifications on, listening. */
async function startWorkers(o: WorkersOptions): Promise<Workers> {
  const testSchema = await createTestSchema()
  const workers: Worker[] = []
  /** Stops the workers that have started and drops the schema. */
  const stop = async () => {
    await Promise.allSettled(workers.map(worker => worker.stop()))
    await testSchema.dispose()
  }
  try {
    await migrateJobs(testSchema.driver, {
      schemaName: testSchema.name,
      notifications: o.notifications,
    })
    const base = testSchema.createDriver({ max: o.workers * 2 + 2 })
    const peekLabel = toStatementLabel("claim:peek")
    let peeks = 0
    const startedAt = new Map<string, number>()
    let listening = 0
    const allListening = Promise.withResolvers<void>()
    for (let i = 0; i < o.workers; i++) {
      workers.push(
        startRuntime({
          driver: {
            ...base,
            execute(statement) {
              if (getStatementLabel(statement.text) === peekLabel) peeks++
              return base.execute(statement)
            },
          },
          table: testSchema.table,
          tasks: {
            t: {
              handler(job) {
                startedAt.set(job.id, performance.now())
              },
            },
          },
          id: `bench-${i}`,
          concurrency: 1,
          lease: 60,
          pollInterval: o.pollInterval,
          notificationSpacing: o.spacing,
          reaper: false,
          checkSchema: async () => ({ notifications: o.notifications }),
          onEvent(event) {
            if (event.type === "listening" && ++listening === o.workers) allListening.resolve()
          },
        }),
      )
    }
    await Promise.all(workers.map(worker => worker.ready))
    if (o.notifications) await allListening.promise
    await sleep(200)
    return {
      testSchema,
      peeks: () => peeks,
      startedAt,
      stop,
    }
  } catch (error) {
    // A start that fails, such as of one of the workers, leaves no worker and no schema.
    await stop()
    throw error
  }
}

/** Milliseconds after its last enqueue within which `measureDelays` expects every job to start. */
const startTimeout = 60_000

/**
 * Enqueues `count` due jobs of task `t`, `gap` milliseconds apart on average, at the same times from its call in every call, whatever the time of each enqueue, and returns the delay of each from the answer to its commit to the start of its handler, in milliseconds.
 * A handler can start before its producer gets that answer, so a delay can be negative.
 * It throws when a job has not started `startTimeout` milliseconds after the last enqueue, which is above the longest poll interval of the measurements.
 * It calls `check` before each enqueue and while it waits, which throws to end the measurement, such as once a load beside it has failed.
 */
async function measureDelays(
  w: Workers,
  count: number,
  gap: number,
  check: () => void = () => {},
): Promise<number[]> {
  const committedAt = new Map<string, number>()
  const random = createRandom(1)
  const started = performance.now()
  let sendAt = 0
  for (let i = 0; i < count; i++) {
    sendAt += gap * (0.5 + random())
    await sleep(Math.max(0, started + sendAt - performance.now()))
    check()
    const { id } = await enqueue(w.testSchema.conn, w.testSchema.table, { task: "t" })
    committedAt.set(id, performance.now())
  }
  const deadline = performance.now() + startTimeout
  while (w.startedAt.size < count) {
    check()
    if (performance.now() > deadline) {
      const missing = [...committedAt.keys()].filter(id => !w.startedAt.has(id))
      throw new Error(
        `${missing.length} of ${count} jobs did not start within ${startTimeout / 1000} s of the last enqueue: ${missing.join(", ")}`,
      )
    }
    await sleep(20)
  }
  return [...committedAt].map(([id, at]) => w.startedAt.get(id)! - at)
}

/** Measures the delay of dispatch of jobs that arrive while every worker is idle, and the peeks a second of the workers during the measurement, which include those of its jobs: of the freed slots and of the cycles that claim them. */
async function dispatchDelay(o: WorkersOptions): Promise<void> {
  const w = await startWorkers(o)
  try {
    const before = w.peeks()
    const started = performance.now()
    const delays = await measureDelays(w, 100, 150)
    const seconds = (performance.now() - started) / 1000
    const peeksPerSecond = (w.peeks() - before) / seconds
    console.log(
      `dispatch, ${o.workers} idle workers, notifications ${o.notifications ? "on" : "off"}, poll ${o.pollInterval} s: ${describeDelays(delays)}; ${peeksPerSecond.toFixed(1)} peeks/s of all workers during the measurement`,
    )
  } finally {
    await w.stop()
  }
}

/**
 * Measures idle workers of task `t` under a stream of jobs of another task, about 200 a second, due in an hour: for `seconds`, the peeks a second of each worker, which claim nothing, and then, for as long, the delay of dispatch of a due job of task `t` enqueued among them about four times a second.
 */
async function unrelatedStream(o: WorkersOptions, seconds: number): Promise<void> {
  const w = await startWorkers(o)
  let measured = false
  let stream: Promise<void> | undefined
  try {
    const { table } = w.testSchema
    const producer = await w.testSchema.connect()
    const dueAt = new Date(Date.now() + 3600_000)
    const started = performance.now()
    let enqueued = 0
    let streamFailure: { error: unknown } | undefined
    /** Throws the error of the stream, without which the measurement tells nothing. */
    const checkStream = () => {
      if (streamFailure) throw streamFailure.error
    }
    // The stream lasts until the last measured job has started, or until the measurement or an enqueue of its own fails.
    stream = (async () => {
      try {
        while (!measured) {
          await enqueue(producer, table, { task: "other", runAt: dueAt })
          enqueued++
          await sleep(4)
        }
      } catch (error) {
        streamFailure = { error }
      }
    })()
    // The cycles of the first half serve the stream alone, so none of them claims.
    await sleep(200)
    const before = w.peeks()
    const countedFrom = performance.now()
    await sleep(seconds * 1000 - 200)
    checkStream()
    const peeks = (w.peeks() - before) / ((performance.now() - countedFrom) / 1000) / o.workers
    const delays = await measureDelays(w, seconds * 4, 250, checkStream)
    measured = true
    await stream
    checkStream()
    const elapsed = (performance.now() - started) / 1000
    console.log(
      `stream of ${(enqueued / elapsed).toFixed(0)} jobs/s of another task, ${o.workers} idle workers, ${o.notifications ? `spacing ${(o.spacing ?? 0) * 1000} ms` : `notifications off, poll ${o.pollInterval} s`}: ${peeks.toFixed(1)} peeks/s per worker; due jobs of the workers: ${describeDelays(delays)}`,
    )
  } finally {
    // The producer stops before the schema that it writes is dropped.
    measured = true
    await stream
    await w.stop()
  }
}

/** Measures the commits a second of producers that each commit one enqueue at a time, for `seconds`. */
async function producerThroughput(
  producers: number,
  mode: "disabled" | "enabled" | "enabled with a listener",
  seconds: number,
): Promise<void> {
  const testSchema = await createTestSchema()
  let listener: NotificationRecord | undefined
  try {
    await migrateJobs(testSchema.driver, {
      schemaName: testSchema.name,
      notifications: mode !== "disabled",
    })
    if (mode === "enabled with a listener") listener = await recordNotifications(testSchema)
    // One at a time, so that none is still opening when a failure of another drops the schema with its connections.
    const conns: Awaited<ReturnType<typeof testSchema.connect>>[] = []
    for (let i = 0; i < producers; i++) conns.push(await testSchema.connect())
    let commits = 0
    const started = performance.now()
    // Every producer ends before the schema is dropped, also when one of them fails.
    const outcomes = await Promise.allSettled(
      conns.map(async conn => {
        while (performance.now() - started < seconds * 1000) {
          await enqueue(conn, testSchema.table, {
            task: "t",
            runAt: new Date(Date.now() + 3600_000),
          })
          commits++
        }
      }),
    )
    for (const outcome of outcomes) if (outcome.status === "rejected") throw outcome.reason
    const elapsed = (performance.now() - started) / 1000
    console.log(
      `${producers} producers, triggers ${mode}: ${(commits / elapsed).toFixed(0)} commits/s`,
    )
  } finally {
    listener?.close()
    await testSchema.dispose()
  }
}

/** Measures the time of one enqueue of `count` jobs, the median of `rounds` statements. */
async function bulkEnqueue(count: number, enabled: boolean, rounds: number): Promise<void> {
  const testSchema = await createTestSchema()
  try {
    await migrateJobs(testSchema.driver, { schemaName: testSchema.name, notifications: enabled })
    const jobs = Array.from({ length: count }, (_, n) => ({ payload: { n } }))
    const times: number[] = []
    for (let i = 0; i < rounds; i++) {
      const started = performance.now()
      await enqueueMany(testSchema.conn, testSchema.table, { task: "t", jobs })
      times.push(performance.now() - started)
    }
    console.log(
      `enqueue of ${count} jobs, triggers ${enabled ? "enabled" : "disabled"}: median ${quantile(times, 0.5).toFixed(0)} ms, range ${Math.min(...times).toFixed(0)} to ${Math.max(...times).toFixed(0)} ms`,
    )
  } finally {
    await testSchema.dispose()
  }
}

const only = process.argv[2]
if (!only || only === "dispatch") {
  for (const workers of [1, 16]) {
    await dispatchDelay({ workers, notifications: true, pollInterval: 30 })
    for (const pollInterval of [1, 0.1]) {
      await dispatchDelay({ workers, notifications: false, pollInterval })
    }
  }
}
if (!only || only === "stream") {
  for (const workers of [1, 16]) {
    await unrelatedStream({ workers, notifications: false, pollInterval: 1 }, 5)
    for (const spacing of [0, 0.01, 0.025, 0.05, 0.1]) {
      await unrelatedStream({ workers, notifications: true, pollInterval: 30, spacing }, 5)
    }
  }
}
if (!only || only === "producers") {
  for (const producers of [1, 16]) {
    for (const mode of ["disabled", "enabled", "enabled with a listener"] as const) {
      await producerThroughput(producers, mode, 3)
    }
  }
}
if (!only || only === "bulk") {
  for (const count of [1000, 40_000]) {
    for (const enabled of [false, true, false, true]) await bulkEnqueue(count, enabled, 7)
  }
}
