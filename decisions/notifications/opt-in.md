# An installation turns the notifications on

The migration creates the notification triggers disabled, and an installation enables them by `notifications: true` of `migrateJobs`.
Until then, kern-jobs adds no `NOTIFY` to a transaction of the application, and the workers find jobs by their poll.

A transaction that sends a notification pays for it at its commit: PostgreSQL takes a lock there and holds it until the commit ends, so the commits that notify run one at a time across the cluster.
Measured in a KVM virtual machine with 4 virtual CPUs of an Intel Core i7-7700 and 8 GB of memory, which PostgreSQL 18.7 and the benchmark on Bun 1.4.4 shared, with the data directory on tmpfs and `fsync`, `synchronous_commit`, and `full_page_writes` off, 16 producers that each committed one enqueue at a time reached 0.63 of the commits a second with the triggers enabled, 3,500 against 5,600, and one producer the same either way; an enqueue of 40,000 jobs took 1.1 to 1.2 times as long, and one of 1,000 jobs the same within the noise.
With `fsync` on and a disk, the flush of the log falls under that lock, so concurrent producers no longer share it: in the same virtual machine with the data directory on its virtual disk and the default settings of PostgreSQL, 16 producers reached 0.13 of the commits a second, 200 to 210 against 1,500 to 1,650, about as many as one producer, which committed 150 to 175 a second either way; an enqueue of 40,000 jobs took 1.0 to 1.15 times as long, and one of 1,000 jobs 1.1 to 1.15 times.
Such a transaction also cannot be prepared for a two-phase commit, and a session that listens inside a long transaction lets the queue of notifications fill, which fails the commits that notify.

In return, an idle worker starts a job that commits without waiting for its poll: the median delay from the answer to the commit at the producer to the start of the handler was 10 ms against 525 ms with a poll interval of 1 second, and 55 ms with one of 0.1 seconds, which costs ten times the claim statements of an idle worker.

## Alternatives

Notifications on in every installation need no setting, and every application gets the short delay.
But every installation would pay the costs above at the migration, in the transactions of its application, also one whose jobs can wait a second, and an application that prepares its transactions would fail at its first enqueue.
Graphile Worker sends a notification from its function that adds jobs in every installation.

Notifications of a task or a queue let an application pay only for the jobs that need the delay.
A trigger cannot tell them without reading a setting for each row, and a statement of the core that sends them leaves out the other writers of the table.
pg-boss sends them for the queues that set `notify`, in an instance that has `useListenNotify`.
