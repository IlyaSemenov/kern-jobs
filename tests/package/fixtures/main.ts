// Migrates a schema of its own on the driver of node-postgres, runs one job in the worker of the consumer until its handler asks for a retry, and prints the delay of the retry and the jobs as JSON.

// Loads the entry point of the transfer, which nothing else here runs.
import "kern-jobs/transfer/graphile-worker"

import { nodePostgresDriver } from "kern-jobs/drivers/node-postgres"
import { migrateJobs } from "kern-jobs/migrations"
import { RetryError } from "kern-jobs/worker"
import pg from "pg"

import { createPgJobs, enqueueIndex } from "./jobs.ts"
import { startConsumerWorker } from "./worker/start.ts"

const url = process.env.DATABASE_URL
if (!url) throw new Error("Set DATABASE_URL to a PostgreSQL database")

const schemaName = `package_${Math.random().toString(36).slice(2, 10)}`
const pool = new pg.Pool({ connectionString: url, max: 3 })
try {
  const driver = nodePostgresDriver(pool)
  await migrateJobs(driver, { schemaName })
  await enqueueIndex(createPgJobs(pool, schemaName), "42", { delay: 0 })

  const reported = Promise.withResolvers<unknown>()
  const worker = startConsumerWorker(driver, schemaName, 1, reported.resolve)
  const error = await reported.promise
  await worker.stop()

  const { rows } = await pool.query(`select task, state, attempts from "${schemaName}".job`)
  console.log(
    JSON.stringify({ retryDelay: error instanceof RetryError ? error.delay : null, rows }),
  )
} finally {
  try {
    await pool.query(`drop schema if exists "${schemaName}" cascade`)
  } finally {
    await pool.end()
  }
}
