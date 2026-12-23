# Plain peek

The peek of a claim cycle is a recursive loose index scan over the priorities of pending jobs, since PostgreSQL before 18 has no skip scan ([decision](../contributing/decisions/claiming/priority-levels.md#the-plain-peek)).
On PostgreSQL 18, the plain form of each class read fewer buffers in the benchmark, about 8 times fewer with 200 priorities of deferred jobs above the ready one, and as many with a ready backlog of the tasks of another worker.

- Once the minimum version is PostgreSQL 18, run the priority benchmarks of `src/worker/db/operations.bench.ts` on it, and replace the recursion by the plain form if it still reads fewer buffers there, as [Supported versions](../contributing/conventions/supported-versions.md#postgresql) describes.
