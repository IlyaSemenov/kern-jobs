// Wakes of a claim loop by notifications: at once unless a cycle that a notification started has just claimed nothing, once at the end of the spacing after such a cycle, after the end of a running cycle, and none once another cycle or a stop takes them.

import { expect, test } from "bun:test"

import { monotonicNow } from "./loop"
import { createNotificationWake } from "./notifications"

/** Spacing of the tests in seconds, long enough to tell a wake at its end from a wake at once. */
const spacing = 0.1

/** Creates wakes that record the monotonic time of each wake of the loop. */
function createRecordedWake(o: { spacing?: number } = {}) {
  const wakes: number[] = []
  const wake = createNotificationWake({
    wake: () => wakes.push(monotonicNow()),
    spacing: o.spacing ?? spacing,
  })
  return { wake, wakes }
}

/** Resolves after the spacing of the tests has passed twice. */
const passSpacing = () => new Promise<void>(resolve => setTimeout(resolve, spacing * 2000))

type RecordedWake = ReturnType<typeof createRecordedWake>

/** Runs a claim cycle that another source than a notification started, such as the poll, and that claimed nothing. */
function runOtherCycle({ wake }: RecordedWake) {
  wake.startCycle()
  wake.endCycle(false)
}

/** Sends a notification that wakes the loop at once, runs the claim cycle that it started, which claimed nothing, and returns the monotonic time of its start. */
function runNotifiedCycle({ wake, wakes }: RecordedWake): number {
  const before = wakes.length
  wake.notify()
  expect(wakes.length).toBe(before + 1)
  const startedAt = monotonicNow()
  wake.startCycle()
  wake.endCycle(false)
  return startedAt
}

test("a notification wakes the loop at once before any cycle and after a cycle that claimed a job", () => {
  const { wake, wakes } = createRecordedWake()
  wake.notify()
  expect(wakes.length).toBe(1)
  wake.startCycle()
  wake.endCycle(true)
  wake.notify()
  expect(wakes.length).toBe(2)
})

test("after a cycle that another source started and that claimed nothing, a notification wakes the loop at once", () => {
  const recorded = createRecordedWake()
  runOtherCycle(recorded)
  recorded.wake.notify()
  expect(recorded.wakes.length).toBe(1)
})

test("after a cycle that a notification started and that claimed nothing, the notifications within the spacing wake the loop once, at its end", async () => {
  const recorded = createRecordedWake()
  const { wake, wakes } = recorded
  runOtherCycle(recorded)
  const startedAt = runNotifiedCycle(recorded)
  for (let i = 0; i < 20; i++) wake.notify()
  expect(wakes.length).toBe(1)
  await passSpacing()
  expect(wakes.length).toBe(2)
  // A timer may fire a millisecond early.
  expect(wakes[1]! - startedAt).toBeGreaterThanOrEqual(spacing * 1000 - 2)
  // The cycle of that wake claims nothing either, so the next notifications are spaced from its start.
  wake.startCycle()
  wake.endCycle(false)
  wake.notify()
  expect(wakes.length).toBe(2)
  await passSpacing()
  expect(wakes.length).toBe(3)
  // That spacing has passed, so the next notification wakes at once.
  wake.notify()
  expect(wakes.length).toBe(4)
})

test("a notification during a cycle waits for its end: it wakes the loop at once after a cycle that claimed a job or that another source started, and at the end of the spacing after one that a notification started and that claimed nothing", async () => {
  const { wake, wakes } = createRecordedWake()
  wake.startCycle()
  wake.notify()
  wake.notify()
  expect(wakes).toEqual([])
  wake.endCycle(false)
  expect(wakes.length).toBe(1)

  // The cycle of that wake, which a notification started.
  wake.startCycle()
  wake.notify()
  wake.endCycle(true)
  expect(wakes.length).toBe(2)

  const startedAt = monotonicNow()
  wake.startCycle()
  wake.notify()
  wake.endCycle(false)
  expect(wakes.length).toBe(2)
  await passSpacing()
  expect(wakes.length).toBe(3)
  expect(wakes[2]! - startedAt).toBeGreaterThanOrEqual(spacing * 1000 - 2)
})

test("a cycle without a notification during it sets no wake at its end", async () => {
  const recorded = createRecordedWake()
  runNotifiedCycle(recorded)
  await passSpacing()
  expect(recorded.wakes.length).toBe(1)
})

test("a cycle that another source starts serves the notifications that wait, so their wake is cancelled", async () => {
  const recorded = createRecordedWake()
  runNotifiedCycle(recorded)
  recorded.wake.notify()
  // Such as of a freed slot, before the end of the spacing.
  runOtherCycle(recorded)
  await passSpacing()
  expect(recorded.wakes.length).toBe(1)
})

test("a cycle that another source starts and that claims nothing keeps the spacing, and one that claims a job ends it", async () => {
  const recorded = createRecordedWake()
  const { wake, wakes } = recorded
  const startedAt = runNotifiedCycle(recorded)
  runOtherCycle(recorded)
  wake.notify()
  expect(wakes.length).toBe(1)
  await passSpacing()
  expect(wakes.length).toBe(2)
  expect(wakes[1]! - startedAt).toBeGreaterThanOrEqual(spacing * 1000 - 2)

  // The cycle of that wake starts a spacing, which a cycle that claims a job ends.
  wake.startCycle()
  wake.endCycle(false)
  wake.startCycle()
  wake.endCycle(true)
  wake.notify()
  expect(wakes.length).toBe(3)
})

test("stop cancels the wake that is set, and a later notification or end of a cycle sets none", async () => {
  const recorded = createRecordedWake()
  const { wake, wakes } = recorded
  runNotifiedCycle(recorded)
  wake.notify()
  wake.stop()
  wake.notify()
  wake.startCycle()
  wake.notify()
  wake.endCycle(true)
  await passSpacing()
  expect(wakes.length).toBe(1)
})

test("without a spacing, every notification outside a cycle wakes the loop at once", () => {
  const recorded = createRecordedWake({ spacing: 0 })
  runNotifiedCycle(recorded)
  recorded.wake.notify()
  recorded.wake.notify()
  expect(recorded.wakes.length).toBe(3)
})
