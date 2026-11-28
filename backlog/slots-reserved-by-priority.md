# Slots reserved by priority

Slots of a worker that only jobs of a priority at least a given one take, so that an urgent job finds a free slot while long background jobs hold the others.
A priority orders the jobs that wait for a slot but does not interrupt a running job, so an urgent job waits for the first slot that frees.

The `worker-priorities` of Que reserve each worker of a process for the jobs of a priority up to its value, so that an urgent job finds a free worker while jobs of a lower priority take the others ([docs](https://github.com/que-rb/que/blob/v2.4.1/docs/README.md?plain=1#L81-L85)).

- Open question: an option of the worker, such as a count of slots for each minimum priority, or a separate worker of the urgent tasks, which a manifest already gives.
