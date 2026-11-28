// Names of the PostgreSQL schema of the job table: their check, and the statements of the core in a schema whose name needs quoting.

import { expect, test } from "bun:test"

import { migrate } from "kern-migrations"

import { jobMigrations } from "../migration/migrations"
import { createTestSchema, only } from "../test-harness/database"
import { claimPlain } from "../worker/db/claim"
import { bindWorkerDb } from "../worker/db/db"
import { complete } from "../worker/db/settlement"

import { enqueue } from "./enqueue"
import { checkSchemaName } from "./job-table"

test("the statements of the core run in a schema whose name needs quoting", async () => {
  const testSchema = await createTestSchema()
  const table = testSchema.unmigratedTable(`Kern "jobs" 'q'`)
  try {
    await migrate(testSchema.database, jobMigrations, { schemaName: table.schemaName })
    const db = bindWorkerDb(testSchema.database, table.schemaName)
    const { id } = await enqueue(testSchema.conn, table, { task: "t" })
    const claim = only(
      await claimPlain(db.$queryOn(testSchema.conn), {
        level: 0,
        worker: "w",
        tasks: ["t"],
        limit: 1,
      }),
    )
    expect(claim.id).toBe(id)
    expect(await complete(db, claim)).toBe(true)
  } finally {
    await testSchema.dispose()
  }
})

test("checkSchemaName counts the length of a name in bytes of UTF-8, up to 63, and rejects U+0000 and a lone surrogate", () => {
  // "é" takes 2 bytes, and "😀" takes 4.
  for (const name of ["a", "a".repeat(63), "é".repeat(31) + "a", "😀".repeat(15) + "abc"]) {
    expect(() => checkSchemaName(name)).not.toThrow()
  }
  for (const name of [
    "",
    "a".repeat(64),
    "é".repeat(32),
    "😀".repeat(16),
    "a\0b",
    "a\ud800",
    null,
    5,
  ]) {
    expect(() => checkSchemaName(name)).toThrow(
      new TypeError(
        "schemaName must be a string of 1 to 63 bytes in UTF-8 that has neither U+0000 nor a lone surrogate",
      ),
    )
  }
})

test("a name of 63 bytes in UTF-8 names its schema without truncation", async () => {
  const testSchema = await createTestSchema()
  // `unmigratedTable` prefixes the label with the name of the test schema and "_", which are ASCII.
  const free = 63 - testSchema.name.length - 1
  const table = testSchema.unmigratedTable("é".repeat(Math.floor(free / 2)) + "a".repeat(free % 2))
  try {
    expect(new TextEncoder().encode(table.schemaName).length).toBe(63)
    await migrate(testSchema.database, jobMigrations, { schemaName: table.schemaName })
    expect(
      await testSchema.database.query`select from pg_namespace where nspname = ${table.schemaName}`,
    ).toBe(1)
  } finally {
    await testSchema.dispose()
  }
})
