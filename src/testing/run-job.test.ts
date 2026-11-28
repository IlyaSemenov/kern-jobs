// Runs of a handler in a test: the metadata of its job, its scope, its payload through JSON, its signal, its outcome, and its run through runHandler.

import { describe, expect, mock, test } from "bun:test"

import { BatchItemsError } from "../task/errors"
import type { JobFailure } from "../task/failure"
import type { RunHandlerContext } from "../task/run-handler"
import { defineTask, type HandlerContext } from "../task/task"

import { runJob } from "./run-job"

describe("job", () => {
  test("gives the key, the queue, maxAttempts, and the priority of the options of the task for the payload, the first attempt, and the id 1", async () => {
    const handler = mock((_payload: { id: number }, _context: HandlerContext) => {})
    const task = defineTask("t", { queue: "q", maxAttempts: 3, priority: 2 })
      .withPayload<{ id: number }>()
      .withKey(payload => `k:${payload.id}`)
    await runJob(task.implement(handler), { id: 7 })
    expect(handler.mock.calls[0]![1].job).toEqual({
      id: "1",
      scope: null,
      attempt: 1,
      maxAttempts: 3,
      priority: 2,
      key: "k:7",
      queue: "q",
    })
  })

  test("runs the onFailure of an implementation as the handler of its failure implementation, with the metadata of a failure job and the scope of a scoped task", async () => {
    const onFailure = mock((_failure: JobFailure<{ id: number }>, _context: HandlerContext) => {})
    const task = defineTask("t", { queue: "q", maxAttempts: 3, scoped: true })
      .withPayload<{ id: number }>()
      .withKey(payload => `k:${payload.id}`)
    const failure: JobFailure<{ id: number }> = {
      id: "5",
      reason: "handler-error",
      error: { message: "boom" },
      failedAt: "2030-01-01T00:00:00.000Z",
      job: {
        id: "4",
        task: "t",
        scope: "acme",
        attempt: 3,
        maxAttempts: 3,
        priority: 0,
        key: "k:7",
        queue: "q",
      },
      payload: { id: 7 },
    }
    await runJob(task.implement(() => {}, { onFailure }).failure, failure, {
      job: { scope: "acme" },
    })
    expect(onFailure.mock.calls[0]![0]).toEqual(failure)
    // A failure job takes neither the options of the task nor its key and queue.
    expect(onFailure.mock.calls[0]![1].job).toEqual({
      id: "1",
      scope: "acme",
      attempt: 1,
      maxAttempts: 25,
      priority: 0,
      key: null,
      queue: null,
    })
  })

  test("gives 25 attempts, priority 0, no key, and no queue for a task without options", async () => {
    const handler = mock((_payload: void, _context: HandlerContext) => {})
    await runJob(defineTask("t").implement(handler))
    expect(handler.mock.calls[0]![1].job).toMatchObject({
      maxAttempts: 25,
      priority: 0,
      key: null,
      queue: null,
    })
  })

  test("replaces the metadata by options.job, and keeps a default for a field given as undefined", async () => {
    const handler = mock((_payload: void, _context: HandlerContext) => {})
    await runJob(defineTask("t", { key: "k", queue: "q" }).implement(handler), undefined, {
      job: { id: "9", attempt: 3, maxAttempts: 3, priority: -1, key: null, queue: undefined },
    })
    expect(handler.mock.calls[0]![1].job).toEqual({
      id: "9",
      scope: null,
      attempt: 3,
      maxAttempts: 3,
      priority: -1,
      key: null,
      queue: "q",
    })
  })

  test("gives a batch task the key of options.job, which its enqueue would take, and rejects it without one, also with a key of its own and a key of null", async () => {
    const handler = mock((_payload: number[], _context: HandlerContext) => {})
    const implementation = defineTask("t")
      .withBatchPayload<number>({ maxItems: 3 })
      .implement(handler)
    await runJob(implementation, [1], { job: { key: "p" } })
    expect(handler.mock.calls[0]![1].job).toMatchObject({ key: "p" })
    const keyed = defineTask("t", { key: true }).withBatchPayload<number>({ maxItems: 3 })
    for (const run of [
      () => runJob(implementation, [1]),
      () => runJob(keyed.implement(handler), [1], { job: { key: null } }),
    ]) {
      await expect(run()).rejects.toThrow(
        new TypeError("Batch task t requires a key, such as key: true or withKey"),
      )
    }
    expect(handler).toHaveBeenCalledTimes(1)
  })

  test("gives a batch task with withKey the key of options.job without calling withKey, or else the key of its items", async () => {
    const handler = mock((_payload: string[], _context: HandlerContext) => {})
    const implementation = defineTask("t")
      .withBatchPayload<string>({ maxItems: 3 })
      .withKey(item => `k:${item}`)
      .implement(handler)
    await runJob(implementation, ["a", "a"])
    await runJob(implementation, ["a", "b"], { job: { key: "other" } })
    expect(handler.mock.calls.map(([, context]) => context.job.key)).toEqual(["k:a", "other"])
    await expect(runJob(implementation, ["a", "b"])).rejects.toThrow(TypeError)
  })

  test("reads each field of options and options.job once, also of a getter of a class", async () => {
    const handler = mock((_payload: void, _context: HandlerContext) => {})
    const reads: string[] = []
    const controller = new AbortController()
    class Job {
      get scope() {
        reads.push("scope")
        return `s${reads.filter(field => field === "scope").length}`
      }
      get attempt() {
        reads.push("attempt")
        return 2
      }
      get key() {
        reads.push("key")
        return "k"
      }
      get queue() {
        reads.push("queue")
        return "q"
      }
    }
    class Options {
      job = new Job()
      get signal() {
        reads.push("signal")
        return controller.signal
      }
    }
    await runJob(defineTask("t").implement(handler), undefined, new Options())
    expect(reads.toSorted()).toEqual(["attempt", "key", "queue", "scope", "signal"])
    expect(handler.mock.calls[0]![1].job).toMatchObject({
      scope: "s1",
      attempt: 2,
      key: "k",
      queue: "q",
    })
    expect(handler.mock.calls[0]![1].signal).toBe(controller.signal)
  })

  test("checks the scope before it reads the other fields of options.job", async () => {
    const handler = mock(() => {})
    const getKey = mock(() => "k")
    const job = {
      scope: "",
      get key() {
        return getKey()
      },
    }
    await expect(runJob(defineTask("t").implement(handler), undefined, { job })).rejects.toThrow(
      RangeError,
    )
    expect(getKey).not.toHaveBeenCalled()
    expect(handler).not.toHaveBeenCalled()
  })

  test("rejects with the errors of an enqueue for invalid options of the task, before it reads the other fields of options.job and runs the handler", async () => {
    const handler = mock(() => {})
    const getQueue = mock(() => "q")
    const task = defineTask("t")
      .withPayload<number>()
      .withOptions(() => ({ delay: -1 }))
    const job = {
      get queue() {
        return getQueue()
      },
    }
    await expect(runJob(task.implement(handler), 1, { job })).rejects.toThrow(RangeError)
    expect(getQueue).not.toHaveBeenCalled()
    expect(handler).not.toHaveBeenCalled()
  })
})

describe("job.id", () => {
  test("rejects an id that no job of the table can have with RangeError, and one that is not a string with TypeError, before it runs the handler", async () => {
    const handler = mock(() => {})
    const implementation = defineTask("t").implement(handler)
    for (const id of ["", "job-1", "0", "01", " 1", "0x10", "9223372036854775808"]) {
      await expect(runJob(implementation, undefined, { job: { id } })).rejects.toThrow(
        new RangeError(
          `job.id must be a decimal integer from 1 to 9223372036854775807, got "${id}"`,
        ),
      )
    }
    await expect(runJob(implementation, undefined, { job: { id: 1 as never } })).rejects.toThrow(
      TypeError,
    )
    expect(handler).not.toHaveBeenCalled()
    await runJob(implementation, undefined, { job: { id: "9223372036854775807" } })
    expect(handler).toHaveBeenCalledTimes(1)
  })
})

describe("scope", () => {
  const scopedTask = defineTask("t", { scoped: true })

  test("gives the scope of options.job to the job of a scoped task", async () => {
    const handler = mock((_payload: void, _context: HandlerContext<string>) => {})
    await runJob(scopedTask.implement(handler), undefined, { job: { scope: "a" } })
    expect(handler.mock.calls[0]![1].job.scope).toBe("a")
  })

  test("rejects a scoped task without a scope or with null with TypeError, and an empty scope with RangeError, before it runs the handler", async () => {
    const handler = mock(() => {})
    const implementation = scopedTask.implement(handler)
    await expect(runJob(implementation, undefined, {} as never)).rejects.toThrow(TypeError)
    await expect(
      runJob(implementation, undefined, { job: { scope: null } } as never),
    ).rejects.toThrow(TypeError)
    await expect(runJob(implementation, undefined, { job: { scope: "" } })).rejects.toThrow(
      RangeError,
    )
    expect(handler).not.toHaveBeenCalled()
  })

  test("gives a task that is not scoped null or the scope of options.job", async () => {
    const handler = mock((_payload: void, _context: HandlerContext) => {})
    const implementation = defineTask("t").implement(handler)
    await runJob(implementation, undefined, { job: { scope: null } })
    await runJob(implementation, undefined, { job: { scope: "a" } })
    expect(handler.mock.calls.map(([, context]) => context.job.scope)).toEqual([null, "a"])
    await expect(runJob(implementation, undefined, { job: { scope: "" } })).rejects.toThrow(
      RangeError,
    )
  })
})

describe("payload", () => {
  test("gives the handler the payload as a worker reads it from the table, through JSON", async () => {
    const handler = mock((_payload: unknown) => {})
    const implementation = defineTask("t").withPayload<unknown>().implement(handler)
    const date = new Date("2030-01-01T00:00:00Z")
    await runJob(implementation, { at: date, skipped: undefined })
    await runJob(implementation, undefined)
    await runJob(implementation, null)
    await runJob(implementation, { toJSON: () => undefined })
    expect(handler.mock.calls.map(([payload]) => payload)).toEqual([
      { at: "2030-01-01T00:00:00.000Z" },
      undefined,
      null,
      undefined,
    ])
  })

  test("rejects with the TypeError of JSON for a payload that an enqueue cannot serialize", async () => {
    const handler = mock(() => {})
    await expect(
      runJob(defineTask("t").withPayload<bigint>().implement(handler), 1n),
    ).rejects.toThrow(TypeError)
    expect(handler).not.toHaveBeenCalled()
  })
})

describe("outcome", () => {
  test("resolves to what the handler returns, and rejects with what it throws", async () => {
    const task = defineTask("t").withPayload<number>()
    expect(
      await runJob(
        task.implement(async payload => payload * 2),
        2,
      ),
    ).toBe(4)
    const error = new Error("handler")
    await expect(
      runJob(
        task.implement(() => {
          throw error
        }),
        1,
      ),
    ).rejects.toBe(error)
  })

  test("rejects with the BatchItemsError of a batch handler as it is, with the indexes that the handler reports", async () => {
    const task = defineTask("t", { key: true }).withBatchPayload<string>({ maxItems: 10 })
    const items = ["a", "b", "c"]
    const error = await runJob(
      task.implement(batch => {
        throw new BatchItemsError([[batch.indexOf("c"), "c failed"]])
      }),
      items,
    ).catch((e: unknown) => e)
    expect(error).toBeInstanceOf(BatchItemsError)
    const { indexes } = error as BatchItemsError
    expect(items.filter((_, i) => indexes.includes(i))).toEqual(["c"])
  })

  test("gives the handler the signal of options, or one that never aborts", async () => {
    const handler = mock((_payload: void, _context: HandlerContext) => {})
    const implementation = defineTask("t").implement(handler)
    const controller = new AbortController()
    await runJob(implementation, undefined, { signal: controller.signal })
    await runJob(implementation)
    expect(handler.mock.calls[0]![1].signal).toBe(controller.signal)
    expect(handler.mock.calls[1]![1].signal.aborted).toBe(false)
  })
})

describe("runHandler", () => {
  test("runs the handler through runHandler with the context of a worker: the task, the payload through JSON, the metadata, and the signal", async () => {
    const handler = mock((_payload: { at: Date }, _context: HandlerContext<string>) => "done")
    const contexts: RunHandlerContext[] = []
    const controller = new AbortController()
    const implementation = defineTask("t", { scoped: true, queue: "q" })
      .withPayload<{ at: Date }>()
      .implement(handler)
    const result = await runJob(
      implementation,
      { at: new Date("2030-01-01T00:00:00.000Z") },
      {
        job: { scope: "a" },
        signal: controller.signal,
        runHandler: async (context, run) => {
          contexts.push(context)
          return [await run()]
        },
      },
    )
    expect(result).toEqual(["done"])
    expect(contexts).toEqual([
      {
        task: "t",
        payload: { at: "2030-01-01T00:00:00.000Z" },
        job: {
          id: "1",
          scope: "a",
          attempt: 1,
          maxAttempts: 25,
          priority: 0,
          key: null,
          queue: "q",
        },
        signal: controller.signal,
      },
    ])
    const [payload, context] = handler.mock.calls[0]!
    expect(payload).toBe(contexts[0]!.payload as never)
    expect(context as HandlerContext).toEqual({ job: contexts[0]!.job, signal: controller.signal })
  })

  test("resolves to what runHandler resolves to without running the handler when it does not call run", async () => {
    const handler = mock(() => "done")
    expect(
      await runJob(defineTask("t").implement(handler), undefined, { runHandler: () => "skipped" }),
    ).toBe("skipped")
    expect(handler).not.toHaveBeenCalled()
  })

  test("rejects with what runHandler throws, and with what the handler throws through run", async () => {
    const handlerError = new Error("handler")
    const runHandlerError = new Error("runHandler")
    const implementation = defineTask("t").implement(() => {
      throw handlerError
    })
    await expect(
      runJob(implementation, undefined, {
        runHandler: () => {
          throw runHandlerError
        },
      }),
    ).rejects.toBe(runHandlerError)
    await expect(
      runJob(implementation, undefined, { runHandler: (_context, run) => run() }),
    ).rejects.toBe(handlerError)
  })

  test("gives runHandler the name of the failure task for a failure implementation", async () => {
    const runHandler = mock((_context: RunHandlerContext, run: () => Promise<unknown>) => run())
    const implementation = defineTask("t").implement(() => {}, { onFailure: () => {} })
    const failure: JobFailure<void> = {
      id: "1",
      reason: "handler-error",
      error: { message: "boom" },
      failedAt: "2030-01-01T00:00:00.000Z",
      job: {
        id: "1",
        task: "t",
        scope: null,
        attempt: 3,
        maxAttempts: 3,
        priority: 0,
        key: null,
        queue: null,
      },
      payload: undefined,
    }
    await runJob(implementation.failure, failure, { runHandler })
    expect(runHandler.mock.calls[0]![0].task).toBe("t:failure")
  })
})
