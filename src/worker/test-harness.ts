// Test helpers of the worker runtime: recorded events, a worker of a test schema with short timings, a driver that only reserves connections, a driver that watches the peeks and the subscription of a worker, and terminating the backends of a pool or its listening connection.

import {
  type Connection,
  type Driver,
  type ListenHandlers,
  ListenNotSupportedError,
  queryOn,
  type StatementExecutor,
} from "kern-orm/db"

import { toStatementLabel } from "../sql/statement"
import { getStatementLabel, type TestSchema } from "../test-harness/database"

import { schema } from "./db/db"
import { reap } from "./db/lease"
import * as t from "./db/types"
import type { WorkerEvent } from "./events"
import { type RuntimeOptions, startRuntime, type Worker } from "./runtime"

/** Events of a worker in the order of their emission. */
export interface EventLog {
  events: WorkerEvent[]
  onEvent(event: WorkerEvent): void
  /** Returns the first event that matches, waiting for it up to `timeoutMs`. */
  waitFor<T extends WorkerEvent["type"]>(
    type: T,
    pred?: (e: Extract<WorkerEvent, { type: T }>) => boolean,
    timeoutMs?: number,
  ): Promise<Extract<WorkerEvent, { type: T }>>
  /** Returns the events of a type that match. */
  all<T extends WorkerEvent["type"]>(
    type: T,
    pred?: (e: Extract<WorkerEvent, { type: T }>) => boolean,
  ): Extract<WorkerEvent, { type: T }>[]
}

/** Creates an event log to pass as `onEvent` of a worker. */
export function recordEvents(): EventLog {
  const events: WorkerEvent[] = []
  const waiters = new Set<() => void>()
  const all: EventLog["all"] = (type, pred) =>
    events.filter(e => e.type === type && (!pred || pred(e as never))) as never
  return {
    events,
    onEvent(event) {
      events.push(event)
      for (const w of waiters) w()
    },
    all,
    waitFor(type, pred, timeoutMs = 10_000) {
      return new Promise((resolve, reject) => {
        const check = () => {
          const found = all(type, pred)[0]
          if (!found) return false
          waiters.delete(check)
          clearTimeout(timer)
          resolve(found)
          return true
        }
        const timer = setTimeout(() => {
          waiters.delete(check)
          const recent = events.slice(-5).map(e => e.type)
          reject(
            new Error(
              `event ${type} not seen within ${timeoutMs} ms; recent: ${recent.join(", ")}`,
            ),
          )
        }, timeoutMs)
        if (!check()) waiters.add(check)
      })
    },
  }
}

/** Timings of test workers in seconds: a short lease, frequent heartbeats, and fast polling. */
export const testTimings = {
  lease: 1,
  heartbeatInterval: 0.1,
  abortMargin: 0.3,
  pollInterval: 0.02,
} as const

/**
 * Starts a worker on the pool of a test schema with test timings and without a reaper.
 * Call `stopTestWorkers` before `dispose` of the schema, whose pools wait for the connections that workers hold.
 */
export function startTestWorker(
  testSchema: TestSchema,
  options: Partial<RuntimeOptions> & Pick<RuntimeOptions, "tasks">,
): Worker {
  const worker = startRuntime({
    driver: testSchema.driver,
    table: testSchema.table,
    id: `test-${++started}`,
    concurrency: 1,
    reaper: false,
    ...testTimings,
    ...options,
  })
  workers.add(worker)
  return worker
}

const workers = new Set<Worker>()
let started = 0

/** Stops the workers that `startTestWorker` started and that are still running. */
export async function stopTestWorkers(): Promise<void> {
  // A worker that cannot stop fails the teardown of its own test only.
  const stopping = [...workers]
  workers.clear()
  // A stop rejects only at a timeout that the test passed to it, which the test has checked.
  await Promise.all(stopping.map(w => w.stop({ abortAfter: 0 }).catch(() => {})))
}

/** Creates a driver that reserves connections with `acquire`, rejects statements and scripts on its pool, and cannot listen. */
export function createAcquireOnlyDriver(acquire: () => Promise<Connection>): Driver {
  const unexpected = async () => {
    throw new Error("the driver runs no statement on its pool")
  }
  return {
    acquire,
    execute: unexpected,
    executeScript: unexpected,
    close: async () => {},
    listen: () => {
      throw new ListenNotSupportedError("the driver only reserves connections")
    },
  }
}

/** Driver of a worker that a test watches, which `watchDriver` creates. */
export interface WatchedDriver {
  driver: Driver
  /** Number of peeks of claim cycles that the pool was sent. */
  peeks: number
  /** Number of calls of `listen`, also of ones that threw. */
  listens: number
  /** Number of subscriptions that were closed. */
  closes: number
  /** Payloads of the notifications of the subscription, also of the dropped ones. */
  payloads: string[]
  /** While true, the subscription gets no notification. */
  dropping: boolean
  /** Handlers of the latest subscription, which a test calls as the driver would. */
  handlers: ListenHandlers | undefined
  /**
   * Resolves once the worker listens and sleeps, so that the next claim cycle before its poll is one that the test starts, such as by a notification.
   * It keeps the first `onListening` of the driver from the worker until the worker is ready, so that the cycles of its start have ended, then passes it, which starts one cycle, and waits for the end of that cycle, whose peek finds no job, by its read of the next run time.
   * Call it as the worker starts: it throws once the worker has been told that it listens.
   */
  idle(worker: Pick<Worker, "ready">): Promise<void>
  /** Resolves once the subscription has received `count` notifications with the payload, one by default. */
  received(payload: string, count?: number): Promise<void>
  /**
   * Resolves once the pool has answered a read of the next run time, also with an error, that the worker sent after more than `sent` peeks.
   * A test passes `peeks` read before it woke the worker, so that the read ends a cycle that began after the wake.
   */
  cycleEnded(sent: number): Promise<void>
}

/**
 * Wraps the driver of a worker so that a test counts the peeks of its claim cycles, which a cycle sends first, and its reads of the next run time, and watches its subscription to notifications: its calls, its notifications, which the test can drop, and its close.
 * `listen` replaces `listen` of the driver, such as by one that throws.
 */
export function watchDriver(base: Driver, o: { listen?: Driver["listen"] } = {}): WatchedDriver {
  const peekLabel = toStatementLabel("claim:peek")
  const nextDueLabel = toStatementLabel("claim:next-due")
  // The peeks sent before the latest read of the next run time that the pool answered.
  let peeksBeforeRead = 0
  // `idle` keeps `onListening` of the driver from the worker.
  let holding = false
  // The driver reported that it listens while `idle` kept it from the worker.
  let held = false
  // The worker was told that it listens.
  let told = false
  const waiters = new Set<() => void>()
  const update = () => {
    for (const waiter of waiters) waiter()
  }
  /** Resolves once `check` holds, checking it at once and after each statement and each call of a handler. */
  const until = (check: () => boolean) =>
    new Promise<void>(resolve => {
      const waiter = () => {
        if (!check()) return
        waiters.delete(waiter)
        resolve()
      }
      waiters.add(waiter)
      waiter()
    })
  const listen = o.listen ?? base.listen
  const watched: WatchedDriver = {
    driver: {
      ...base,
      async execute(statement) {
        const label = getStatementLabel(statement.text)
        if (label === peekLabel) watched.peeks++
        const peeks = watched.peeks
        try {
          return await base.execute(statement)
        } finally {
          if (label === nextDueLabel) peeksBeforeRead = peeks
          update()
        }
      },
      listen(channel, handlers) {
        watched.listens++
        watched.handlers = handlers
        const subscription = listen(channel, {
          ...handlers,
          onNotification(payload) {
            watched.payloads.push(payload)
            if (!watched.dropping) handlers.onNotification(payload)
            update()
          },
          onListening() {
            if (holding) held = true
            else {
              told = true
              handlers.onListening?.()
            }
            update()
          },
        })
        const close = () => {
          watched.closes++
          subscription.close()
        }
        return { close, [Symbol.dispose]: close }
      },
    },
    peeks: 0,
    listens: 0,
    closes: 0,
    payloads: [],
    dropping: false,
    handlers: undefined,
    async idle(worker) {
      if (told) throw new Error("idle must be called before the worker is told that it listens")
      holding = true
      await worker.ready
      await until(() => held)
      holding = false
      told = true
      // A cycle may run, such as of a poll: then the wake starts one more after it, whose peek is sent after these.
      const sent = watched.peeks
      watched.handlers!.onListening?.()
      await watched.cycleEnded(sent)
    },
    received: (payload, count = 1) =>
      until(() => watched.payloads.filter(received => received === payload).length >= count),
    cycleEnded: sent => until(() => peeksBeforeRead > sent),
  }
  return watched
}

/**
 * Terminates the backend of the listening connection of a pool with an `application_name`, and resolves once it has exited.
 * It finds the backend by its latest statement, a `LISTEN`, since the listening connection of a driver runs no other.
 */
export async function terminateListener(
  observer: StatementExecutor,
  applicationName: string,
): Promise<void> {
  const terminated = await queryOn(observer)`
    select count(*) filter (where pg_terminate_backend(pid, 5000))::int from pg_stat_activity
    where application_name = ${applicationName} and query ~* '^listen ' and pid <> pg_backend_pid()`.get(
    t.integer,
  )
  if (terminated !== 1) throw new Error(`terminated ${terminated} listening backends, not one`)
}

/** Terminates the backends of the connections with an `application_name`; returns how many it terminated. */
export async function terminateBackends(
  observer: StatementExecutor,
  applicationName: string,
): Promise<number> {
  // A backend that exits between the selection and the call is not terminated: `pg_terminate_backend` returns false for it.
  return await queryOn(observer)`
    select count(*) filter (where terminated)::int from (
      select pg_terminate_backend(pid) as terminated from pg_stat_activity
      where application_name = ${applicationName} and pid <> pg_backend_pid()
    ) s`.get(t.integer)
}

/** Moves the lease of a job into the past and reaps it in one transaction, while its handler may still run. */
export async function reapNow(testSchema: TestSchema, id: string): Promise<void> {
  const conn = await testSchema.connect()
  await conn.query`begin`
  await conn.query`
    update ${schema.job} set lease_until = now() - interval '1 second' where id = ${id}`
  await reap(conn.query)
  await conn.query`commit`
  await conn.close()
}
