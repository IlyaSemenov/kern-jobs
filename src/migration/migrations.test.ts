// Migrations of kern-jobs: every migration applies, rolls back to the structure it found, and applies again, and passes its migration tests.

import { test } from "bun:test"

import { verifyMigrations } from "kern-migrations/testing"

import { createTestSchema } from "../test-harness/database"

import { jobMigrations } from "./migrations"

test("every migration applies, rolls back to the structure before it, and applies again, and passes its migration tests", async () => {
  const testSchema = await createTestSchema()
  try {
    await verifyMigrations(testSchema.database, jobMigrations, {
      tests: new URL("./migrations/", import.meta.url),
      outsideTransaction: true,
    })
  } finally {
    await testSchema.dispose()
  }
})
