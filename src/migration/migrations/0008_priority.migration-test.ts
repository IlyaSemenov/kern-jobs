// Change of data by 0008_priority: the failure jobs that wait since before it.

import { expect } from "bun:test"

import { defineMigrationTest } from "kern-migrations/testing"
import * as t from "kern-orm/db/types"

/** `JobFailure` without the priority of its failed job, as versions before the migration recorded it. */
const failure = { id: "1", reason: "handler-error", job: { id: "1", task: "t", attempt: 1 } }

export default defineMigrationTest(
  "adds the priority 0 of the failed job to the payloads of failure jobs, and only to them",
  {
    setup: async database => {
      await database.query`
        insert into job (task, payload, max_attempts, run_at, window_started_at, created_at)
        values ('t:failure', ${JSON.stringify(failure)}::jsonb, 1, now(), now(), now()),
               ('t', ${JSON.stringify(failure)}::jsonb, 1, now(), now(), now())`
    },
    assertUp: async database => {
      const payloads = await database.query`select task, payload from job order by task`.select({
        task: t.text,
        payload: t.jsonb,
      })
      expect(payloads).toEqual([
        { task: "t", payload: failure },
        { task: "t:failure", payload: { ...failure, job: { ...failure.job, priority: 0 } } },
      ])
    },
  },
)
