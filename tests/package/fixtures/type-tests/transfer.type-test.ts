import { describe, expectTypeOf, test } from "bun:test"

import type { MigrationTarget } from "kern-jobs/migrations"
import type {
  GraphileWorkerJob,
  GraphileWorkerTransferReport,
  TransferGraphileWorkerJobsOptions,
} from "kern-jobs/transfer/graphile-worker"
import type { Driver } from "kern-jobs/worker"

import { mapLegacyJob, transfer, transferJobs } from "../declarations/transfer.js"

describe("declarations of a transfer", () => {
  test("keep the types of the transfer", () => {
    expectTypeOf(transferJobs).toEqualTypeOf<
      (driver: Driver) => Promise<GraphileWorkerTransferReport>
    >()
    expectTypeOf(transfer).parameters.toEqualTypeOf<
      [MigrationTarget, TransferGraphileWorkerJobsOptions]
    >()
    expectTypeOf(mapLegacyJob).parameter(0).toEqualTypeOf<GraphileWorkerJob>()
  })
})
