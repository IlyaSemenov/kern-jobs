# A transferred job is enqueued anew

`transferGraphileWorkerJobs` turns each job of Graphile Worker into an enqueue of the jobs API with the options of its task, rather than copying the job with its state into the job table.

```ts
await transferGraphileWorkerJobs(driver, { tasks: [sendEmailTask] })
// enqueues each job of `email.send` as jobs.enqueue(sendEmailTask, payload, { runAt })
```

The enqueue keeps every invariant of a pending job, such as one pending job of a key and the window of a debounced key, and gives the job the key, queue, priority, and attempts that the application defines for the task in kern-jobs, which the workers of kern-jobs follow from then on.
A job whose key is already pending merges into that job only when an earlier enqueue of the same call inserted it, and the items of a batch task append to the open batch of their key ([decision](keep-pending-jobs.md)).

## Copying the job

An insert of the job table from the row of Graphile Worker would keep what an enqueue drops:

- the attempts that the job has spent, and its last error;
- its key, its queue, and its priority, with the sign reversed;
- its run time also for a debounced task, whose enqueue rejects a run time.

It gives up the checks of an enqueue: the key of Graphile Worker is unique across tasks rather than within a task and scope, a debounced job needs a window that its row lacks, and a batch needs items and a key of its own, so the copy would either repeat the logic of the enqueue or write rows that break its invariants.
The keys, queues, and priorities of Graphile Worker also follow the old code, which the definitions of kern-jobs replace.
`map` can still pass the options of Graphile Worker as the overrides of an enqueue, such as `{ priority: -job.priority }`.
