// The index `job_pending_task_idx` serves the read of the next run time of the tasks of a worker.

import { createIndex, defineMigration } from "kern-migrations"

export default defineMigration(
  createIndex("job", ["task", "run_at"], {
    name: "job_pending_task_idx",
    where: "state = 'pending'",
    concurrently: true,
  }),
)
