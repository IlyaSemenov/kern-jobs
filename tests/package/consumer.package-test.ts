// Checks the packed package as a consumer project installs it; the `test:package` script builds it first.

import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { readFile, writeFile } from "node:fs/promises"
import { join } from "node:path"

import { type Consumer, createConsumer, pack, type PackedPackage } from "npm-consumer"
import postgres from "postgres"

import { databaseUrl } from "../../testing/database"

let packed: PackedPackage

beforeAll(async () => {
  packed = await pack()
}, 60_000)

afterAll(() => packed?.dispose())

describe("an application on node-postgres", () => {
  let consumer: Consumer

  beforeAll(async () => {
    consumer = await createConsumer({
      package: packed,
      fixtures: join(import.meta.dirname, "fixtures"),
      dependencies: ["pg", "@types/pg", "postgres", "@types/bun"],
    })
  }, 60_000)

  afterAll(() => consumer?.dispose())

  // The pinned version, and the minimum version that consumers need, as the install section of docs/getting-started.md states.
  test.each(["typescript", "typescript-6"])(
    "keeps the inferred types in the declarations emitted with %s",
    compiler =>
      consumer.checkDeclarations({
        compiler,
        declarationConsumer: "type-tests",
        // The type tests use the types of Bun, whose own declarations have errors.
        compilerOptions: { types: ["bun"] },
        ignoreDependencyErrors: ["@types/bun", "bun-types", "@types/node"],
      }),
    60_000,
  )

  test("names the inferred types of a module through the entry points that it imports, without the types of Bun", async () => {
    // A module of another entry point in the program would name the types that an entry point fails to export.
    const modules = ["tasks.ts", "jobs.ts", "testing.ts", "transfer.ts", "worker/start.ts"]
    await Promise.all(modules.map(module => consumer.checkDeclarations({ include: [module] })))
  }, 60_000)

  test.each(["node", "bun"])("migrates a schema and runs a job on %s", async runtime => {
    const { stdout } = await consumer.run(runtime, ["main.ts"])

    expect(JSON.parse(stdout)).toEqual({
      retryDelay: 10,
      rows: [{ task: "search.indexProduct", state: "pending", attempts: 1 }],
    })
  })
})

describe("an application whose shared package has a copy of kern-jobs of its own", () => {
  let consumer: Consumer

  beforeAll(async () => {
    consumer = await createConsumer({
      package: packed,
      fixtures: join(import.meta.dirname, "copies"),
      dependencies: ["pg"],
      copies: ["shared"],
    })
  }, 60_000)

  afterAll(() => consumer?.dispose())

  test.each(["node", "bun"])(
    "settles the jobs of the shared package by the errors of its copy on %s",
    async runtime => {
      const { stdout } = await consumer.run(runtime, ["main.ts"])

      expect(JSON.parse(stdout)).toEqual({
        copies: 2,
        rows: [
          { task: "payments.charge", state: "failed", payload: null, delay: null },
          { task: "accounts.sync", state: "pending", payload: null, delay: 1000 },
          { task: "pages.rebuild", state: "pending", payload: ["2"], delay: 2 },
        ],
      })
    },
  )
})

describe("a project without the dependencies of kern-jobs and a client library", () => {
  let consumer: Consumer

  beforeAll(async () => {
    consumer = await createConsumer({
      package: packed,
      fixtures: join(import.meta.dirname, "producer"),
      // Extracts the package alone, so that importing any of its dependencies fails.
      install: [
        "sh",
        "-c",
        'mkdir -p node_modules/kern-jobs && tar -xzf "$0" -C node_modules/kern-jobs --strip-components=1',
        packed.path,
      ],
    })
  }, 60_000)

  afterAll(() => consumer?.dispose())

  test.each(["node", "bun"])("enqueues through the main entry on %s", async runtime => {
    const { stdout } = await consumer.run(runtime, ["producer.ts"])

    expect(JSON.parse(stdout)).toEqual({ id: "1", created: true })
  })

  test.each(["node", "bun"])(
    "records an enqueue and runs a handler through kern-jobs/testing on %s",
    async runtime => {
      const { stdout } = await consumer.run(runtime, ["testing.ts"])

      expect(JSON.parse(stdout)).toEqual({ payloads: [{ productId: "1" }], handled: "1" })
    },
  )
})

describe("an application that depends on an older kern-db", () => {
  let consumer: Consumer

  beforeAll(async () => {
    consumer = await createConsumer({
      package: packed,
      fixtures: join(import.meta.dirname, "older-database"),
      dependencies: ["postgres", "graphile-worker"],
      // Bun installs a copy of kern-db for kern-migrations and another one for kern-orm.
      install: ["bun", "install", "--ignore-scripts"],
      prepare: async dir => {
        const file = join(dir, "package.json")
        const manifest = JSON.parse(await readFile(file, "utf8"))
        manifest.dependencies = { ...manifest.dependencies, "kern-db": "0.26.0" }
        await writeFile(file, JSON.stringify(manifest))
      },
    })
  }, 180_000)

  afterAll(() => consumer?.dispose())

  test.each(["node", "bun"])("migrates and transfers jobs on %s", async runtime => {
    const { stdout } = await consumer.run(runtime, ["main.ts"])

    expect(JSON.parse(stdout)).toEqual({
      transferred: 1,
      graphileSchemaDropped: true,
      jobs: [{ task: "email.send", payload: { to: "cat" } }],
    })
  })
})

describe("the quickstart installed with npm", () => {
  let consumer: Consumer
  /** Database of the quickstart, which creates the schema of kern-jobs under its default name. */
  const databaseName = `kern_jobs_install_${Math.random().toString(36).slice(2, 10)}`
  const admin = postgres(databaseUrl(), { max: 1, onnotice: () => {} })

  beforeAll(async () => {
    // npm resolves the dependencies of kern-jobs from the registry by their published ranges.
    consumer = await createConsumer({
      package: packed,
      fixtures: join(import.meta.dirname, "quickstart"),
      dependencies: ["postgres"],
      install: ["npm", "install", "--ignore-scripts", "--no-audit", "--no-fund"],
    })
    await admin.unsafe(`create database "${databaseName}"`)
  }, 180_000)

  afterAll(async () => {
    try {
      await admin.unsafe(`drop database if exists "${databaseName}" with (force)`)
    } finally {
      await admin.end()
      await consumer?.dispose()
    }
  })

  // The second run finds the schema up to date.
  test.each(["node", "bun"])("runs a job on %s", async runtime => {
    const url = new URL(databaseUrl())
    url.pathname = `/${databaseName}`
    const { stdout } = await consumer.run(runtime, ["quickstart.ts"], {
      env: { ...process.env, DATABASE_URL: url.toString() },
    })

    expect(stdout).toBe("Hello, world!\n")
  })
})
