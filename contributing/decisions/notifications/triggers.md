# Triggers send the notifications

Two row triggers of the job table send the notification of a job, by one function:

```sql
create trigger job_notify_insert after insert on job
  for each row when (new.state = 'pending') execute function notify_job();

create trigger job_notify_update after update of state, run_at, queue on job
  for each row
  when (new.state = 'pending' and (old.state <> 'pending' or new.run_at < old.run_at or new.queue is distinct from old.queue))
  execute function notify_job();
```

The rule holds for every writer of the table: the statements of the core, the SQL functions `enqueue`, `enqueue_items`, and `retry`, the transfer, a statement that a later version adds, and the producers of the previous version during a deploy.
One statement of the owner of the table turns the notifications on and off for all of them.

The design costs a call of the trigger function for each row that passes the condition: an enqueue of 40,000 jobs took 1.1 to 1.2 times as long with the triggers enabled.

Disabled, the triggers still cost each update of a job: PostgreSQL reads the old version of the row for an `AFTER UPDATE` row trigger before it checks whether the trigger is enabled ([source](https://github.com/postgres/postgres/blob/REL_18_7/src/backend/commands/trigger.c)), so an update of 5,000 rows of a table with one disabled `AFTER UPDATE` trigger made 5,000 more buffer accesses than without it.
Measured in a KVM virtual machine with 4 virtual CPUs of an Intel Core i7-7700 and 8 GB of memory, which PostgreSQL 18.7 and the benchmarks on Bun 1.4.4 shared, with the data directory on tmpfs and `fsync`, `synchronous_commit`, and `full_page_writes` off, each revision in a copy of its own rather than a container, with the notifications off:

- `src/worker/worker.bench.ts` at a concurrency of 32 completed 5.3% and 4.0% fewer jobs a second, by the medians of two comparisons of 15 alternating rounds, slower in 14 of the 15 rounds of each, than the revision before the triggers; the revision before the triggers with the two triggers added disabled lost as much, so the triggers rather than the runtime cost it.
- At a concurrency of 8, it completed 4.9% and 1.3% fewer.
- At a concurrency of 1, the two comparisons disagreed: 3.1% fewer and 0.3% more.
- Producers that each commit one enqueue at a time, 1, 16, and 48 of them, and `enqueueMany` of 1,000 and 40,000 jobs did not slow down.

## Alternatives

`pg_notify` in each statement that makes a job claimable sooner needs no trigger.
With the notifications off, an update of a job then reads no old row for a trigger; with them on, a statement of many rows sends its notification without a call for each of them.
About ten statements and three functions would each have to send it, a statement that forgets it would leave its jobs to the poll without a failing test of its own, and turning the notifications on or off would need a setting that each of them reads.

Statement triggers call the function once for a statement of many rows.
They would call it for every claim statement too, since a statement trigger has no condition on its rows, and need transition tables to tell an insert from a merge that changes nothing.
A row trigger with `WHEN` queues no event for a claim, and PostgreSQL folds the notifications of the rows of one transaction into one.

Triggers that `migrateJobs` creates when it turns the notifications on and drops when it turns them off leave the job table of an installation without notifications free of the read of the old row.
But `DROP TRIGGER` takes an `ACCESS EXCLUSIVE` lock of the table, which blocks also the reads of the workers while it waits and runs, and a migration that changes the triggers would have to handle their absence.
Reconsider it if the loss shows in the throughput of an application with the notifications off.
