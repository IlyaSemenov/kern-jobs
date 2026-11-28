// Completion with bigint ids, fail and requeue: the last attempt and terminal errors, the merge with the pending job of the key by its mode, the uniqueness of pending keys during a retry, the attempt budget, requeue with the attempt given back, batches that return sealed beside their successors and keep only the items of a partial failure, races of the return to pending with enqueues, isolation from statements of other handlers, and connection loss in the fail transaction.

import { afterEach, beforeEach, describe, expect, test } from "bun:test"

import { type Driver, literal, queryOn, sql, TransactionConnectionError } from "kern-orm/db"
import { getBackendPid, waitForLock } from "kern-orm/testing"

import { enqueue, enqueueItems } from "../../sql/enqueue"
import type { KeyMode } from "../../sql/job"
import {
  createTestDriver,
  createTestSchema,
  jobs,
  only,
  secondsOf,
  T,
  type TestSchema,
  unsafeInteger,
} from "../../test-harness/database"

import { type Claim, claimCycle, claimPlain } from "./claim"
import { schema } from "./db"
import { reap } from "./lease"
import { complete, fail, requeue } from "./settlement"
import * as t from "./types"

let testSchema: TestSchema
beforeEach(async () => {
  testSchema = await createTestSchema()
})
afterEach(async () => {
  await testSchema.dispose()
})

const W = { worker: "w1", tasks: ["t"] }

test("complete matches both bigint ids beyond the safe integer range", async () => {
  const id = unsafeInteger
  // The next integer that a number cannot hold either.
  const claimId = id + 2n
  await testSchema.conn.query`
    alter table ${schema.job} alter column id restart with ${literal(id)}`
  await testSchema.conn.query`select ${schema.claimSeq.setval(claimId, false)}`
  await enqueue(testSchema.conn, testSchema.table, { task: "t" })
  const claim = only(await claimPlain(testSchema.conn.query, { level: 0, ...W, limit: 1 }))
  expect([claim.id, claim.claimId]).toEqual([String(id), String(claimId)])
  expect(await complete(testSchema.db, { ...claim, claimId: String(claimId - 1n) })).toBe(false)
  expect(await complete(testSchema.db, claim)).toBe(true)
})

/** A is active, and B is pending with the same key. */
async function activeWithPending(o: { maxAttempts?: number; mode?: KeyMode } = {}) {
  await enqueue(testSchema.conn, testSchema.table, {
    task: "t",
    key: "k",
    payload: "a",
    maxAttempts: o.maxAttempts ?? 5,
    mode: o.mode,
    now: T(0),
  })
  const a = only(await claimPlain(testSchema.conn.query, { level: 0, ...W, limit: 1, now: T(0) }))
  const b = await enqueue(testSchema.conn, testSchema.table, {
    task: "t",
    key: "k",
    payload: "b",
    runAt: T(20),
    mode: o.mode,
    now: T(1),
  })
  return { a, b }
}

const failA = (a: Claim, o: Partial<Parameters<typeof fail>[2]> = {}) =>
  fail(testSchema.db, a, { error: "boom", backoff: 30, now: T(2), ...o })

describe("last attempt and terminal error", () => {
  test("A on its last attempt with B pending: A failed with its key at the time of the fail, B unchanged", async () => {
    const { a, b } = await activeWithPending({ maxAttempts: 1 })
    expect(await failA(a)).toBe("failed")
    const rows = await jobs(testSchema.conn.query)
    expect(
      rows.map(r => [r.id, r.state, r.key, r.attempts, r.failedAt && secondsOf(r.failedAt)]),
    ).toEqual([
      [a.id, "failed", "k", 1, 2],
      [b.id, "pending", "k", 0, null],
    ])
    expect(secondsOf(rows[1]!.runAt)).toBe(20)
  })

  test("A before its last attempt with B pending, replace: A deleted as superseded, B unchanged", async () => {
    const { a, b } = await activeWithPending()
    expect(await failA(a)).toBe("superseded")
    const rows = await jobs(testSchema.conn.query)
    expect(rows.map(r => [r.id, r.attempts, secondsOf(r.runAt)])).toEqual([[b.id, 0, 20]])
  })

  test("A before its last attempt with B pending, debounce: A deleted as superseded, B unchanged", async () => {
    await enqueue(testSchema.conn, testSchema.table, {
      task: "t",
      key: "k",
      payload: "a",
      now: T(0),
    })
    const a = only(await claimPlain(testSchema.conn.query, { level: 0, ...W, limit: 1, now: T(0) }))
    const b = await enqueue(testSchema.conn, testSchema.table, {
      task: "t",
      key: "k",
      payload: "b",
      mode: "debounce",
      delay: 10,
      maxWait: 60,
      now: T(1),
    })
    expect(await failA(a)).toBe("superseded")
    const rows = await jobs(testSchema.conn.query)
    expect(rows.map(r => [r.id, r.payload, r.attempts, secondsOf(r.runAt)])).toEqual([
      [b.id, "b", 0, 11],
    ])
  })

  test("a terminal error with B pending: A failed at the time of the fail, B unchanged", async () => {
    const { a, b } = await activeWithPending()
    expect(await failA(a, { reason: "terminal-error" })).toBe("failed")
    expect(
      (await jobs(testSchema.conn.query)).map(r => [
        r.id,
        r.state,
        r.failedAt && secondsOf(r.failedAt),
      ]),
    ).toEqual([
      [a.id, "failed", 2],
      [b.id, "pending", null],
    ])
  })

  test("keep: B deleted, A pending with its own attempts and backoff", async () => {
    const { a } = await activeWithPending({ mode: "keep" })
    expect(await failA(a)).toBe("replaced-pending")
    const rows = await jobs(testSchema.conn.query)
    expect(rows.map(r => [r.id, r.state, r.attempts, secondsOf(r.runAt), r.payload])).toEqual([
      [a.id, "pending", 1, 32, "a"],
    ])
  })

  test("without a competitor: pending with its key, run_at = not_before = now + backoff", async () => {
    await enqueue(testSchema.conn, testSchema.table, { task: "t", key: "k", now: T(0) })
    const a = only(await claimPlain(testSchema.conn.query, { level: 0, ...W, limit: 1, now: T(0) }))
    expect(await failA(a)).toBe("retry")
    const row = only(await jobs(testSchema.conn.query))
    expect([
      row.state,
      row.key,
      row.attempts,
      secondsOf(row.runAt),
      secondsOf(row.notBefore!),
    ]).toEqual(["pending", "k", 1, 32, 32])
  })

  test("a pending job of the key in another scope is no competitor: A retries with its key, B unchanged", async () => {
    await enqueue(testSchema.conn, testSchema.table, {
      task: "t",
      scope: "a",
      key: "k",
      now: T(0),
    })
    const a = only(await claimPlain(testSchema.conn.query, { level: 0, ...W, limit: 1, now: T(0) }))
    const b = await enqueue(testSchema.conn, testSchema.table, {
      task: "t",
      scope: "b",
      key: "k",
      runAt: T(20),
      now: T(1),
    })
    expect(await failA(a)).toBe("retry")
    const rows = await jobs(testSchema.conn.query)
    expect(rows.map(r => [r.id, r.scope, r.state, r.key, secondsOf(r.runAt)])).toEqual([
      [a.id, "a", "pending", "k", 32],
      [b.id, "b", "pending", "k", 20],
    ])
  })

  test("fail with a stale claim: fenced, and the row does not change", async () => {
    await enqueue(testSchema.conn, testSchema.table, { task: "t", key: "k", now: T(0) })
    const a = only(await claimPlain(testSchema.conn.query, { level: 0, ...W, limit: 1, now: T(0) }))
    expect(await failA({ ...a, claimId: "0" })).toBe("fenced")
    expect((await jobs(testSchema.conn.query))[0]!.state).toBe("active")
  })
})

describe("merge policy is read from the rows, not from the caller", () => {
  test("A enqueued as replace, B as keep (newer producer code): B's mode applies", async () => {
    await enqueue(testSchema.conn, testSchema.table, {
      task: "t",
      key: "k",
      payload: "a",
      mode: "replace",
      now: T(0),
    })
    const a = only(await claimPlain(testSchema.conn.query, { level: 0, ...W, limit: 1, now: T(0) }))
    await enqueue(testSchema.conn, testSchema.table, {
      task: "t",
      key: "k",
      payload: "b",
      mode: "keep",
      now: T(1),
    })
    expect(await fail(testSchema.db, a, { error: "boom", backoff: 30, now: T(2) })).toBe(
      "replaced-pending",
    )
    expect((await jobs(testSchema.conn.query)).map(r => [r.id, r.payload])).toEqual([[a.id, "a"]])
  })

  test("A enqueued as keep, B as replace: B's mode applies", async () => {
    await enqueue(testSchema.conn, testSchema.table, {
      task: "t",
      key: "k",
      payload: "a",
      mode: "keep",
      now: T(0),
    })
    const a = only(await claimPlain(testSchema.conn.query, { level: 0, ...W, limit: 1, now: T(0) }))
    const b = await enqueue(testSchema.conn, testSchema.table, {
      task: "t",
      key: "k",
      payload: "b",
      mode: "replace",
      now: T(1),
    })
    expect(await fail(testSchema.db, a, { error: "boom", backoff: 30, now: T(2) })).toBe(
      "superseded",
    )
    expect((await jobs(testSchema.conn.query)).map(r => r.id)).toEqual([b.id])
  })

  test("the last enqueue sets key_mode of the pending row", async () => {
    await enqueue(testSchema.conn, testSchema.table, {
      task: "t",
      key: "k",
      mode: "replace",
      now: T(0),
    })
    await enqueue(testSchema.conn, testSchema.table, {
      task: "t",
      key: "k",
      mode: "keep",
      now: T(1),
    })
    expect((await jobs(testSchema.conn.query))[0]!.keyMode).toBe("keep")
  })
})

describe("uniqueness of pending keys during a retry", () => {
  async function retrying() {
    await enqueue(testSchema.conn, testSchema.table, {
      task: "t",
      key: "k",
      payload: "a",
      now: T(0),
    })
    const a = only(await claimPlain(testSchema.conn.query, { level: 0, ...W, limit: 1, now: T(0) }))
    await failA(a)
    return a
  }

  // pg-boss 12.38.1 creates a second job in this case with its `short` queue policy.
  test("keep during a retry merges into the retried row", async () => {
    const a = await retrying()
    expect(
      await enqueue(testSchema.conn, testSchema.table, {
        task: "t",
        key: "k",
        payload: "b",
        mode: "keep",
        now: T(3),
      }),
    ).toEqual({ id: a.id, created: false })
    expect((await jobs(testSchema.conn.query)).map(r => [r.payload, secondsOf(r.runAt)])).toEqual([
      ["a", 32],
    ])
  })

  test("replace during a retry changes the payload, keeps run_at at or after not_before, and keeps attempts", async () => {
    const a = await retrying()
    await enqueue(testSchema.conn, testSchema.table, {
      task: "t",
      key: "k",
      payload: "b",
      now: T(3),
    })
    const row = only(await jobs(testSchema.conn.query))
    expect([row.id, row.payload, secondsOf(row.runAt), row.attempts]).toEqual([a.id, "b", 32, 1])
    await enqueue(testSchema.conn, testSchema.table, {
      task: "t",
      key: "k",
      payload: "c",
      runAt: T(50),
      now: T(4),
    })
    expect(secondsOf(only(await jobs(testSchema.conn.query)).runAt)).toBe(50)
  })

  test("20 concurrent producers during a retry: one pending row, created by none", async () => {
    const a = await retrying()
    const conns = await Promise.all(Array.from({ length: 20 }, () => testSchema.connect()))
    const results = await Promise.all(
      conns.map((c, i) =>
        enqueue(c, testSchema.table, {
          task: "t",
          key: "k",
          payload: i,
          mode: i % 2 ? "keep" : "replace",
          now: T(3),
        }),
      ),
    )
    expect(results.every(r => r.id === a.id && !r.created)).toBe(true)
    expect(await jobs(testSchema.conn.query)).toHaveLength(1)
  })
})

describe("attempt budget", () => {
  test("max_attempts 3: three failures make the job failed; replace events between retries do not reset attempts", async () => {
    await enqueue(testSchema.conn, testSchema.table, {
      task: "t",
      key: "k",
      maxAttempts: 3,
      now: T(0),
    })
    const outcomes = []
    for (let i = 0; i < 3; i++) {
      for (let e = 0; e < 5; e++)
        await enqueue(testSchema.conn, testSchema.table, {
          task: "t",
          key: "k",
          maxAttempts: 3,
          now: T(100 * i + e),
        })
      const a = only(
        await claimPlain(testSchema.conn.query, { level: 0, ...W, limit: 1, now: T(100 * i + 50) }),
      )
      expect(a.job.attempts).toBe(i + 1)
      outcomes.push(
        await fail(testSchema.db, a, {
          error: `e${i}`,
          backoff: 1,
          now: T(100 * i + 50),
        }),
      )
    }
    expect(outcomes).toEqual(["retry", "retry", "failed"])
    expect(
      (await jobs(testSchema.conn.query)).map(r => [r.state, r.attempts, r.lastError]),
    ).toEqual([["failed", 3, "e2"]])
  })

  test("superseding does not move attempts: B starts its own budget from zero", async () => {
    const { a, b } = await activeWithPending({ maxAttempts: 2 })
    expect(await failA(a)).toBe("superseded")
    const claimB = only(
      await claimPlain(testSchema.conn.query, { level: 0, ...W, limit: 1, now: T(20) }),
    )
    expect([claimB.id, claimB.job.attempts]).toEqual([b.id, 1])
  })

  test("replace lowered max_attempts below the spent attempts: the claim still runs one more attempt", async () => {
    // Accepted behavior: a claim does not filter attempts >= max_attempts, otherwise the row would stay pending forever.
    await enqueue(testSchema.conn, testSchema.table, {
      task: "t",
      key: "k",
      maxAttempts: 5,
      now: T(0),
    })
    const a = only(await claimPlain(testSchema.conn.query, { level: 0, ...W, limit: 1, now: T(0) }))
    await failA(a, { backoff: 0 })
    await enqueue(testSchema.conn, testSchema.table, {
      task: "t",
      key: "k",
      maxAttempts: 1,
      now: T(3),
    })
    const again = only(
      await claimPlain(testSchema.conn.query, { level: 0, ...W, limit: 1, now: T(3) }),
    )
    expect([again.job.attempts, again.job.maxAttempts]).toEqual([2, 1])
    expect(await failA(again, { now: T(4) })).toBe("failed")
  })
})

describe("requeue", () => {
  const requeueA = (a: Claim, o: Parameters<typeof requeue>[2] = {}) =>
    requeue(testSchema.db, a, { now: T(2), ...o })

  test("on its last attempt: pending at once with the attempt given back and the error of the latest failure", async () => {
    await enqueue(testSchema.conn, testSchema.table, {
      task: "t",
      key: "k",
      maxAttempts: 2,
      now: T(0),
    })
    const first = only(
      await claimPlain(testSchema.conn.query, { level: 0, ...W, limit: 1, now: T(0) }),
    )
    await failA(first, { backoff: 0, now: T(0) })
    const last = only(
      await claimPlain(testSchema.conn.query, { level: 0, ...W, limit: 1, now: T(1) }),
    )
    expect(last.job.attempts).toBe(2)
    expect(await requeueA(last)).toBe("requeued")
    const row = only(await jobs(testSchema.conn.query))
    expect([
      row.state,
      row.key,
      row.attempts,
      row.lastError,
      secondsOf(row.runAt),
      secondsOf(row.notBefore!),
      row.claimId,
    ]).toEqual(["pending", "k", 1, "boom", 2, 2, null])
  })

  test("keep: B deleted, A pending with the attempt given back", async () => {
    const { a } = await activeWithPending({ mode: "keep" })
    expect(await requeueA(a)).toBe("replaced-pending")
    const rows = await jobs(testSchema.conn.query)
    expect(rows.map(r => [r.id, r.state, r.attempts, secondsOf(r.runAt), r.payload])).toEqual([
      [a.id, "pending", 0, 2, "a"],
    ])
  })

  test("replace on the last attempt of A: A deleted as superseded, B unchanged", async () => {
    const { a, b } = await activeWithPending({ maxAttempts: 1 })
    expect(await requeueA(a)).toBe("superseded")
    const rows = await jobs(testSchema.conn.query)
    expect(rows.map(r => [r.id, r.attempts, secondsOf(r.runAt)])).toEqual([[b.id, 0, 20]])
  })

  test("a producer commits B between the competitor check and the update: 23505, and the retry merges", async () => {
    await enqueue(testSchema.conn, testSchema.table, {
      task: "t",
      key: "k",
      payload: "a",
      now: T(0),
    })
    const a = only(await claimPlain(testSchema.conn.query, { level: 0, ...W, limit: 1, now: T(0) }))
    const stats = { uniqueViolations: 0 }
    let once = false
    const outcome = await requeue(
      testSchema.db,
      a,
      {
        now: T(2),
        pause: {
          afterCompetitorCheck: async () => {
            if (once) return
            once = true
            await enqueue(testSchema.conn, testSchema.table, {
              task: "t",
              key: "k",
              payload: "b",
              now: T(2),
            })
          },
        },
      },
      stats,
    )
    expect([outcome, stats.uniqueViolations]).toEqual(["superseded", 1])
    expect((await jobs(testSchema.conn.query)).map(r => r.payload)).toEqual(["b"])
  })

  test("with a stale claim: fenced, and the row does not change", async () => {
    await enqueue(testSchema.conn, testSchema.table, { task: "t", now: T(0) })
    const a = only(await claimPlain(testSchema.conn.query, { level: 0, ...W, limit: 1, now: T(0) }))
    expect(await requeueA({ ...a, claimId: "0" })).toBe("fenced")
    expect((await jobs(testSchema.conn.query)).map(r => [r.state, r.attempts])).toEqual([
      ["active", 1],
    ])
  })
})

describe("priorities", () => {
  /** A of priority `a` is active, and B of priority `b` is pending with the same key in mode `mode`. */
  async function activeWithPendingAt(a: number, b: number, mode: KeyMode) {
    await enqueue(testSchema.conn, testSchema.table, {
      task: "t",
      key: "k",
      priority: a,
      now: T(0),
    })
    const claim = only(
      await claimPlain(testSchema.conn.query, { level: a, ...W, limit: 1, now: T(0) }),
    )
    await enqueue(testSchema.conn, testSchema.table, {
      task: "t",
      key: "k",
      mode,
      delay: 10,
      maxWait: 60,
      priority: b,
      now: T(1),
    })
    return claim
  }

  const settlements = {
    fail: (claim: Claim) => failA(claim),
    requeue: (claim: Claim) => requeue(testSchema.db, claim, { now: T(2) }),
  }

  for (const [name, settle] of Object.entries(settlements)) {
    test(`${name} with B in keep returns A with the higher priority of the two`, async () => {
      for (const [a, b] of [
        [1, 3],
        [3, 1],
      ] as const) {
        await testSchema.conn.query`delete from ${schema.job}`
        const claim = await activeWithPendingAt(a, b, "keep")
        expect(await settle(claim)).toBe("replaced-pending")
        expect((await jobs(testSchema.conn.query)).map(r => [r.id, r.priority])).toEqual([
          [claim.id, 3],
        ])
      }
    })

    for (const mode of ["replace", "debounce"] as const) {
      test(`${name} with B in ${mode} raises B to the priority of A, and leaves a higher one`, async () => {
        for (const [a, b] of [
          [3, 1],
          [1, 3],
        ] as const) {
          await testSchema.conn.query`delete from ${schema.job}`
          const claim = await activeWithPendingAt(a, b, mode)
          expect(await settle(claim)).toBe("superseded")
          expect((await jobs(testSchema.conn.query)).map(r => r.priority)).toEqual([3])
        }
      })
    }

    test(`${name} without a competitor, or of a batch job beside its open batch, keeps the priority of the row`, async () => {
      await enqueue(testSchema.conn, testSchema.table, { task: "t", key: "k", priority: 2 })
      const claim = only(await claimPlain(testSchema.conn.query, { level: 2, ...W, limit: 1 }))
      await settle(claim)
      await enqueueItems(testSchema.conn, testSchema.table, {
        task: "b",
        key: "",
        maxItems: 3,
        payload: [1],
        priority: -2,
      })
      const batch = only(
        await claimPlain(testSchema.conn.query, { level: -2, ...W, tasks: ["b"], limit: 1 }),
      )
      await enqueueItems(testSchema.conn, testSchema.table, {
        task: "b",
        key: "",
        maxItems: 3,
        payload: [2],
        priority: 1,
      })
      await settle(batch)
      expect((await jobs(testSchema.conn.query)).map(r => [r.task, r.state, r.priority])).toEqual([
        ["t", "pending", 2],
        ["b", "pending", -2],
        ["b", "pending", 1],
      ])
    })
  }
})

describe("batches", () => {
  /** A claimed batch [1] of the empty key, of up to `maxAttempts` attempts, and its successor [2, 3], which an enqueue during the claim opened. */
  async function claimedWithSuccessor(
    o: { maxAttempts?: number; failureMaxAttempts?: number } = {},
  ) {
    const append = (payload: number[], now: Date) =>
      enqueueItems(testSchema.conn, testSchema.table, {
        task: "t",
        key: "",
        maxItems: 100,
        payload,
        maxAttempts: o.maxAttempts ?? 5,
        now,
      })
    await append([1], T(0))
    const failureMaxAttempts: Record<string, number> =
      o.failureMaxAttempts === undefined ? {} : { t: o.failureMaxAttempts }
    const a = only(
      await claimPlain(testSchema.conn.query, {
        level: 0,
        ...W,
        limit: 1,
        now: T(0),
        failureMaxAttempts,
      }),
    )
    const [b] = await append([2, 3], T(1))
    return { a, b: b!, append }
  }

  /** Returns the id, state, payload, whether it is sealed, attempts, and the run time in seconds of each job of task `t`. */
  const batchRows = async () =>
    (await jobs(testSchema.conn.query, sql`j.task = 't'`)).map(row => ({
      id: row.id,
      state: row.state,
      key: row.key,
      payload: row.payload,
      sealed: row.sealed,
      attempts: row.attempts,
      runAt: secondsOf(row.runAt),
    }))

  test("fail before the last attempt returns the batch to pending sealed with its id, payload, and backoff, beside its successor", async () => {
    const { a, b, append } = await claimedWithSuccessor()
    expect(b.created).toBe(true)
    expect(await failA(a, { backoff: 30, now: T(2) })).toBe("retry")
    const after = { key: "", sealed: false, attempts: 0, runAt: 1 }
    expect(await batchRows()).toEqual([
      { id: a.id, state: "pending", key: "", payload: [1], sealed: true, attempts: 1, runAt: 32 },
      { id: b.id, state: "pending", payload: [2, 3], ...after },
    ])
    expect(secondsOf(only(await jobs(testSchema.conn.query, sql`j.id = ${a.id}`)).notBefore!)).toBe(
      32,
    )
    // A later enqueue appends to the successor, and the retried batch runs again with its own items.
    expect(await append([4], T(3))).toEqual([{ id: b.id, created: false }])
    const claims = await claimPlain(testSchema.conn.query, { level: 0, ...W, limit: 2, now: T(32) })
    expect(claims.map(claim => [claim.id, claim.job.payload, claim.job.attempts])).toEqual([
      [b.id, [2, 3, 4], 1],
      [a.id, [1], 2],
    ])
  })

  test("requeue returns the batch to pending sealed with the attempt given back, beside its successor", async () => {
    const { a, b } = await claimedWithSuccessor()
    expect(await requeue(testSchema.db, a, { now: T(2) })).toBe("requeued")
    expect(
      (await batchRows()).map(row => [row.id, row.payload, row.sealed, row.attempts, row.runAt]),
    ).toEqual([
      [a.id, [1], true, 0, 2],
      [b.id, [2, 3], false, 0, 1],
    ])
  })

  test("fail on the last attempt makes the batch failed, and its failure job records its payload, beside its successor", async () => {
    const { a, b } = await claimedWithSuccessor({ maxAttempts: 1, failureMaxAttempts: 3 })
    expect(await failA(a)).toBe("failed")
    expect((await batchRows()).map(row => [row.id, row.state, row.payload, row.sealed])).toEqual([
      [a.id, "failed", [1], true],
      [b.id, "pending", [2, 3], false],
    ])
    const failure = only(await jobs(testSchema.conn.query, sql`j.task = 't:failure'`))
    expect(failure.payload).toMatchObject({ job: { id: a.id, key: "" }, payload: [1] })
  })

  /** A claimed batch of `items` of the empty key, with up to `maxAttempts` attempts. */
  async function claimedBatch(
    items: unknown[],
    o: { maxAttempts?: number; failureMaxAttempts?: number } = {},
  ) {
    await enqueueItems(testSchema.conn, testSchema.table, {
      task: "t",
      key: "",
      maxItems: 100,
      payload: items,
      maxAttempts: o.maxAttempts ?? 5,
      now: T(0),
    })
    const failureMaxAttempts: Record<string, number> =
      o.failureMaxAttempts === undefined ? {} : { t: o.failureMaxAttempts }
    return only(
      await claimPlain(testSchema.conn.query, {
        level: 0,
        ...W,
        limit: 1,
        now: T(0),
        failureMaxAttempts,
      }),
    )
  }

  test("fail with items keeps only the items of those indexes, in their order, with its id, attempts, key, error, and backoff", async () => {
    const a = await claimedBatch([10, 20, 10, { n: 30 }, null])
    expect(await failA(a, { items: [2, 3, 4], error: "2 failed" })).toBe("retry")
    const row = only(await jobs(testSchema.conn.query))
    // By index, one of two equal items stays, and a JSON null is an item.
    expect([
      row.id,
      row.state,
      row.key,
      row.payload,
      row.sealed,
      row.attempts,
      row.lastError,
      secondsOf(row.runAt),
      secondsOf(row.notBefore!),
    ]).toEqual([a.id, "pending", "", [10, { n: 30 }, null], true, 1, "2 failed", 32, 32])
  })

  test("fail with items on the last attempt makes the batch failed with those items, and its failure job records them and the error", async () => {
    const a = await claimedBatch([1, 2, 3], { maxAttempts: 1, failureMaxAttempts: 3 })
    expect(await failA(a, { items: [1], error: "item failed" })).toBe("failed")
    const row = only(await jobs(testSchema.conn.query, sql`j.task = 't'`))
    expect([row.state, row.payload, row.lastError]).toEqual(["failed", [2], "item failed"])
    const failure = only(await jobs(testSchema.conn.query, sql`j.task = 't:failure'`))
    expect(failure.payload).toMatchObject({ error: { message: "item failed" }, payload: [2] })
  })

  test("requeue with items keeps only those items with the attempt given back and the error of the latest failure", async () => {
    const first = await claimedBatch([1, 2, 3])
    await failA(first, { items: [0, 2], error: "2 failed", backoff: 0, now: T(0) })
    const second = only(
      await claimPlain(testSchema.conn.query, { level: 0, ...W, limit: 1, now: T(1) }),
    )
    expect(second.job.payload).toEqual([1, 3])
    expect(await requeue(testSchema.db, second, { items: [1], now: T(2) })).toBe("requeued")
    const row = only(await jobs(testSchema.conn.query))
    expect([row.state, row.payload, row.attempts, row.lastError, row.sealed]).toEqual([
      "pending",
      [3],
      1,
      "2 failed",
      true,
    ])
  })

  test("fail with items of a stale claim, after the reaper returned the batch and another claim took it, is fenced and keeps the payload", async () => {
    const stale = await claimedBatch([1, 2, 3])
    expect(await reap(testSchema.conn.query, { now: T(61) })).toHaveLength(1)
    const current = only(
      await claimPlain(testSchema.conn.query, { level: 0, ...W, limit: 1, now: T(61) }),
    )
    expect(await failA(stale, { items: [0] })).toBe("fenced")
    const row = only(await jobs(testSchema.conn.query))
    expect([row.state, row.claimId, row.payload]).toEqual(["active", current.claimId, [1, 2, 3]])
  })

  test.each(["fail", "requeue"] as const)(
    "%s of a job that is not a batch, beside an open batch of its key, returns it to pending without its key, and both keep their payloads",
    async settle => {
      // A deploy that makes the task a batch task opens a batch while the job of the previous definition runs.
      const { id } = await enqueue(testSchema.conn, testSchema.table, {
        task: "t",
        key: "",
        payload: "a",
        now: T(0),
      })
      const a = only(
        await claimPlain(testSchema.conn.query, { level: 0, ...W, limit: 1, now: T(0) }),
      )
      const [b] = await enqueueItems(testSchema.conn, testSchema.table, {
        task: "t",
        key: "",
        maxItems: 100,
        payload: [1],
        now: T(1),
      })
      const outcome =
        settle === "fail"
          ? await failA(a, { now: T(2) })
          : await requeue(testSchema.db, a, { now: T(2) })
      expect(outcome).toBe(settle === "fail" ? "retry" : "requeued")
      expect((await batchRows()).map(row => [row.id, row.state, row.key, row.payload])).toEqual([
        [id, "pending", null, "a"],
        [b!.id, "pending", "", [1]],
      ])
    },
  )
})

describe("races of the return to pending with enqueues", () => {
  test("a producer commits B between the competitor check and the update: 23505, and the retry merges", async () => {
    await enqueue(testSchema.conn, testSchema.table, {
      task: "t",
      key: "k",
      payload: "a",
      now: T(0),
    })
    const a = only(await claimPlain(testSchema.conn.query, { level: 0, ...W, limit: 1, now: T(0) }))
    const stats = { uniqueViolations: 0 }
    let once = false
    const outcome = await fail(
      testSchema.db,
      a,
      {
        error: "boom",
        backoff: 30,
        now: T(2),
        pause: {
          afterCompetitorCheck: async () => {
            if (once) return
            once = true
            await enqueue(testSchema.conn, testSchema.table, {
              task: "t",
              key: "k",
              payload: "b",
              now: T(2),
            })
          },
        },
      },
      stats,
    )
    expect([outcome, stats.uniqueViolations]).toEqual(["superseded", 1])
    expect((await jobs(testSchema.conn.query)).map(r => r.payload)).toEqual(["b"])
  })

  for (const end of ["commit", "rollback"] as const) {
    test(`an uncommitted insert of B blocks the update of A; producer ${end}`, async () => {
      await enqueue(testSchema.conn, testSchema.table, {
        task: "t",
        key: "k",
        payload: "a",
        now: T(0),
      })
      // A pool of one connection, so that the backend of the fail transaction is known.
      const worker = testSchema.createDriver({ max: 1 })
      const workerPid = await getBackendPid(worker)
      const producer = await testSchema.connect()
      const a = only(
        await claimPlain(testSchema.db.$queryOn(worker), { level: 0, ...W, limit: 1, now: T(0) }),
      )
      await producer.query`begin`
      await enqueue(producer, testSchema.table, { task: "t", key: "k", payload: "b", now: T(1) })
      const stats = { uniqueViolations: 0 }
      const outcome = fail(
        testSchema.createDb(worker),
        a,
        { error: "boom", backoff: 30, now: T(2) },
        stats,
      )
      await waitForLock(testSchema.conn, workerPid)
      await (end === "commit" ? producer.query`commit` : producer.query`rollback`)
      if (end === "commit") {
        expect([await outcome, stats.uniqueViolations]).toEqual(["superseded", 1])
        expect((await jobs(testSchema.conn.query)).map(r => r.payload)).toEqual(["b"])
      } else {
        expect([await outcome, stats.uniqueViolations]).toEqual(["retry", 0])
        expect((await jobs(testSchema.conn.query)).map(r => [r.id, r.state])).toEqual([
          [a.id, "pending"],
        ])
      }
    })
  }

  test("a producer waits for the uncommitted return of A to pending and merges into A after the commit", async () => {
    await enqueue(testSchema.conn, testSchema.table, {
      task: "t",
      key: "k",
      payload: "a",
      now: T(0),
    })
    const producer = await testSchema.connect()
    const a = only(await claimPlain(testSchema.conn.query, { level: 0, ...W, limit: 1, now: T(0) }))
    let event: Promise<{ id: string; created: boolean }> | undefined
    const outcome = await fail(testSchema.db, a, {
      error: "boom",
      backoff: 30,
      now: T(2),
      pause: {
        beforeCommit: async () => {
          event = enqueue(producer, testSchema.table, {
            task: "t",
            key: "k",
            payload: "b",
            runAt: T(3),
            now: T(3),
          })
          await waitForLock(testSchema.conn, producer.pid)
        },
      },
    })
    expect(outcome).toBe("retry")
    expect(await event!).toEqual({ id: a.id, created: false })
    const [row] = await jobs(testSchema.conn.query)
    expect([row!.payload, row!.attempts, secondsOf(row!.runAt)]).toEqual(["b", 1, 32])
  })

  test("fail runs at READ COMMITTED, on which these races rely, also where the default isolation is higher", async () => {
    await enqueue(testSchema.conn, testSchema.table, { task: "t", now: T(0) })
    const a = only(await claimPlain(testSchema.conn.query, { level: 0, ...W, limit: 1, now: T(0) }))
    const serializable = testSchema.createDb({ defaultIsolation: "serializable" })
    let isolation: string | null | undefined
    const outcome = await fail(serializable, a, {
      error: "boom",
      backoff: 30,
      now: T(2),
      pause: {
        afterOwnLock: async tx => {
          isolation = await queryOn(tx)`show transaction_isolation`.get(t.text)
        },
      },
    })
    expect([outcome, isolation]).toEqual(["retry", "read committed"])
  })
})

describe("settlements of different handlers on one driver", () => {
  // The spike worker sent the statements of all its handlers through one connection, so a complete or a claim cycle that ran while a fail transaction of another handler was open became part of it and rolled back with it.
  const failRolledBackOnce = (a: Claim, during: () => Promise<void>) => {
    let once = false
    return fail(testSchema.db, a, {
      error: "boom",
      backoff: 30,
      now: T(1),
      pause: {
        afterCompetitorCheck: async () => {
          if (once) return
          once = true
          await during()
          // A producer commits a pending job of the key of A, so the return of A to pending fails with 23505 and its transaction rolls back.
          await enqueue(testSchema.conn, testSchema.table, {
            task: "t",
            key: "k",
            payload: "event",
            now: T(1),
          })
        },
      },
    })
  }

  test("a complete during the fail transaction of another handler stays applied when that transaction rolls back", async () => {
    const keyed = await enqueue(testSchema.conn, testSchema.table, {
      task: "t",
      key: "k",
      payload: "a",
      now: T(0),
    })
    await enqueue(testSchema.conn, testSchema.table, { task: "t", payload: "b", now: T(0) })
    const claims = await claimPlain(testSchema.db.$queryOn(testSchema.driver), {
      level: 0,
      ...W,
      limit: 2,
      now: T(0),
    })
    const a = claims.find(c => c.id === keyed.id)
    const b = claims.find(c => c.id !== keyed.id)
    // A different handler starts its settlement outside the ambient fail transaction.
    const start = Promise.withResolvers<void>()
    const completed = start.promise.then(() => complete(testSchema.db, b!))
    const outcome = await failRolledBackOnce(a!, async () => {
      start.resolve()
      await completed
    })
    expect([await completed, outcome]).toEqual([true, "superseded"])
    expect(await jobs(testSchema.conn.query, sql`id = ${b!.id}`)).toEqual([])
  })

  test("a claim cycle during the fail transaction of another handler stays applied when that transaction rolls back", async () => {
    await enqueue(testSchema.conn, testSchema.table, {
      task: "t",
      key: "k",
      payload: "a",
      now: T(0),
    })
    const a = only(
      await claimPlain(testSchema.db.$queryOn(testSchema.driver), {
        level: 0,
        ...W,
        limit: 1,
        now: T(0),
      }),
    )
    await enqueue(testSchema.conn, testSchema.table, { task: "t", payload: "c", now: T(0) })
    let claimed: string[] = []
    await failRolledBackOnce(a, async () => {
      claimed = (
        await claimCycle(testSchema.db.$queryOn(testSchema.driver), { ...W, slots: 1, now: T(1) })
      ).map(c => c.id)
    })
    expect(claimed).toHaveLength(1)
    expect((await jobs(testSchema.conn.query, sql`id = ${claimed[0]!}`)).map(r => r.state)).toEqual(
      ["active"],
    )
  })
})

const terminate = (pid: number) => testSchema.conn.query`select pg_terminate_backend(${pid}::int)`

/** Counts the transactions that a driver starts. */
function countingBegins(driver: Driver) {
  const counter = { begins: 0 }
  const counted: Driver = {
    ...driver,
    async acquire() {
      const connection = await driver.acquire()
      return {
        ...connection,
        execute: statement => {
          if (/^\s*begin\b/i.test(statement.text)) counter.begins++
          return connection.execute(statement)
        },
      }
    },
  }
  return { counter, db: testSchema.createDb(counted) }
}

describe("connection loss in fail", () => {
  async function claimed() {
    await enqueue(testSchema.conn, testSchema.table, { task: "t", key: "k", now: T(0) })
    return only(
      await claimPlain(testSchema.conn.query, {
        level: 0,
        worker: "w",
        tasks: ["t"],
        limit: 1,
        defaultLease: 10,
        now: T(0),
      }),
    )
  }

  test("before COMMIT: TransactionConnectionError(commit), no retry, row rolled back and later reaped", async () => {
    const claim = await claimed()
    const { counter, db } = countingBegins(testSchema.driver)
    const err = await fail(db, claim, {
      error: "boom",
      backoff: 30,
      now: T(2),
      pause: { beforeCommit: async tx => void (await terminate(await getBackendPid(tx))) },
    }).catch(e => e)
    expect(err).toBeInstanceOf(TransactionConnectionError)
    expect(err.phase).toBe("commit")
    expect(counter.begins).toBe(1)
    expect((await jobs(testSchema.conn.query))[0]!.state).toBe("active")
    expect(await reap(testSchema.conn.query, { now: T(11) })).toHaveLength(1)
  })

  test("mid-transaction: TransactionConnectionError(transaction), rollback failure does not mask it", async () => {
    const claim = await claimed()
    await enqueue(testSchema.conn, testSchema.table, { task: "t", key: "k", now: T(1) })
    const err = await fail(testSchema.db, claim, {
      error: "boom",
      backoff: 30,
      now: T(2),
      pause: { afterCompetitorCheck: async tx => void (await terminate(await getBackendPid(tx))) },
    }).catch(e => e)
    expect(err).toBeInstanceOf(TransactionConnectionError)
    expect(err.phase).toBe("transaction")
    expect((await jobs(testSchema.conn.query)).map(r => r.state)).toEqual(["active", "pending"])
  })

  test("unreachable server before BEGIN: TransactionConnectionError(begin)", async () => {
    const claim = await claimed()
    const unreachable = createTestDriver("postgres://127.0.0.1:1/none", testSchema.name)
    const err = await fail(testSchema.createDb(unreachable), claim, {
      error: "boom",
      backoff: 30,
      now: T(2),
    }).catch(e => e)
    await unreachable.close()
    expect(err).toBeInstanceOf(TransactionConnectionError)
    expect(err.phase).toBe("begin")
  })
})
