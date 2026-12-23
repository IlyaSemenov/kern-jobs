// Records an enqueue and runs a handler through `kern-jobs/testing` in a project that has neither the dependencies of kern-jobs nor a client library, and prints the outcome as JSON.

import { defineTask } from "kern-jobs"
import { createTestJobs, runJob } from "kern-jobs/testing"

const indexProductTask = defineTask("search.indexProduct").withPayload<{ productId: string }>()
const testJobs = createTestJobs()
await testJobs.enqueue(indexProductTask, { productId: "1" })
const handled = await runJob(
  indexProductTask.implement(({ productId }) => productId),
  { productId: "1" },
)
console.log(JSON.stringify({ payloads: testJobs.calls.map(call => call.payload), handled }))
