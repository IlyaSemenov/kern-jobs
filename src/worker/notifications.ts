// Notifications of a worker: the channel that it listens to, and the wakes of its claim loop by the notifications of its installation, spaced after a claim cycle that a notification started and that claimed nothing.

import { monotonicNow } from "./loop"

/** Channel of the notifications of the jobs of every installation of a database, as the trigger function `notify_job` names it; the payload of a notification is the PostgreSQL schema of its job table. */
export const notificationChannel = "kern_jobs"

/** Options of `createNotificationWake`. */
export interface NotificationWakeOptions {
  /** Starts a claim cycle at once, after the running one if any. */
  wake(): void
  /** Seconds from the start of a claim cycle that a notification started and that claimed nothing, before which a notification starts no other cycle. */
  spacing: number
}

/** Wakes of a claim loop by notifications, which `createNotificationWake` creates. */
export interface NotificationWake {
  /** Takes a notification of the installation of the worker. */
  notify(): void
  /** Tells that a claim cycle starts, whatever started it: its first statement reads what the notifications before it committed, so it serves them. */
  startCycle(): void
  /** Tells that the claim cycle ended, and whether it claimed a job. */
  endCycle(claimed: boolean): void
  /** Cancels the wake that is set, and sets no other. */
  stop(): void
}

/**
 * Creates the wakes of a claim loop by the notifications of its installation.
 * A notification starts a claim cycle at once, unless a spacing lasts: then one wake is set for its end, and the notifications until then add none.
 * A cycle that a notification started and that claimed nothing starts a spacing, which lasts the given time from the start of that cycle; a cycle that another source started, such as the poll, and that claimed nothing keeps the spacing as it is; a cycle that claimed a job ends it.
 * Every listening worker gets every notification, also of a job of a task that it does not implement, of a job that is due later, and of a job that another worker claims, so without the spacing, an idle worker would run a cycle that claims nothing for each of them.
 * A notification that arrives while a cycle runs waits for its end, since only then the worker knows whether it claimed a job, and is not dropped, since its job may have committed after the snapshot of the statements of the cycle.
 */
export function createNotificationWake(o: NotificationWakeOptions): NotificationWake {
  let running = false
  // A notification arrived during the running cycle.
  let notified = false
  let startedAt = 0
  // The loop was woken for a notification, and its cycle has not started yet.
  let requested = false
  // A notification started the running or the latest cycle.
  let byNotification = false
  // Monotonic time before which a notification starts no cycle.
  let spacedUntil = 0
  let timer: ReturnType<typeof setTimeout> | undefined
  let stopped = false

  /** Wakes the loop at once, or at the end of the spacing by one timer. */
  function wake() {
    if (stopped || timer !== undefined) return
    const wait = spacedUntil - monotonicNow()
    if (wait <= 0) return request()
    timer = setTimeout(() => {
      timer = undefined
      request()
    }, wait)
  }

  function request() {
    requested = true
    o.wake()
  }

  function cancel() {
    clearTimeout(timer)
    timer = undefined
  }

  return {
    notify() {
      if (running) notified = true
      else wake()
    },
    startCycle() {
      running = true
      notified = false
      startedAt = monotonicNow()
      byNotification = requested
      requested = false
      cancel()
    },
    endCycle(claimed) {
      running = false
      // A cycle of another source that claimed nothing keeps the spacing as it is.
      if (claimed) spacedUntil = 0
      else if (byNotification) spacedUntil = startedAt + o.spacing * 1000
      if (notified) wake()
    },
    stop() {
      stopped = true
      cancel()
    },
  }
}
