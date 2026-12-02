// Test helper of the notifications of jobs: counts the notifications that the writes of a test sent for its schema.

import { queryOn } from "kern-orm/db"
import { createSubscriptionRecorder } from "kern-orm/testing"

import { notificationChannel } from "../worker/notifications"

import type { TestSchema } from "./database"

/** Notifications of the jobs of a test schema, which `recordNotifications` records. */
export interface NotificationRecord {
  /**
   * Resolves to the number of notifications of the schema whose transactions committed since the previous call, or since the start for the first one.
   * It sends a notification of its own and waits for it, since PostgreSQL delivers notifications in the order of their commits, so every earlier one has arrived by then: a count of zero tells that the writes sent none.
   */
  count(): Promise<number>
  /** Ends the subscription. */
  close(): void
}

/** Subscribes to the channel of kern-jobs through the driver of a test schema, and resolves once the subscription listens. */
export async function recordNotifications(testSchema: TestSchema): Promise<NotificationRecord> {
  const recorder = createSubscriptionRecorder()
  const subscription = testSchema.driver.listen(notificationChannel, recorder.handlers)
  await recorder.listening()
  let counted = 0
  let markers = 0
  return {
    async count() {
      const marker = `marker ${++markers} of ${testSchema.name}`
      await queryOn(testSchema.conn)`select pg_notify(${notificationChannel}, ${marker})`
      await recorder.payload(marker)
      const end = recorder.payloads.indexOf(marker)
      const count = recorder.payloads
        .slice(counted, end)
        .filter(payload => payload === testSchema.name).length
      counted = end + 1
      return count
    },
    close: () => subscription.close(),
  }
}
