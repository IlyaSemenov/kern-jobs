# Untested environments

Environments in which kern-jobs should work but which no test covers:

- failover to a replica, and half-open connections;
- `statement_timeout`, `lock_timeout`, and `idle_in_transaction_session_timeout` of the connections of the application;
- PgBouncer in transaction mode;
- partitioned tables, as [placement of the job table](placement-of-the-job-table.md) would use them;
- producers on postgres.js 3, whose `unsafe` has the same shape as that of postgres.js 4;
- the producers and the workers of an earlier version on a schema that the current history migrated, as during a rolling deployment, which the first migration after 1.0 must cover ([Migrations](../contributing/architecture/migrations.md#accepted-limitations)).

Test each one, or tell users that kern-jobs does not support it.
