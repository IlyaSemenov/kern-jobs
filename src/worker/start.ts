// Worker of an application: checks its options, fills their defaults, and starts the runtime on a driver of kern-db with the tasks of a manifest, which checks its schema before it takes jobs, reporting the errors of the runtime to `onError`.

import { hostname } from "node:os"

import type { Driver } from "kern-orm/db"

import { checkCount, isStorableText, storableTextRule } from "../limits"
import { checkJobSchema } from "../migration/migrate"
import { toWorkerSchedules } from "../schedule/schedule"
import { createJobTable, DEFAULT_SCHEMA_NAME } from "../sql/job-table"
import type { Manifest } from "../task/manifest"
import type { RunHandler } from "../task/run-handler"
import { isLease, type JobInfo, leaseRange } from "../task/task"

import { checkDriver } from "./driver"
import type { AbortReason, WorkerEvent } from "./events"
import { intervalRange, isInterval, isTimerDelay, timerDelayRange } from "./loop"
import { startRuntime, type StopOptions, type Worker } from "./runtime"
import { toJobInfo, toWorkerTasks } from "./tasks"

/** Options of the reaper of a worker. */
export interface WorkerReaperOptions {
  /** Seconds between the searches for jobs whose lease expired; 5 by default. */
  interval?: number | undefined
  /** Jobs that one search returns to pending; a search that returns as many starts the next one at once; 100 by default. */
  limit?: number | undefined
}

/**
 * Details of an error of a worker, which `onError` gets beside the error, by `source`:
 * - `handler`: the handler of a job threw; `decision` tells what the worker decided then, before it records the outcome: `retry` to run the job again, or `terminal` to fail it for good, such as on its last attempt, and `aborted` tells why the signal of the handler was aborted before that, or is `null`;
 * - `backoff`: the worker got no valid delay of a retry from the backoff of the task or from the error that the handler threw: the error is what getting it threw, or a `RangeError` for a delay outside its range, and the worker uses the default backoff if the job returns to pending;
 * - `settlement`: a statement that records the outcome of a job failed; the worker retries it, and a job whose outcome it cannot record returns to pending once its lease expires, or fails on its last attempt;
 * - `schema`: the schema of kern-jobs is not up to date, such as before `migrateJobs`, or checking it failed; the worker takes no jobs and checks again after the poll interval;
 * - `schedule`: the worker could not check the schedule identified by `info.id` and tries again in its next round;
 * - `claim`: taking jobs, or returning the jobs of a dead worker of its id at its start, failed, which the worker tries again after the poll interval, or a job was taken too late to keep its lease, and the worker failed it without running its handler;
 * - `heartbeat`: extending the leases of the running jobs failed, or another running worker holds the id of the worker, which the worker tries again;
 * - `reaper`: returning the jobs of expired leases failed, which the worker tries again;
 * - `listen`: listening for the notifications of new jobs failed, and the worker finds jobs by its poll: the driver lost its listening connection or failed to reconnect, which it tries again, or the driver could not subscribe the worker at all, which the worker tries again only when it restarts;
 * - `release`: the driver failed to release a connection, or the lock of the id of the worker on it;
 * - `worker`: the worker itself failed unexpectedly and goes on.
 *
 * A minor version of kern-jobs may add a source.
 */
export type WorkerErrorInfo =
  | {
      source: "handler"
      task: string
      job: JobInfo
      aborted: AbortReason | null
      decision: "retry" | "terminal"
    }
  | { source: "backoff" | "settlement"; task: string; job: JobInfo }
  | { source: "schedule"; id: string }
  | { source: "schema" | "claim" | "heartbeat" | "reaper" | "listen" | "release" | "worker" }

/** Options of `startWorker`. */
export interface WorkerOptions {
  /** Implementations of the tasks whose jobs the worker runs, and the schedules that it checks. */
  manifest: Manifest
  /** PostgreSQL schema of the tables of kern-jobs, which `migrateJobs` created; `kern_jobs` by default. */
  schemaName?: string | undefined
  /** Jobs that the worker runs at once; 1 by default. */
  concurrency?: number | undefined
  /**
   * Name of the worker, which the jobs that it runs store; made of the host and the process by default.
   * A worker that starts with the id of a worker that has died returns the jobs of that worker at once, rather than after their leases: each runs again, or fails if that was its last attempt.
   * Give each running worker of an installation of kern-jobs, which `schemaName` identifies, its own id.
   * A worker whose id another running worker of its installation has takes no jobs until that one stops.
   */
  id?: string | undefined
  /** Lease in seconds of the jobs of tasks without a `lease` of their own; 60 by default. */
  lease?: number | undefined
  /**
   * Seconds between the checks for jobs to run while the worker has free slots; 1 by default, and up to 30 while the worker listens to the notifications that `migrateJobs` turned on.
   * A longer interval delays only new jobs: delayed jobs and retries still start on time, unless their delay is shorter than the interval.
   * In a schema whose notifications `migrateJobs` turned on, a job that commits can wake an idle worker before its next poll, and the poll finds the jobs that no notification announces in time.
   */
  pollInterval?: number | undefined
  /**
   * Reaper of the worker, which returns the jobs of expired leases, such as of a worker that died, to pending; `false` to run none, such as when another process runs one.
   */
  reaper?: false | WorkerReaperOptions | undefined
  /**
   * Wraps the handler of every job, such as to run it in the context of the tenant of its scope, as `RunHandler` describes.
   */
  runHandler?: RunHandler | undefined
  /**
   * Receives every error of the worker and of its handlers, synchronously, with what failed; an error that it throws is ignored.
   * By default, the worker writes them with `console.error`.
   */
  onError?: ((error: unknown, info: WorkerErrorInfo) => void) | undefined
}

/** Poll intervals of the runtime of a worker without `pollInterval`: a second, and 30 seconds while the worker listens, since notifications then wake it. */
export const defaultPollIntervals = { pollInterval: 1, listeningPollInterval: 30 } as const

/** Checks an option that a loop of the worker takes as its interval. */
function checkInterval(name: string, value: unknown): asserts value is number {
  if (!isInterval(value)) {
    throw new RangeError(`${name} must be ${intervalRange}, got ${String(value)}`)
  }
}

/** Checks the options of `stop` and returns the values it checked, so that a getter read again cannot change them. */
function toStopOptions(options: unknown): StopOptions {
  if (options === undefined) return {}
  if (typeof options !== "object" || options === null) {
    throw new TypeError("The options of stop must be an object")
  }
  const { abortAfter, timeout, force } = options as Record<string, unknown>
  for (const [name, value] of [
    ["abortAfter", abortAfter],
    ["timeout", timeout],
  ] as const) {
    if (value !== undefined && !isTimerDelay(value))
      throw new RangeError(`${name} must be ${timerDelayRange}, got ${String(value)}`)
  }
  if (force !== undefined && typeof force !== "boolean") {
    throw new TypeError("force must be a boolean")
  }
  return { abortAfter, timeout, force } as StopOptions
}

/** Returns the error and what failed of an event that reports an error, or `null` for any other event. */
function toErrorReport(event: WorkerEvent): [error: unknown, info: WorkerErrorInfo] | null {
  switch (event.type) {
    case "end": {
      const { outcome } = event
      // A handler interrupted by stop did not fail: its job returns to pending without spending its attempt.
      if (outcome === "complete" || outcome === "requeue") return null
      const { job } = event.claim
      return [
        event.error,
        {
          source: "handler",
          task: job.task,
          job: toJobInfo(job),
          aborted: event.aborted,
          decision: outcome,
        },
      ]
    }
    case "backoff-error":
    case "settle-error": {
      const { job } = event.claim
      const source = event.type === "backoff-error" ? "backoff" : "settlement"
      return [event.error, { source, task: job.task, job: toJobInfo(job) }]
    }
    case "schema-error":
      return [event.error, { source: "schema" }]
    case "schedule-error":
      return [event.error, { source: "schedule", id: event.id }]
    case "claim-error":
      return [event.error, { source: "claim" }]
    case "late-claim": {
      const { job } = event.claim
      const error = new Error(
        `Job ${job.id} of task ${job.task} was taken after the deadline of its lease, so its handler did not run, and the attempt counts`,
      )
      return [error, { source: "claim" }]
    }
    case "heartbeat-error":
      return [event.error, { source: "heartbeat" }]
    case "reap-error":
      return [event.error, { source: "reaper" }]
    case "listen-error":
      return [event.error, { source: "listen" }]
    case "release-error":
      return [event.error, { source: "release" }]
    case "error":
      return [event.error, { source: "worker" }]
    default:
      return null
  }
}

/** Writes an error of a worker with `console.error`, the `onError` of a worker without one. */
function logError(error: unknown, info: WorkerErrorInfo): void {
  const details =
    "job" in info
      ? `, task ${info.task}, job ${info.job.id}`
      : "id" in info
        ? `, schedule ${info.id}`
        : ""
  console.error(`kern-jobs: ${info.source} error${details}:`, error)
}

/**
 * Starts a worker that runs the jobs of the tasks of a manifest until `stop`.
 * It runs on `driver`, a driver of kern-db over the database client of the worker, such as `postgresJsDriver(sql)` of `kern-jobs/drivers/postgres-js`, outside the transactions of the application; the worker keeps one connection of its pool for the heartbeats, so the pool needs at least two connections, and with one it never becomes ready.
 * In a schema whose notifications `migrateJobs` turned on, it also listens for new jobs on a connection that the driver keeps beside its pool, if the driver can listen.
 * It throws `TypeError` or `RangeError` for a wrong driver or option before it starts anything; a failure of the database later, such as a schema that `migrateJobs` has not created, goes to `onError`, and the worker keeps trying: await `ready` or check `state` to know whether it takes jobs.
 */
export function startWorker(driver: Driver, options: WorkerOptions): Worker {
  const {
    concurrency = 1,
    id = `${hostname()}:${process.pid}:${Math.random().toString(36).slice(2, 6)}`,
    lease = 60,
    pollInterval,
    reaper = {},
    onError = logError,
    runHandler,
    schemaName = DEFAULT_SCHEMA_NAME,
  } = options
  checkDriver(driver)
  const { manifest } = options
  if (typeof manifest !== "object" || manifest === null) {
    throw new TypeError("manifest must be an object, which defineManifest returns")
  }
  if (runHandler !== undefined && typeof runHandler !== "function") {
    throw new TypeError("runHandler must be a function")
  }
  const tasks = toWorkerTasks(manifest.tasks, runHandler)
  const schedules = toWorkerSchedules(manifest.schedules)
  const table = createJobTable(schemaName)
  checkCount("concurrency", concurrency)
  if (typeof id !== "string" || id === "" || !isStorableText(id)) {
    throw new TypeError(`id must be a string that is not empty and has ${storableTextRule}`)
  }
  if (!isLease(lease)) throw new RangeError(`lease must be ${leaseRange}, got ${String(lease)}`)
  if (pollInterval !== undefined) checkInterval("pollInterval", pollInterval)
  if (reaper !== false && (typeof reaper !== "object" || reaper === null)) {
    throw new TypeError("reaper must be false or an options object")
  }
  const { interval = 5, limit = 100 } = reaper || {}
  checkInterval("reaper.interval", interval)
  checkCount("reaper.limit", limit)
  if (typeof onError !== "function") throw new TypeError("onError must be a function")

  const runtime = startRuntime({
    driver,
    table,
    tasks,
    schedules,
    concurrency,
    id,
    lease,
    ...(pollInterval === undefined ? defaultPollIntervals : { pollInterval }),
    reaper: reaper && { interval, limit },
    checkSchema: database => checkJobSchema(database, schemaName),
    onEvent(event) {
      const report = toErrorReport(event)
      if (report) onError(...report)
    },
  })
  return {
    id: runtime.id,
    ready: runtime.ready,
    get state() {
      return runtime.state
    },
    stop(stopOptions) {
      // Every call is checked, since a later one may force the stop in progress.
      return runtime.stop(toStopOptions(stopOptions))
    },
  }
}
