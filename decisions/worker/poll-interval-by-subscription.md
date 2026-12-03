# The default poll interval follows the subscription

A worker started without `pollInterval` checks every 30 seconds while its subscription to notifications is in effect, and every second otherwise.
While it listens, a round whose cycle found ready jobs of its tasks and ended with free slots, or whose claim statements failed, still sleeps at most a second.

An idle worker without ready jobs sends two statements a cycle, the peek and the read of the next run time, so one that listens sends 2 statements every 30 seconds instead of 2 a second, a thirtieth of them.
Notifications wake it when a job commits, and the read of the next run time when a job that it has read becomes due, so the poll is left with what neither announces: a job enqueued while the listening connection is lost, a job whose claim another worker or a producer holds back, and a job due later behind 50 run times of other tasks.

The design gives up three things:

- A job enqueued while the listening connection is broken but the driver has not yet reported it, such as after the server or the network dropped it without closing it, waits up to 30 seconds instead of up to a second, since the worker polls every second only from the error of the driver.
- A job due later behind 50 run times of other tasks of its priority and class, due before it or at the same time, waits up to 30 seconds after its run time instead of up to a second, since the read of the next run time does not take it.
- A worker that listens and has found a due job that it cannot claim, such as behind the active job of a queue, checks every second until it claims it, as without notifications.
  The peek tells neither which ready jobs a cycle could not claim nor whether it claimed them all, so a cycle that claimed every ready job of its levels with slots left also checks again a second later, once.

## Alternatives

The default of 30 seconds whenever the installation has the notifications on, which the worker reads at its start, keeps the poll interval fixed.
But a worker whose listening connection is lost, whose subscription has not taken effect yet, or whose driver cannot listen would find the jobs of that time only at its poll, up to 30 seconds later.

A notification when a queued job ends, by a trigger on the delete or the fail of an active job with a queue, would start the next job of the queue at once, also on a worker with a long `pollInterval`, and would let a worker that cannot claim the head of a busy queue sleep 30 seconds.
But every listening worker of the installation gets every notification, so each end of a queued job would cost each idle worker a claim cycle, mostly for a job that the worker that ended the previous one claims itself, and the commits of the settlements that notify would take the lock of the commits that notify, which runs them one at a time across the cluster.
The check every second costs only the workers that have found such a job, and no measurement shows a need for the notification.

One more peek at the end of a cycle that found a ready level and ended with free slots would tell whether it left ready jobs that it could not claim, so that a cycle that claimed them all would sleep 30 seconds.
It costs a statement in each such cycle, also in each check every second of a job that stays blocked, while it saves a check a second later, once, after a cycle that claimed them all.
