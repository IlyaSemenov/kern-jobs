// The view `job_priority_summary`: a public summary of the pending and active jobs of each priority, across every task and scope.
// Its columns and its grouping are a public contract: a later migration changes the view by `replaceView`, which keeps its grants, and only appends columns.

import { createView, defineMigration, defineView } from "kern-migrations"

/**
 * Definition of the view `job_priority_summary`.
 * `due`, `oldest_due_seconds`, and `running` take the conditions, types, and units of the columns of the same names of `job_summary`.
 * Failed jobs do not take part, since their priority no longer orders a claim.
 */
export const jobPrioritySummary = defineView(
  "job_priority_summary",
  `
select
  priority,
  count(*) filter (where state = 'pending' and run_at <= statement_timestamp()) as due,
  extract(epoch from statement_timestamp() - min(run_at) filter (
    where state = 'pending' and run_at <= statement_timestamp()
  ))::float8 as oldest_due_seconds,
  count(*) filter (where state = 'active') as running
from job
where state in ('pending', 'active')
group by priority
`,
)

export default defineMigration(createView(jobPrioritySummary))
