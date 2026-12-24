// Tasks of a shared package: each handler throws a different error of the copy of kern-jobs in `shared/node_modules`.

import { defineTask } from "kern-jobs"
import { BatchItemsError, RetryError, TerminalError } from "kern-jobs/worker"

/** Class that the application compares with its own to check that this package loaded a separate copy. */
export { TerminalError }

/** Task whose job fails for good. */
export const chargeCardTask = defineTask("payments.charge")

/** Task whose job retries after the delay of its error. */
export const syncAccountTask = defineTask("accounts.sync")

/** Batch task whose job keeps only its failed item. */
export const rebuildPagesTask = defineTask("pages.rebuild", { key: true }).withBatchPayload<string>(
  { maxItems: 5 },
)

/** Implementations of the tasks, which the application puts into its manifest. */
export const implementations = [
  chargeCardTask.implement(() => {
    throw new TerminalError("card declined")
  }),
  syncAccountTask.implement(() => {
    throw new RetryError("rate limited", { delay: 1000 })
  }),
  rebuildPagesTask.implement(() => {
    throw new BatchItemsError([[1, "timeout"]])
  }),
]
