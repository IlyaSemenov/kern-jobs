# Notifications off for one transaction

Turning the [notifications](../contributing/architecture/notifications.md) off for one transaction of an installation that has them on, such as a bulk load, or a transaction that is prepared for a two-phase commit, which PostgreSQL rejects after `NOTIFY`.

## Preliminary decisions

- The poll of the workers finds the jobs of such a transaction.
- `SET LOCAL session_replication_role = replica` is no answer: it needs a superuser or a granted setting, leaves a trigger that the owner set to `ALWAYS` firing, and also turns off the triggers and the foreign keys of the application in the transaction.

## Open questions

- How a trigger tells such a transaction: a setting of the transaction that the condition of the trigger reads, such as `current_setting('kern_jobs.notify', true)`, which costs every row of every write a read of a setting, or an option of the jobs API that a statement of the core passes, which leaves out the SQL functions and other writers.
