// The notification triggers of the job table: `job_notify_insert` and `job_notify_update` send a notification on the channel `kern_jobs`, with the schema of the table as its payload, when a write makes a job claimable sooner.
// The migration disables both in its transaction, so that no write fires them until `migrateJobs` enables them for an installation.

import {
  changeTriggerModes,
  createFunction,
  createTrigger,
  defineFunction,
  defineMigration,
  defineTrigger,
} from "kern-migrations"

/**
 * Definition of the trigger function `notify_job`, which sends the notification of a job.
 * It names no object of the schema: the payload is the schema of the table of the trigger, which follows a rename of the schema.
 */
export const notifyJob = defineFunction(
  "notify_job",
  {},
  `returns trigger language plpgsql set search_path = pg_catalog, pg_temp as $$
begin
  perform pg_notify('kern_jobs', TG_TABLE_SCHEMA);
  return null;
end
$$`,
)

/** Definition of the trigger of a pending job that an insert adds. */
export const jobNotifyInsert = defineTrigger("job", "job_notify_insert", {
  timing: "after",
  events: ["insert"],
  forEach: "row",
  when: "new.state = 'pending'",
  function: notifyJob.name,
})

/**
 * Definition of the trigger of a pending job that an update returns to pending, moves to an earlier run time, or moves to another queue.
 * It lists the columns of its condition, so that a statement that sets none of them, such as a heartbeat, queues no event, and its condition is false for a claim, which leaves the job active.
 */
export const jobNotifyUpdate = defineTrigger("job", "job_notify_update", {
  timing: "after",
  events: [{ update: ["state", "run_at", "queue"] }],
  forEach: "row",
  when: "new.state = 'pending' and (old.state <> 'pending' or new.run_at < old.run_at or new.queue is distinct from old.queue)",
  function: notifyJob.name,
})

export default defineMigration([
  createFunction(notifyJob),
  createTrigger(jobNotifyInsert),
  createTrigger(jobNotifyUpdate),
  changeTriggerModes("job", {
    job_notify_insert: ["enabled", "disabled"],
    job_notify_update: ["enabled", "disabled"],
  }),
])
