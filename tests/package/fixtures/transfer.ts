// Transfer of the jobs of Graphile Worker by the consumer, exported with inferred types that its declarations name through the exports of kern-jobs; the type tests of `declaration-consumer/` check the emitted types.

import {
  type GraphileWorkerJob,
  transferGraphileWorkerJobs,
} from "kern-jobs/transfer/graphile-worker"
import type { Driver } from "kern-jobs/worker"

import { indexProductTask } from "./tasks.ts"

/** Maps a job of the old identifier of indexing to the task, and leaves the jobs of a crontab in Graphile Worker. */
export function mapLegacyJob(job: GraphileWorkerJob) {
  if (job.identifier === "cron.purge") return null
  if (job.identifier === "indexProduct") {
    return { task: indexProductTask, payload: job.payload as { productId: string } }
  }
  return undefined
}

export function transferJobs(driver: Driver) {
  return transferGraphileWorkerJobs(driver, { tasks: [indexProductTask], map: mapLegacyJob })
}

export const transfer = transferGraphileWorkerJobs
