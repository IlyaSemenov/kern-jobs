// Claiming: the tasks of the worker, the queue mutex by (scope, queue), start order, skipping a busy head, a stale snapshot under a pause point, the next run time that a cycle reports when it ends with free slots, a stress test that checks the actual overlap of handlers, fairness of the claim cycle under a continuous inflow, claims committed before a later statement of their cycle fails, and the advisory locks of claimQueued under different plans.

import { afterEach, beforeEach, describe, expect, test } from "bun:test"

import { ConnectionError, isUniqueViolation, sql, type StatementExecutor } from "kern-orm/db"
import { waitForLock } from "kern-orm/testing"

import { enqueue, enqueueMany, type EnqueueParams } from "../../sql/enqueue"
import { toStatementLabel } from "../../sql/statement"
import {
  type Conn,
  createTestSchema,
  getStatementLabel,
  isPending,
  jobs,
  only,
  pauseAt,
  recordLabels,
  secondsOf,
  sleep,
  T,
  type TestSchema,
} from "../../test-harness/database"
import { createRandom } from "../../test-harness/random"

import {
  type Claim,
  claimCycle,
  type ClaimCycleStats,
  claimPlain,
  claimQueued,
  type ClaimState,
  createClaimState,
  peekLevels,
  peekNextDue,
} from "./claim"
import type { WorkerDb } from "./db"
import { schema } from "./db"
import { complete } from "./settlement"
import * as t from "./types"

let testSchema: TestSchema
beforeEach(async () => {
  testSchema = await createTestSchema()
})
afterEach(async () => {
  await testSchema.dispose()
})

const W = (worker: string) => ({ worker, tasks: ["t"] })

test("the peek, the read of the next run time, plain claims, and queued claims have distinct statement labels", async () => {
  const { target, labels } = recordLabels(testSchema.conn)
  await peekLevels(testSchema.db.$queryOn(target), { ...W("a"), now: T(0) })
  await peekNextDue(testSchema.db.$queryOn(target), {
    ...W("a"),
    now: T(0),
    dueAfter: T(0),
    within: 1,
  })
  await claimPlain(testSchema.db.$queryOn(target), { level: 0, ...W("a"), limit: 1, now: T(0) })
  await claimQueued(testSchema.db.$queryOn(target), { level: 0, ...W("a"), now: T(0) })
  expect(labels).toEqual(
    (["claim:peek", "claim:next-due", "claim:plain", "claim:queued"] as const).map(
      toStatementLabel,
    ),
  )
})

test("a cycle without ready jobs sends one statement, the peek", async () => {
  await enqueue(testSchema.conn, testSchema.table, { task: "t", runAt: T(10), now: T(0) })
  await enqueue(testSchema.conn, testSchema.table, { task: "t", queue: "q", runAt: T(10) })
  const { target, labels } = recordLabels(testSchema.conn)
  const state = createClaimState()
  for (let i = 0; i < 2; i++) {
    expect(
      await claimCycle(
        testSchema.db.$queryOn(target),
        { ...W("a"), slots: 4, now: T(1) },
        undefined,
        state,
      ),
    ).toEqual([])
  }
  expect(labels).toEqual((["claim:peek", "claim:peek"] as const).map(toStatementLabel))
})

describe("tasks of the worker", () => {
  test("a worker claims only jobs of its tasks, and a queue starts its earliest job of them, also behind a job of another task", async () => {
    const plainB = await enqueue(testSchema.conn, testSchema.table, { task: "b", now: T(0) })
    // A queue with jobs of task b only, which the scan visits first, must not end the claims of task a.
    const onlyB = await enqueue(testSchema.conn, testSchema.table, {
      task: "b",
      queue: "p",
      now: T(0),
    })
    const queuedB = await enqueue(testSchema.conn, testSchema.table, {
      task: "b",
      queue: "q",
      now: T(0),
    })
    const plainA = await enqueue(testSchema.conn, testSchema.table, { task: "a", now: T(1) })
    const queuedA = await enqueue(testSchema.conn, testSchema.table, {
      task: "a",
      queue: "q",
      now: T(1),
    })
    const a = await claimCycle(testSchema.conn.query, {
      worker: "a",
      tasks: ["a"],
      slots: 4,
      now: T(2),
    })
    const b = await claimCycle(testSchema.conn.query, {
      worker: "b",
      tasks: ["b"],
      slots: 4,
      now: T(2),
    })
    // The queue is busy with the job of task a, so its earlier job of task b waits.
    expect([a.map(c => c.id).sort(), b.map(c => c.id).sort()]).toEqual([
      [plainA.id, queuedA.id].sort(),
      [plainB.id, onlyB.id].sort(),
    ])
    expect(only(await jobs(testSchema.conn.query, sql`id = ${queuedB.id}`)).state).toBe("pending")
  })
})

describe("queue mutex", () => {
  test("two active jobs in one (scope, queue) are structurally impossible", async () => {
    await enqueue(testSchema.conn, testSchema.table, { task: "t", queue: "q", now: T(0) })
    await enqueue(testSchema.conn, testSchema.table, { task: "t", queue: "q", now: T(0) })
    const err = await testSchema.conn.query`
      update ${schema.job} set state = 'active', claim_id = id, lease_until = now()`.catch(e => e)
    expect(isUniqueViolation(err, "job_active_queue_idx")).toBe(true)
  })

  // Graphile Worker ran jobs of one named queue concurrently with its batch fetch, `localQueue`: https://github.com/graphile/worker/issues/621
  test("one worker with 4 slots and 4 ready jobs of one queue: one active", async () => {
    for (let i = 0; i < 4; i++)
      await enqueue(testSchema.conn, testSchema.table, { task: "t", queue: "q", now: T(i) })
    const claims = await claimCycle(testSchema.conn.query, {
      ...W("w1"),
      slots: 4,
      now: T(10),
    })
    expect(claims).toHaveLength(1)
    expect((await jobs(testSchema.conn.query)).map(r => r.state)).toEqual([
      "active",
      "pending",
      "pending",
      "pending",
    ])
  })

  test("one queue name in different scopes is not serialized; jobs without a queue are claimed in a batch", async () => {
    await enqueue(testSchema.conn, testSchema.table, {
      task: "t",
      queue: "q",
      scope: "a",
      now: T(0),
    })
    await enqueue(testSchema.conn, testSchema.table, {
      task: "t",
      queue: "q",
      scope: "b",
      now: T(0),
    })
    for (let i = 0; i < 3; i++)
      await enqueue(testSchema.conn, testSchema.table, { task: "t", now: T(0) })
    const claims = await claimCycle(testSchema.conn.query, {
      ...W("w1"),
      slots: 10,
      now: T(1),
    })
    expect(claims).toHaveLength(5)
  })

  test("a second worker claims a job without a queue while the first holds four of them", async () => {
    const ids: string[] = []
    for (let i = 0; i < 5; i++)
      ids.push((await enqueue(testSchema.conn, testSchema.table, { task: "t", now: T(0) })).id)
    const held = await claimCycle(testSchema.conn.query, { ...W("w1"), slots: 4, now: T(1) })
    expect(held).toHaveLength(4)
    const other = await claimCycle(testSchema.conn.query, { ...W("w2"), slots: 4, now: T(1) })
    expect(other).toHaveLength(1)
    expect([...held, ...other].map(c => c.id).sort()).toEqual(ids.sort())
  })
})

describe("start order", () => {
  test("interleaving of A and B: a busy queue does not wait, and J2 starts only after J1 completes", async () => {
    const j1 = await enqueue(testSchema.conn, testSchema.table, {
      task: "t",
      queue: "q",
      payload: 1,
      now: T(1),
    })
    const j2 = await enqueue(testSchema.conn, testSchema.table, {
      task: "t",
      queue: "q",
      payload: 2,
      now: T(2),
    })
    const a = await testSchema.connect()
    const b = await testSchema.connect()
    await a.query`begin`
    const ra = await claimQueued(a.query, { level: 0, ...W("a"), now: T(5) })
    expect(ra.kind === "job" && ra.claim.id).toBe(j1.id)
    // B does not block: the uncommitted claim of A holds the advisory lock of the queue.
    const rb = claimQueued(b.query, { level: 0, ...W("b"), now: T(5) })
    expect(await isPending(rb, 300)).toBe(false)
    expect((await rb).kind).toBe("none")
    await a.query`commit`
    expect((await claimQueued(b.query, { level: 0, ...W("b"), now: T(5) })).kind).toBe("none")
    if (ra.kind !== "job") throw new Error()
    expect(await complete(testSchema.db, ra.claim)).toBe(true)
    const rb2 = await claimQueued(b.query, { level: 0, ...W("b"), now: T(5) })
    expect(rb2.kind === "job" && rb2.claim.id).toBe(j2.id)
  })

  test("a producer holds the head: the queue is skipped as busy, J2 is not claimed, and nothing waits", async () => {
    await enqueue(testSchema.conn, testSchema.table, {
      task: "t",
      queue: "q",
      key: "k1",
      payload: 1,
      now: T(1),
    })
    await enqueue(testSchema.conn, testSchema.table, {
      task: "t",
      queue: "q",
      key: "k2",
      payload: 2,
      now: T(2),
    })
    const producer = await testSchema.connect()
    await producer.query`begin`
    await enqueue(producer, testSchema.table, {
      task: "t",
      queue: "q",
      key: "k1",
      payload: 11,
      runAt: T(1),
      now: T(3),
    })
    const r = claimQueued(testSchema.conn.query, { level: 0, ...W("a"), now: T(5) })
    expect(await isPending(r, 300)).toBe(false)
    expect(await r).toEqual({ kind: "busy", queue: { scope: "", queue: "q" } })
    expect(await claimCycle(testSchema.conn.query, { ...W("a"), slots: 4, now: T(5) })).toEqual([])
    await producer.query`commit`
    const claim = only(await claimCycle(testSchema.conn.query, { ...W("a"), slots: 4, now: T(5) }))
    expect(claim.job.payload).toBe(11)
  })

  test("a head that a producer moved after the claim snapshot does not start early", async () => {
    await enqueue(testSchema.conn, testSchema.table, {
      task: "t",
      queue: "q",
      key: "k1",
      payload: 1,
      now: T(1),
    })
    await enqueue(testSchema.conn, testSchema.table, {
      task: "t",
      queue: "q",
      key: "k2",
      payload: 2,
      now: T(2),
    })
    const worker = await testSchema.connect({ pauses: ["claim_queue"] })
    const resume = await pauseAt(testSchema.conn, "claim_queue")
    const claim = claimQueued(worker.query, { level: 0, ...W("a"), now: T(5) })
    await waitForLock(testSchema.conn, worker.pid)
    await enqueue(testSchema.conn, testSchema.table, {
      task: "t",
      queue: "q",
      key: "k1",
      runAt: T(100),
      now: T(5),
    })
    await resume()
    // The snapshot saw J1 as the head; the recheck of run_at after the lock rejected it, and J2 was not claimed.
    expect(await claim).toEqual({ kind: "busy", queue: { scope: "", queue: "q" } })
  })

  test("a head that a producer moved after the claim snapshot to a later time that is still due starts before a job that is now earlier", async () => {
    // Accepted behavior: the order is that of the claim snapshot, and the recheck of run_at rejects a head only when it is no longer due.
    await enqueue(testSchema.conn, testSchema.table, {
      task: "t",
      queue: "q",
      key: "k1",
      now: T(1),
    })
    await enqueue(testSchema.conn, testSchema.table, {
      task: "t",
      queue: "q",
      key: "k2",
      now: T(2),
    })
    const worker = await testSchema.connect({ pauses: ["claim_queue"] })
    const resume = await pauseAt(testSchema.conn, "claim_queue")
    const claim = claimQueued(worker.query, { level: 0, ...W("a"), now: T(5) })
    await waitForLock(testSchema.conn, worker.pid)
    await enqueue(testSchema.conn, testSchema.table, {
      task: "t",
      queue: "q",
      key: "k1",
      runAt: T(3),
      now: T(5),
    })
    await resume()
    const r = await claim
    if (r.kind !== "job") throw new Error(`Expected a claimed job, got ${r.kind}`)
    const claimed = only(await jobs(testSchema.conn.query, sql`id = ${r.claim.id}`))
    expect([claimed.key, secondsOf(claimed.runAt)]).toEqual(["k1", 3])
    expect((await jobs(testSchema.conn.query, sql`key = 'k2'`)).map(row => row.state)).toEqual([
      "pending",
    ])
  })

  test("a job that a producer inserted before the head after the claim snapshot starts after the head", async () => {
    // Accepted behavior: the order is that of the claim snapshot.
    await enqueue(testSchema.conn, testSchema.table, {
      task: "t",
      queue: "q",
      key: "k1",
      now: T(2),
    })
    const worker = await testSchema.connect({ pauses: ["claim_queue"] })
    const resume = await pauseAt(testSchema.conn, "claim_queue")
    const claim = claimQueued(worker.query, { level: 0, ...W("a"), now: T(5) })
    await waitForLock(testSchema.conn, worker.pid)
    await enqueue(testSchema.conn, testSchema.table, {
      task: "t",
      queue: "q",
      key: "k0",
      runAt: T(1),
      now: T(5),
    })
    await resume()
    const r = await claim
    expect(r.kind === "job" && r.claim.job.key).toBe("k1")
    expect((await jobs(testSchema.conn.query, sql`key = 'k0'`)).map(row => row.state)).toEqual([
      "pending",
    ])
  })

  test("a head that a producer moved to another queue after the claim snapshot does not start before the head of that queue", async () => {
    await enqueue(testSchema.conn, testSchema.table, {
      task: "t",
      queue: "a",
      key: "k1",
      now: T(2),
    })
    await enqueue(testSchema.conn, testSchema.table, {
      task: "t",
      queue: "b",
      key: "k0",
      now: T(1),
    })
    const worker = await testSchema.connect({ pauses: ["claim_queue"] })
    const resume = await pauseAt(testSchema.conn, "claim_queue")
    const claim = claimQueued(worker.query, { level: 0, ...W("a"), now: T(5) })
    await waitForLock(testSchema.conn, worker.pid)
    await enqueue(testSchema.conn, testSchema.table, {
      task: "t",
      queue: "b",
      key: "k1",
      runAt: T(2),
      now: T(5),
    })
    await resume()
    expect(await claim).toEqual({ kind: "busy", queue: { scope: "", queue: "a" } })
    const next = await claimQueued(testSchema.conn.query, { level: 0, ...W("a"), now: T(5) })
    expect(next.kind === "job" && next.claim.job.key).toBe("k0")
  })

  test("a stale snapshot claims J3 while J2 became the head and active at another worker: 23505, and the retry claims nothing", async () => {
    await enqueue(testSchema.conn, testSchema.table, {
      task: "t",
      queue: "q",
      key: "k2",
      runAt: T(100),
      now: T(0),
    })
    const j3 = await enqueue(testSchema.conn, testSchema.table, {
      task: "t",
      queue: "q",
      key: "k3",
      runAt: T(3),
      now: T(0),
    })
    const b = await testSchema.connect({ pauses: ["claim_queue"] })
    const c = await testSchema.connect()
    const resume = await pauseAt(testSchema.conn, "claim_queue")
    const stale = claimQueued(b.query, { level: 0, ...W("b"), now: T(5) })
    await waitForLock(testSchema.conn, b.pid)
    // A producer moves J2 before J3, and another worker claims J2 as the head.
    await enqueue(testSchema.conn, testSchema.table, {
      task: "t",
      queue: "q",
      key: "k2",
      runAt: T(1),
      now: T(5),
    })
    const rc = await claimQueued(c.query, { level: 0, ...W("c"), now: T(5) })
    expect(rc.kind === "job" && rc.claim.job.key).toBe("k2")
    await resume()
    const err = await stale.catch(e => e)
    expect(isUniqueViolation(err, "job_active_queue_idx")).toBe(true)
    const stats: ClaimCycleStats = { uniqueViolations: 0, busy: 0, levels: 0 }
    expect(await claimCycle(b.query, { ...W("b"), slots: 1, now: T(5) }, stats)).toEqual([])
    expect((await jobs(testSchema.conn.query, sql`id = ${j3.id}`))[0]!.state).toBe("pending")
  })
})

/** Serializes statements on one worker database across concurrent handlers. */
function serial(db: WorkerDb) {
  let chain: Promise<unknown> = Promise.resolve()
  return <T>(fn: (db: WorkerDb) => Promise<T>): Promise<T> => {
    const p = chain.then(() => fn(db))
    chain = p.catch(() => {})
    return p
  }
}

describe("priorities", () => {
  /** Enqueues a job of task `t` due at T(0), or at `now` when given, with the parameters `o`. */
  const add = (o: Partial<EnqueueParams> = {}) =>
    enqueue(testSchema.conn, testSchema.table, { task: "t", now: T(0), ...o })

  /** Runs a claim cycle of worker `w` at T(1) with `slots` slots and the state `state`, and completes its claims unless `keep`. */
  async function cycle(slots: number, state: ClaimState = createClaimState(), keep = false) {
    const claims = await claimCycle(
      testSchema.conn.query,
      { ...W("w"), slots, now: T(1) },
      undefined,
      state,
    )
    if (!keep) for (const claim of claims) await complete(testSchema.db, claim)
    return claims
  }

  /** Returns the ids of claims. */
  const idsOf = (claims: Claim[]) => claims.map(claim => claim.id)

  for (const background of ["plain", "queued"] as const) {
    for (const urgent of ["plain", "queued"] as const) {
      test(`after 100 ready ${background} jobs at -1, a ${urgent} job at 0 takes the next free slot`, async () => {
        await enqueueMany(testSchema.conn, testSchema.table, {
          task: "t",
          jobs: Array.from({ length: 100 }, (_, i) => ({
            priority: -1,
            queue: background === "queued" ? `b${i}` : null,
          })),
          now: T(0),
        })
        const job = await add({
          priority: 0,
          queue: urgent === "queued" ? "u" : null,
          now: T(0.5),
        })
        expect(idsOf(await cycle(1))).toEqual([job.id])
      })
    }
  }

  test("urgent jobs of one class take every slot before a background job of the other", async () => {
    for (const urgent of ["plain", "queued"] as const) {
      await testSchema.conn.query`delete from ${schema.job}`
      const queue = (i: number, ofClass: "plain" | "queued", prefix: string) =>
        ofClass === "queued" ? `${prefix}${i}` : null
      const background = urgent === "plain" ? "queued" : "plain"
      for (let i = 0; i < 4; i++) await add({ queue: queue(i, background, "b") })
      const jobs = []
      for (let i = 0; i < 4; i++) {
        jobs.push(await add({ priority: 1, queue: queue(i, urgent, "u"), now: T(0.5) }))
      }
      expect(idsOf(await cycle(4)).sort()).toEqual(jobs.map(job => job.id).sort())
    }
  })

  test("within one level, the slots split between the classes and the queues take turns", async () => {
    // Jobs at a level below, which the slots never reach.
    for (let i = 0; i < 4; i++) await add({ priority: -1, queue: i % 2 ? "low" : null })
    for (let i = 0; i < 4; i++) {
      await add({ priority: 1 })
      for (const queue of ["q0", "q1", "q2"]) await add({ priority: 1, queue })
    }
    const state = createClaimState()
    const served: (string | null)[][] = []
    for (let i = 0; i < 3; i++) served.push((await cycle(2, state)).map(claim => claim.job.queue))
    expect(served).toEqual([
      [null, "q0"],
      [null, "q1"],
      [null, "q2"],
    ])
  })

  test("a level that gets one slot in every cycle gives it to the classes in turn, and its queues take turns", async () => {
    for (let i = 0; i < 6; i++) {
      await add({ priority: 0 })
      for (const queue of ["q0", "q1"]) await add({ priority: 0, queue })
    }
    const state = createClaimState()
    const served: (string | null)[] = []
    for (let i = 0; i < 6; i++) {
      // Two urgent jobs without a queue fill two of the three slots in each cycle.
      await add({ priority: 1 })
      await add({ priority: 1 })
      const claims = await cycle(3, state)
      expect(claims.map(claim => claim.job.priority)).toEqual([1, 1, 0])
      served.push(claims[2]!.job.queue)
    }
    expect(served).toEqual([null, "q0", null, "q1", null, "q0"])
  })

  test("the queues of a level take turns while a higher level serves a queue in every cycle", async () => {
    // A cursor shared by the levels would let the searches of level 1, which serves "m", decide where those of level 0 start, so its queues would not take turns.
    for (let i = 0; i < 4; i++) {
      for (const queue of ["a", "z"]) await add({ priority: 0, queue })
    }
    const state = createClaimState()
    const served: (string | null)[] = []
    for (let i = 0; i < 4; i++) {
      await add({ priority: 1, queue: "m" })
      const claims = await cycle(2, state)
      expect(claims.map(claim => [claim.job.priority, claim.job.queue])).toEqual([
        [1, "m"],
        [0, expect.any(String)],
      ])
      served.push(claims[1]!.job.queue)
    }
    expect(served).toEqual(["a", "z", "a", "z"])
  })

  test("jobs at -32768 and at 32767 are claimed, the latter first", async () => {
    const lowest = await add({ priority: -32768 })
    const highest = await add({ priority: 32767, queue: "q", now: T(0.5) })
    expect(idsOf(await cycle(1))).toEqual([highest.id])
    expect(idsOf(await cycle(1))).toEqual([lowest.id])
  })

  test("the peek passes a priority of deferred jobs only or of jobs of another task only, and the state of a level is dropped once it has no ready job", async () => {
    await add({ priority: 5, runAt: T(100) })
    await add({ priority: 4, queue: "q", runAt: T(100) })
    await add({ priority: 3, task: "u" })
    const queued = await add({ priority: 2, queue: "q2" })
    const plain = await add({ priority: 0 })
    expect(await peekLevels(testSchema.conn.query, { ...W("w"), now: T(1) })).toEqual({
      plain: 0,
      queued: 2,
      now: T(1),
    })
    const state = createClaimState()
    expect(idsOf(await cycle(1, state))).toEqual([queued.id])
    expect([...state.keys()]).toEqual([2])
    expect(idsOf(await cycle(1, state))).toEqual([plain.id])
    expect([...state.keys()]).toEqual([0])
    expect(await cycle(1, state)).toEqual([])
    expect(state.size).toBe(0)
  })

  test("a cycle counts the levels that its peeks found, also of a due job that it cannot claim, and none of deferred jobs or of jobs of another task", async () => {
    /** Runs a cycle of 2 slots without completing its claims, and returns them with the levels that it counted. */
    async function count() {
      const stats: ClaimCycleStats = { uniqueViolations: 0, busy: 0, levels: 0 }
      const claims = await claimCycle(
        testSchema.conn.query,
        { ...W("w"), slots: 2, now: T(1) },
        stats,
      )
      return [claims, stats.levels]
    }
    await add({ priority: 5, runAt: T(100) })
    await add({ priority: 3, task: "u" })
    expect(await count()).toEqual([[], 0])
    await add({ priority: 2, queue: "q" })
    const active = await claimQueued(testSchema.conn.query, { level: 2, ...W("other"), now: T(1) })
    expect(active.kind).toBe("job")
    await add({ priority: 2, queue: "q", now: T(0.5) })
    expect(await count()).toEqual([[], 1])
  })

  test("a queue starts its jobs in their order whatever their priorities, at the level of its head", async () => {
    const head = await add({ priority: -1, queue: "q" })
    const behind = await add({ priority: 1, queue: "q", now: T(0.5) })
    const plain = await add({ priority: 0, now: T(0.7) })
    expect(idsOf(await cycle(1))).toEqual([plain.id])
    expect(idsOf(await cycle(1))).toEqual([head.id])
    expect(idsOf(await cycle(1))).toEqual([behind.id])
  })

  test("a due job at a level that the worker cannot claim does not keep the levels below it from being claimed", async () => {
    const producer = await testSchema.connect()
    const setups: Record<string, () => Promise<void>> = {
      "in a busy queue": async () => {
        await add({ priority: 2, queue: "q" })
        only(await cycle(1, createClaimState(), true))
        await add({ priority: 2, queue: "q", now: T(0.5) })
      },
      "behind the head of its queue": async () => {
        await add({ priority: -1, queue: "q" })
        await add({ priority: 2, queue: "q", now: T(0.5) })
      },
      "locked by a producer, without a queue": async () => {
        const { id } = await add({ priority: 2 })
        await producer.query`begin`
        await producer.query`select from ${schema.job} where id = ${id} for update`
      },
      "locked by a producer, at the head of its queue": async () => {
        const { id } = await add({ priority: 2, queue: "q" })
        await producer.query`begin`
        await producer.query`select from ${schema.job} where id = ${id} for update`
      },
      "of another task": async () => {
        await add({ priority: 2, task: "u" })
      },
    }
    for (const [name, setup] of Object.entries(setups)) {
      await testSchema.conn.query`delete from ${schema.job}`
      await setup()
      const plain = await add({ priority: 1, now: T(0.7) })
      const queued = await add({ priority: 0, queue: "r", now: T(0.7) })
      expect([name, idsOf(await cycle(2, createClaimState(), true))]).toEqual([
        name,
        [plain.id, queued.id],
      ])
      await producer.query`rollback`.catch(() => {})
    }
  })

  test("a head that a producer raised after the claim snapshot starts at the level of the snapshot", async () => {
    await add({ key: "k1", queue: "q" })
    await add({ key: "k2", queue: "q", now: T(0.5) })
    const worker = await testSchema.connect({ pauses: ["claim_queue"] })
    const resume = await pauseAt(testSchema.conn, "claim_queue")
    const claim = claimQueued(worker.query, { level: 0, ...W("w"), now: T(1) })
    await waitForLock(testSchema.conn, worker.pid)
    await add({ key: "k1", queue: "q", priority: 1 })
    await resume()
    // The claim does not recheck the priority, which only rises on a pending row, so the head is no less urgent than the level of the claim.
    const r = await claim
    expect(r.kind === "job" && [r.claim.job.key, r.claim.job.priority]).toEqual(["k1", 1])
  })

  test("jobs that a producer raised between the peek and their claims wait for the next cycle", async () => {
    // Accepted behavior: a cycle claims at the levels of its peeks, and its next peek looks only below them.
    const plain = await add({ key: "p" })
    const queued = await add({ key: "q", queue: "q" })
    let raised = false
    const target: StatementExecutor = {
      execute: async statement => {
        const result = await testSchema.conn.execute(statement)
        if (!raised) {
          raised = true
          await add({ key: "p", priority: 1, now: T(0.5) })
          await add({ key: "q", queue: "q", priority: 1, now: T(0.5) })
        }
        return result
      },
    }
    const options = { ...W("w"), slots: 2, now: T(1) }
    const state = createClaimState()
    expect(await claimCycle(testSchema.db.$queryOn(target), options, undefined, state)).toEqual([])
    expect(idsOf(await cycle(2, state)).sort()).toEqual([plain.id, queued.id].sort())
  })
})

describe("the next run time", () => {
  /** Enqueues a job of task `t` due at `runAt` seconds, at T(0), with the parameters `o`. */
  const add = (runAt: number, o: Partial<EnqueueParams> = {}) =>
    enqueue(testSchema.conn, testSchema.table, { task: "t", runAt: T(runAt), now: T(0), ...o })

  /** Returns the next run time of worker `w` of task `t` at T(1) after T(1) within 1000 seconds, or by the options. */
  const nextDue = (o: { dueAfter?: Date; now?: Date; within?: number; tasks?: string[] } = {}) =>
    peekNextDue(testSchema.conn.query, { ...W("w"), now: T(1), dueAfter: T(1), within: 1000, ...o })

  /** Returns the delay of the next run time that `nextDue` reads, or `null`. */
  const nextDueDelay = async (o: Parameters<typeof nextDue>[0] = {}) =>
    (await nextDue(o))?.delay ?? null

  test("a peek returns its time", async () => {
    expect((await peekLevels(testSchema.conn.query, { ...W("w"), now: T(1) })).now).toEqual(T(1))
    // The bounds are times of the database in milliseconds, truncated as the peek truncates its own.
    const dbTime = () =>
      testSchema.conn.query`select floor(extract(epoch from clock_timestamp()) * 1000)::float8`.get(
        t.doublePrecision,
      )
    const before = await dbTime()
    const { now } = await peekLevels(testSchema.conn.query, W("w"))
    const after = await dbTime()
    expect(now.getTime()).toBeGreaterThanOrEqual(before)
    expect(now.getTime()).toBeLessThanOrEqual(after)
  })

  test("it is the delay of the earliest job of the tasks of the worker across priorities and classes", async () => {
    await add(30, { priority: 3 })
    await add(20, { priority: 2, queue: "q" })
    await add(12, { priority: -3 })
    await add(9.5, { priority: -5, queue: "r" })
    await add(14, { priority: 1, queue: "q" })
    await add(5, { task: "u" })
    expect(await nextDueDelay()).toBe(8.5)
  })

  test("it gives the run time in microseconds, equal in every read of it", async () => {
    await add(9)
    await testSchema.conn
      .query`update ${schema.job} set run_at = run_at + interval '123 microseconds'`
    const runAt = T(9).getTime() * 1000 + 123
    expect(await nextDue()).toEqual({ runAt, delay: 8.000123 })
    expect(await nextDue({ now: T(2) })).toEqual({ runAt, delay: 7.000123 })
  })

  test("it skips a job of another task before it, and of two jobs of the worker takes the earlier", async () => {
    await add(5, { task: "u" })
    await add(9)
    await add(8)
    expect(await nextDueDelay()).toBe(7)
  })

  test("of the tasks of the worker, it takes the earliest run time", async () => {
    await add(9)
    await add(6, { task: "v" })
    await add(4, { task: "u" })
    expect(await nextDueDelay()).toBe(8)
    expect(await nextDueDelay({ tasks: ["t", "v"] })).toBe(5)
  })

  /** Enqueues `count` jobs of task `u` at T(0), due from `from` seconds on, `apart` seconds apart, 1 by default, with the parameters `o`. */
  const enqueueOthers = (
    count: number,
    from: number,
    o: Partial<EnqueueParams> & { apart?: number } = {},
  ) => {
    const { apart = 1, ...params } = o
    return enqueueMany(testSchema.conn, testSchema.table, {
      task: "u",
      jobs: Array.from({ length: count }, (_, i) => ({ runAt: T(from + i * apart), ...params })),
      now: T(0),
    })
  }

  test("a job of the worker behind 50 jobs of other tasks of its priority and class gives its delay", async () => {
    for (const queue of [null, "q"]) {
      await testSchema.conn.query`delete from ${schema.job}`
      await enqueueOthers(50, 10, { queue })
      await add(100, { queue })
      expect([queue, await nextDueDelay()]).toEqual([queue, 99])
    }
  })

  test("a job of the worker due at the same time as 100 jobs of other tasks gives its delay", async () => {
    await enqueueOthers(50, 10, { apart: 0 })
    await add(10)
    await enqueueOthers(50, 10, { apart: 0 })
    expect(await nextDueDelay()).toBe(9)
  })

  test("it gives the run time of a job of the worker behind jobs of other tasks when it is earlier than one of another priority or class", async () => {
    await enqueueOthers(60, 2, { priority: 1, apart: 0.1 })
    await add(30, { priority: 1 })
    await add(50, { queue: "q" })
    await add(60, { priority: 2 })
    expect(await nextDueDelay()).toBe(29)
    await testSchema.conn.query`delete from ${schema.job}`
    await enqueueOthers(60, 2, { queue: "q", apart: 0.1 })
    await add(30, { queue: "q" })
    await add(40)
    expect(await nextDueDelay()).toBe(29)
  })

  test("it is null without a pending job after dueAfter, and not positive for a job between dueAfter and the time of the statement", async () => {
    expect(await nextDueDelay()).toBe(null)
    await add(0.5)
    expect(await nextDueDelay()).toBe(null)
    await add(2, { queue: "q" })
    expect(await nextDueDelay({ now: T(3) })).toBe(-1)
    expect(await nextDueDelay({ dueAfter: T(2), now: T(3) })).toBe(null)
  })

  test("it is the delay from the end of the read, so a read that waits does not add its wait to the delay", async () => {
    const job = await enqueue(testSchema.conn, testSchema.table, { task: "t", delay: 5 })
    const reader = await testSchema.connect({ pauses: ["claim_next_due"] })
    const resume = await pauseAt(testSchema.conn, "claim_next_due")
    const read = peekNextDue(reader.query, { ...W("w"), dueAfter: new Date(0), within: 1000 })
    await waitForLock(testSchema.conn, reader.pid)
    const remaining = await testSchema.conn.query`
      select extract(epoch from run_at - clock_timestamp())::float8 from ${schema.job} where id = ${job.id}`.get(
      t.doublePrecision,
    )
    await resume()
    expect((await read)!.delay).toBeLessThanOrEqual(remaining)
  })

  test("it reads no run time more than within seconds after the time of the statement", async () => {
    await add(11)
    expect(await nextDueDelay({ within: 10 })).toBe(10)
    expect(await nextDueDelay({ within: 9.5 })).toBe(null)
  })

  /** Runs a claim cycle of worker `w` at T(1) with `slots` slots, and returns its claims, the delays that it read, the errors of its reads, and the number of its statements that read them. */
  async function cycle(
    slots: number,
    conn: Pick<Conn, "execute"> = testSchema.conn,
    now: Date | null = T(1),
  ) {
    const idle: (number | null)[] = []
    const errors: unknown[] = []
    const { target, labels } = recordLabels(conn)
    const claims = await claimCycle(testSchema.db.$queryOn(target), {
      ...W("w"),
      slots,
      now,
      nextDue: {
        within: 1000,
        onRead: next => idle.push(next?.delay ?? null),
        onError: error => errors.push(error),
      },
    })
    const nextDueReads = labels.filter(label => label === toStatementLabel("claim:next-due"))
    return {
      claims: claims.map(claim => claim.id),
      idle,
      errors,
      nextDueReads: nextDueReads.length,
    }
  }

  test("a cycle reads and reports the next run time when it ends with free slots, and neither when it fills them", async () => {
    const ready = await add(0, { priority: 1 })
    await add(5)
    expect(await cycle(2)).toEqual({ claims: [ready.id], idle: [4], errors: [], nextDueReads: 1 })
    const due = await add(0, { priority: 1, queue: "q" })
    expect(await cycle(1)).toEqual({ claims: [due.id], idle: [], errors: [], nextDueReads: 0 })
  })

  test("a read that fails goes to onError, and the cycle still returns its claims", async () => {
    const ready = await add(0, { priority: 1 })
    const failure = new Error("the read failed")
    const failing: Pick<Conn, "execute"> = {
      execute: statement =>
        getStatementLabel(statement.text) === toStatementLabel("claim:next-due")
          ? Promise.reject(failure)
          : testSchema.conn.execute(statement),
    }
    expect(await cycle(2, failing)).toEqual({
      claims: [ready.id],
      idle: [],
      errors: [failure],
      nextDueReads: 1,
    })
  })

  test("a due job that the cycle cannot claim, behind the active job of its queue, gives no delay", async () => {
    const head = await add(0, { queue: "q" })
    await add(0.5, { queue: "q" })
    expect(await cycle(1)).toEqual({ claims: [head.id], idle: [], errors: [], nextDueReads: 0 })
    expect(await cycle(1)).toEqual({ claims: [], idle: [null], errors: [], nextDueReads: 1 })
  })

  test("a job that becomes due during the cycle at a higher priority than the level that the cycle left gives a delay that is not positive", async () => {
    const ready = await enqueue(testSchema.conn, testSchema.table, { task: "t" })
    const worker = await testSchema.connect({ pauses: ["claim_plain"] })
    const resume = await pauseAt(testSchema.conn, "claim_plain")
    const result = cycle(2, worker, null)
    await waitForLock(testSchema.conn, worker.pid)
    // Due at its insert, after the first peek of the cycle.
    await enqueue(testSchema.conn, testSchema.table, { task: "t", priority: 1 })
    await resume()
    const { claims, idle } = await result
    expect(claims).toEqual([ready.id])
    expect(idle).toHaveLength(1)
    expect(idle[0]).not.toBeNull()
    expect(idle[0]!).toBeLessThanOrEqual(0)
  })
})

describe("stress", () => {
  test("8 workers × 4 slots, 1000 jobs in 10 queues and 500 without a queue", async () => {
    const queued = 1000
    const plain = 500
    await testSchema.conn.query`
      insert into ${schema.job} (task, queue, payload, run_at, window_started_at, created_at, max_attempts)
      select 't', 'q' || (i % 10), to_jsonb(i), now(), now(), now(), 25 from generate_series(1, ${queued}::int) i`
    await testSchema.conn.query`
      insert into ${schema.job} (task, payload, run_at, window_started_at, created_at, max_attempts)
      select 't', to_jsonb(i), now(), now(), now(), 25 from generate_series(1, ${plain}::int) i`
    const order = new Map<string, number[]>()
    const running = new Map<string, number>()
    const completed = new Map<string, number>()
    let overlaps = 0
    let plainRunning = 0
    let plainMax = 0
    let done = 0
    const stats: ClaimCycleStats = { uniqueViolations: 0, busy: 0, levels: 0 }
    let cycles = 0
    let emptyCycles = 0
    // The seed fixes the sequence of delays but not which handler gets which: the claims of the workers interleave by timing.
    const random = createRandom(1)

    const handle = async (claim: Claim) => {
      const q = claim.job.queue
      if (q) {
        if ((running.get(q) ?? 0) > 0) overlaps++
        running.set(q, (running.get(q) ?? 0) + 1)
        order.set(q, [...(order.get(q) ?? []), Number(claim.id)])
      } else plainMax = Math.max(plainMax, ++plainRunning)
      await sleep(random.float() * 3)
      if (q) running.set(q, running.get(q)! - 1)
      else plainRunning--
    }

    const started = performance.now()
    await Promise.all(
      Array.from({ length: 8 }, async (_, wi) => {
        const run = serial(testSchema.createDb({ max: 1 }))
        const inflight = new Set<Promise<void>>()
        const claimState = createClaimState()
        while (done < queued + plain) {
          const free = 4 - inflight.size
          const claims =
            free > 0
              ? await run(db =>
                  claimCycle(
                    testSchema.db.$queryOn(db.$database),
                    { worker: `w${wi}`, tasks: ["t"], slots: free },
                    stats,
                    claimState,
                  ),
                )
              : []
          cycles++
          if (claims.length === 0) emptyCycles++
          for (const claim of claims) {
            const p = (async () => {
              await handle(claim)
              // The handler ended before complete is sent: the next claim of the queue is possible only after the commit.
              if (await run(db => complete(db, claim))) {
                completed.set(claim.id, (completed.get(claim.id) ?? 0) + 1)
                done++
              }
            })()
            inflight.add(p)
            p.finally(() => inflight.delete(p))
          }
          if (claims.length === 0 || inflight.size >= 4) await Promise.race([...inflight, sleep(2)])
        }
      }),
    )
    const elapsed = performance.now() - started
    const fifoViolations = [...order.values()].filter(ids =>
      ids.some((id, i) => i > 0 && id < ids[i - 1]!),
    ).length
    console.log(
      `stress: ${queued + plain} jobs in ${elapsed.toFixed(0)} ms (${(((queued + plain) / elapsed) * 1000).toFixed(0)} jobs/s), ` +
        `${cycles} claim cycles (${emptyCycles} empty), 23505 retries ${stats.uniqueViolations}, busy heads ${stats.busy}, ` +
        `max plain concurrency ${plainMax}`,
    )
    expect(overlaps).toBe(0)
    expect(fifoViolations).toBe(0)
    expect(completed.size).toBe(queued + plain)
    expect([...completed.values()].every(n => n === 1)).toBe(true)
    expect(await jobs(testSchema.conn.query)).toEqual([])
  }, 60_000)
})

const queueName = (i: number) => `q${String(i).padStart(2, "0")}`

/**
 * Runs `iterations` steps of one worker on a virtual clock: each step adds new work, claims up to `slots`, and completes everything it claimed.
 * Returns claims per class and per queue, and the largest wait per queue.
 */
async function simulate(o: {
  iterations: number
  slots: number
  inflow: (step: number) => { plain: number; queues: number[] }
}) {
  const state = createClaimState()
  const perQueue = new Map<string, number>()
  const maxWait = new Map<string, number>()
  let plain = 0
  let queued = 0
  for (let step = 0; step < o.iterations; step++) {
    const now = T(step)
    const work = o.inflow(step)
    for (let i = 0; i < work.plain; i++)
      await enqueue(testSchema.conn, testSchema.table, { task: "t", now })
    for (const q of work.queues)
      await enqueue(testSchema.conn, testSchema.table, { task: "t", queue: queueName(q), now })
    const claims = await claimCycle(
      testSchema.conn.query,
      { worker: "w", tasks: ["t"], slots: o.slots, now },
      undefined,
      state,
    )
    for (const c of claims) {
      if (c.job.queue) {
        queued++
        perQueue.set(c.job.queue, (perQueue.get(c.job.queue) ?? 0) + 1)
        maxWait.set(c.job.queue, Math.max(maxWait.get(c.job.queue) ?? 0, c.lag))
      } else plain++
      await complete(testSchema.db, c)
    }
  }
  return { plain, queued, perQueue, maxWait }
}

describe("claim cycle fairness under continuous inflow", () => {
  // The claim statements on a fresh table without statistics take seconds over the simulation.
  const timeout = 60_000

  test(
    "a permanent plain backlog does not starve queued jobs",
    async () => {
      // 3 plain jobs per step against 2 slots: the plain backlog only grows.
      const r = await simulate({
        iterations: 100,
        slots: 2,
        inflow: step => ({ plain: 3, queues: step % 2 ? [step % 4] : [] }),
      })
      expect(r.queued).toBeGreaterThanOrEqual(50)
      expect(r.plain).toBeGreaterThanOrEqual(80)
    },
    timeout,
  )

  test(
    "a permanent queued backlog does not starve plain jobs",
    async () => {
      const r = await simulate({
        iterations: 100,
        slots: 1,
        inflow: step => ({ plain: step % 2, queues: [0, 1, 2, 3] }),
      })
      expect(r.plain).toBeGreaterThanOrEqual(45)
    },
    timeout,
  )

  test(
    "early queues with a permanent backlog do not starve late queues",
    async () => {
      // 20 queues, every queue receives a job every step; 2 slots serve one job per queue every 10 steps at best.
      const r = await simulate({
        iterations: 200,
        slots: 2,
        inflow: () => ({ plain: 0, queues: Array.from({ length: 20 }, (_, i) => i) }),
      })
      const counts = Array.from({ length: 20 }, (_, i) => r.perQueue.get(queueName(i)) ?? 0)
      expect(Math.min(...counts)).toBeGreaterThanOrEqual(15)
      expect(Math.max(...counts) - Math.min(...counts)).toBeLessThanOrEqual(2)
    },
    timeout,
  )
})

describe("queue references", () => {
  test("U+001F in a queue name keeps the round-robin order", async () => {
    for (const queue of ["a\x1fb", "c"])
      for (let i = 0; i < 2; i++)
        await enqueue(testSchema.conn, testSchema.table, { task: "t", queue, now: T(i) })
    const state = createClaimState()
    const order: (string | null)[] = []
    for (let i = 0; i < 4; i++) {
      const claim = only(
        await claimCycle(
          testSchema.conn.query,
          { ...W("w"), slots: 1, now: T(5) },
          undefined,
          state,
        ),
      )
      order.push(claim.job.queue)
      await complete(testSchema.db, claim)
    }
    expect(order).toEqual(["a\x1fb", "c", "a\x1fb", "c"])
  })
})

describe("an interrupted claim cycle", () => {
  test("a connection lost in the queue phase keeps the claims of the plain phase", async () => {
    const plain = await enqueue(testSchema.conn, testSchema.table, { task: "t", now: T(0) })
    await enqueue(testSchema.conn, testSchema.table, { task: "t", queue: "q", now: T(0) })
    const worker = await testSchema.connect({ pauses: ["claim_queue"] })
    const resume = await pauseAt(testSchema.conn, "claim_queue")
    const received: Claim[] = []
    const cycle = claimCycle(worker.query, {
      ...W("w"),
      slots: 2,
      now: T(1),
      onClaim: claim => received.push(claim),
    })
    await waitForLock(testSchema.conn, worker.pid)
    await testSchema.conn.query`select pg_terminate_backend(${worker.pid}::int)`
    await expect(cycle).rejects.toBeInstanceOf(ConnectionError)
    await resume()
    expect(received.map(c => c.id)).toEqual([plain.id])
  })

  test("a cycle whose proceed check fails sends no further claim statement and keeps its claims", async () => {
    const plain = await enqueue(testSchema.conn, testSchema.table, { task: "t", now: T(0) })
    await enqueue(testSchema.conn, testSchema.table, { task: "t", queue: "q", now: T(0) })
    let statements = 0
    const counting: StatementExecutor = {
      execute: statement => {
        statements++
        return testSchema.conn.execute(statement)
      },
    }
    const claims = await claimCycle(testSchema.db.$queryOn(counting), {
      ...W("w"),
      slots: 2,
      now: T(1),
      // The peek and the claim of the jobs without a queue.
      proceed: () => statements < 2,
    })
    expect([claims.map(c => c.id), statements]).toEqual([[plain.id], 2])
  })
})

/** Planner settings that each plan turns off. */
const PLANS = [
  [],
  ["enable_nestloop"],
  ["enable_hashjoin", "enable_mergejoin"],
  ["enable_indexscan", "enable_indexonlyscan"],
  ["enable_indexscan", "enable_indexonlyscan", "enable_bitmapscan"],
  ["enable_seqscan"],
  ["enable_material", "enable_memoize"],
]

describe("advisory locks of claimQueued", () => {
  for (const busy of [0, 5, 50]) {
    for (const plan of PLANS) {
      test(`${busy} busy of 60 queues, plan [${plan.map(setting => `${setting} = off`).join(", ") || "default"}]: one lock held`, async () => {
        for (let i = 0; i < 60; i++)
          await enqueue(testSchema.conn, testSchema.table, {
            task: "t",
            queue: queueName(i),
            now: T(0),
          })
        await testSchema.conn.query`
          update ${schema.job} set state = 'active', claim_id = id, lease_until = ${T(3600)}
          where queue < ${queueName(busy)}`
        for (let i = 0; i < busy; i++)
          await enqueue(testSchema.conn, testSchema.table, {
            task: "t",
            queue: queueName(i),
            now: T(0),
          })
        await testSchema.conn.query`analyze ${schema.job}`
        const c = await testSchema.connect()
        for (const setting of plan) await c.query`select set_config(${setting}, 'off', false)`
        // An explicit transaction keeps xact locks until commit, which makes extra locks observable.
        await c.query`begin`
        const r = await claimQueued(c.query, { level: 0, worker: "w", tasks: ["t"], now: T(1) })
        const locks = await testSchema.conn.query`
          select count(*)::int from pg_locks where pid = ${c.pid} and locktype = 'advisory'`.get(
          t.integer,
        )
        await c.query`rollback`
        expect(r.kind).toBe("job")
        expect(locks).toBe(1)
      })
    }
  }
})
