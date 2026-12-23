# Unmeasured loads

Loads whose cost is not known, to measure before giving users guidance on them:

- Many deferred pending jobs, such as 10,000 due in a day: whether they slow the claim of ready ones.
- A table without statistics, such as before its first `ANALYZE`: the claim cycles of 200 steps of 20 queues with a growing backlog took about 10 times as long as after an `ANALYZE` on PostgreSQL 15; examine their plans.
- A pool smaller than the concurrency of the worker, when settlements wait for connections: the throughput.
- A run of several hours under load.
- Notifications on a disk with a fast flush, which raises the rate that the commits that notify share: the [cost to producers](../contributing/architecture/notifications.md#costs) is measured only on one virtual machine and one version of PostgreSQL, whose virtual disk commits about 150 times a second from one connection.
