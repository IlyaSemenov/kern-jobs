// The index `job_scope_idx` serves reads of one scope across all job states.

import { createIndex, defineMigration } from "kern-migrations"

export default defineMigration(createIndex("job", ["scope"], { concurrently: true }))
