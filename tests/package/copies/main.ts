// Runs the handlers of `shared/` in a worker of the application's copy of kern-jobs, and prints the jobs that remain as JSON.

import { createJobs } from "kern-jobs"
import { nodePostgresDriver } from "kern-jobs/drivers/node-postgres"
import { migrateJobs } from "kern-jobs/migrations"
import { defineManifest, startWorker, TerminalError } from "kern-jobs/worker"
import pg from "pg"

import {
  chargeCardTask,
  implementations,
  rebuildPagesTask,
  syncAccountTask,
  TerminalError as SharedTerminalError,
} from "./shared/tasks.ts"

const schemaName = `package_${Math.random().toString(36).slice(2, 10)}`
const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 3 })
try {
  const driver = nodePostgresDriver(pool)
  await migrateJobs(driver, { schemaName })
  const jobs = createJobs(pool, { schemaName })
  await jobs.enqueue(chargeCardTask)
  await jobs.enqueue(syncAccountTask)
  await jobs.enqueueItems(rebuildPagesTask, ["1", "2", "3"])

  let reports = 0
  const reported = Promise.withResolvers<void>()
  const worker = startWorker(driver, {
    manifest: defineManifest({ tasks: implementations }),
    schemaName,
    onError(error, { source }) {
      if (source !== "handler") reported.reject(error)
      else if (++reports === implementations.length) reported.resolve()
    },
  })
  try {
    await reported.promise
  } finally {
    await worker.stop()
  }

  // The delay of a retry counts from its failure, whose time a fail records as the start of the window of the pending job.
  const { rows } = await pool.query(
    `select task, state, payload,
       case state when 'pending' then extract(epoch from run_at - window_started_at)::int end as delay
     from "${schemaName}".job order by id`,
  )
  console.log(JSON.stringify({ copies: SharedTerminalError === TerminalError ? 1 : 2, rows }))
} finally {
  try {
    await pool.query(`drop schema if exists "${schemaName}" cascade`)
  } finally {
    await pool.end()
  }
}
