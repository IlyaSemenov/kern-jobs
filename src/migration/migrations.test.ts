// Migrations of kern-jobs: every migration applies, rolls back to the structure it found, and applies again.

import { expect, test } from "bun:test"

import { migrate, rollback } from "kern-migrations"
import { verifyMigrations } from "kern-migrations/testing"

import { createTestSchema } from "../test-harness/database"
import { schema } from "../worker/db/db"
import * as t from "../worker/db/types"

import { jobMigrations } from "./migrations"

test("every migration applies, rolls back to the structure before it, and applies again", async () => {
  const testSchema = await createTestSchema()
  try {
    await verifyMigrations(testSchema.database, jobMigrations)
  } finally {
    await testSchema.dispose()
  }
})

test("0008_priority gives the JobFailure of a failure job inserted before it the priority 0 of its failed job", async () => {
  const testSchema = await createTestSchema()
  try {
    const options = { schemaName: testSchema.name }
    // Back to the structure before 0008, whatever migrations come after it.
    const count = jobMigrations.keys.length - jobMigrations.keys.indexOf("0008_priority")
    expect((await rollback(testSchema.database, jobMigrations, { ...options, count })).at(-1)).toBe(
      "0008_priority",
    )
    const failure = { id: "1", reason: "handler-error", job: { id: "1", task: "t", attempt: 1 } }
    await testSchema.conn.query`
      insert into ${schema.job} (task, payload, max_attempts, run_at, window_started_at, created_at)
      values ('t:failure', ${JSON.stringify(failure)}::jsonb, 1, now(), now(), now()),
             ('t', ${JSON.stringify(failure)}::jsonb, 1, now(), now(), now())`
    await migrate(testSchema.database, jobMigrations, { ...options, count: 1 })
    const payloads = await testSchema.conn
      .query`select task, payload from ${schema.job} order by task`.select({
      task: t.text,
      payload: t.jsonb,
    })
    expect(payloads).toEqual([
      { task: "t", payload: failure },
      { task: "t:failure", payload: { ...failure, job: { ...failure.job, priority: 0 } } },
    ])
  } finally {
    await testSchema.dispose()
  }
})
