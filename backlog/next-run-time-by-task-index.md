# The next run time by an index of the task

A partial index of the pending jobs on `(task, run_at)`, by which the read of the next run time finds the first run time of each task of the worker by one probe, with neither the scan over the priorities and both classes nor the bound of 50 run times of each priority and class ([decision](../decisions/claiming/next-run-time-read.md#an-index-with-the-task)).
Without it, a job of the worker behind 50 run times of other tasks of its priority and class within the poll interval waits for a later cycle, such as of the poll ([Next run time](../architecture/claiming.md#next-run-time)), up to 30 seconds by default for a worker that listens ([decision](../decisions/worker/poll-interval-by-subscription.md)).

## Preliminary decisions

- The read keeps its lower bound `dueAfter` and its horizon of the poll interval, and stays a statement of its own.
- The index does not change the peek, whose probe of a priority still reads the ready jobs of other tasks before one of the worker.

## Open questions

- What the index costs the enqueue, the retry, and the change of the run time of a pending job, which write it, and vacuum, against what it saves idle workers.
  Measure, on the minimum and the newest supported versions of PostgreSQL, under custom and generic plans:
  - 100,000 deferred jobs of another task whose handler is stopped, and 100,000 ready ones;
  - rare jobs of the worker among many jobs of other tasks, by the delay from their run times to their starts;
  - only jobs of the worker, for no regression of the throughput of the claim cycle;
  - the throughput of enqueues and settlements with and without the index.
