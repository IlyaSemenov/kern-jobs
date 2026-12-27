// Checks migrations and the transfer from Graphile Worker when the application depends on an older kern-db, and prints the jobs of kern-jobs after the transfer as JSON.

import { runMigrations } from "graphile-worker"
import { defineTask } from "kern-jobs"
import { postgresJsDriver } from "kern-jobs/drivers/postgres-js"
import { migrateJobs } from "kern-jobs/migrations"
import { transferGraphileWorkerJobs } from "kern-jobs/transfer/graphile-worker"
import postgres from "postgres"

const sendEmailTask = defineTask("email.send").withPayload<{ to: string }>()

const connectionString = process.env.DATABASE_URL!
const schemaName = `package_${Math.random().toString(36).slice(2, 10)}`
const graphileSchemaName = `${schemaName}_graphile`
const sql = postgres(connectionString, { max: 2, onnotice: () => {} })
try {
  await runMigrations({ connectionString, schema: graphileSchemaName })
  await sql`select ${sql(graphileSchemaName)}.add_job('email.send', '{"to":"cat"}'::json)`
  const driver = postgresJsDriver(sql)
  await migrateJobs(driver, { schemaName })
  const { transferred, graphileSchemaDropped } = await transferGraphileWorkerJobs(driver, {
    tasks: [sendEmailTask],
    schemaName,
    graphileSchemaName,
    dropGraphileSchemaIfEmpty: true,
  })
  const jobs = await sql`select task, payload from ${sql(schemaName)}.job`
  console.log(JSON.stringify({ transferred, graphileSchemaDropped, jobs }))
} finally {
  await sql.unsafe(`drop schema if exists "${schemaName}", "${graphileSchemaName}" cascade`)
  await sql.end()
}
