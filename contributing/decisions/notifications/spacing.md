# Notifications are spaced after a notification that finds no job

A claim cycle that a notification started and that claimed nothing starts a spacing of 50 ms from its start.
A cycle that another source started and that claimed nothing keeps the spacing as it is, and a cycle that claimed a job ends it.
While a spacing lasts, a notification starts no cycle at once: one cycle starts at its end for all the notifications until then.
A freed slot, a subscription that takes effect, a recovered heartbeat, and the poll interval start a cycle whatever the spacing.

Every listening worker gets every notification of its installation: of a job of a task that it does not implement, of a job that is due later, such as a retry in its backoff, and of a job that another worker claims.
Each costs an idle worker a cycle that claims nothing, whose peek is the statement that it plans and runs.

The measurement ran in a KVM virtual machine with 4 virtual CPUs of an Intel Core i7-7700 and 8 GB of memory, which PostgreSQL 18.7 and the benchmark on Bun 1.4.4 shared, with the data directory on tmpfs and `fsync`, `synchronous_commit`, and `full_page_writes` off.
It had idle workers of one task and a stream of 120 to 190 jobs a second of another task, due in an hour, and took the claim cycles a second of each worker under the stream alone, none of which claims, and the median delay from the commit of a due job of the workers, enqueued among the stream at the same times for every spacing, to the start of its handler:

| Spacing | Cycles a second, 1 worker | Delay, 1 worker | Cycles a second, each of 16 workers | Delay, 16 workers |
| ------- | ------------------------- | --------------- | ----------------------------------- | ----------------- |
| None    | 189                       | 3 ms            | 127                                 | 5 ms              |
| 10 ms   | 103                       | 7 ms            | 100                                 | 4 ms              |
| 25 ms   | 41                        | 12 ms           | 40                                  | 2 ms              |
| 50 ms   | 20                        | 26 ms           | 20                                  | 5 ms              |
| 100 ms  | 10                        | 63 ms           | 10                                  | 18 ms             |

Without notifications, at a poll interval of 1 second, a worker ran 1 cycle a second there, and the median delay was about 500 ms.
Each delay is the median of 20 jobs, and spans the delivery of the notification, the wait for the cycle, its statements, and the start of the handler.

Without a spacing, an idle worker runs a cycle for every notification, so the cycles of the idle workers grow with the enqueues of the whole installation times the number of workers: 16 workers ran about 2,000 cycles a second, and the producer of the stream enqueued about a quarter fewer jobs than with a spacing.
While no cycle claims, the spacing bounds the cycles that notifications start to one per spacing, about 20 a second at 50 ms, beside those of the other sources, such as the poll.

The design gives up the shortest delay of a job that commits within the spacing of a cycle of a notification that claimed nothing: it waits up to the rest of the spacing, about half of it on average for one idle worker, and less with several, whose spacings end at different times.
A worker that claims jobs is not spaced, so a busy worker pays nothing, and neither does the first job after a quiet time, whatever cycles the poll ran meanwhile.

## Alternatives

A spacing after every cycle that claimed nothing, whatever started it, needs no record of what started a cycle.
But the poll of an idle worker then delays the only job of a quiet installation by up to the spacing whenever its notification follows a poll within it, which no stream of notifications justifies.

A cycle of another source that ends the spacing, also when it claims nothing, is as simple, but lets the notifications start a cycle after every poll, so a worker with a poll interval near the spacing would run several times the cycles of the bound.

No spacing starts every job after one peek, at the cost above, which the producers of other tasks decide.

A longer spacing, such as 100 ms, halves the cycles again and doubles the delay under a stream; a shorter one, such as 10 ms, hardly bounds the cycles at that rate.

Waking only the workers of the task of a job would need the task in the payload, and payloads that differ do not fold within a transaction, so a transaction would send a notification for each of its tasks rather than one, and a worker would still wake for a job of its task that another worker claims.
Graphile Worker puts the count of the jobs in the payload and wakes as many of the idle workers of a pool.
