# A single-column index serves reads of one scope

The migrations index `scope` alone so that both the summary of one scope and a list of its jobs can use the index.
The summary needs every job of the scope, including jobs without a key or queue and jobs in every state.

On a synthetic table of 200,000 jobs, counting due jobs by task in a scope of 200 jobs took 202 buffer accesses with the index and 5,715 with only the primary key on `id`.
An index on `(scope, id)` took 203 accesses for the summary and occupied 6.04 MiB, compared with 1.33 MiB for `(scope)`.
Adding `id` reduced accesses from 202 to 53 for a page of 50 jobs ordered by descending `id` with an upper bound on `id`.

With `(scope, state, id)`, listing failed jobs under the same bound took 8 accesses, but listing across states took 194 because the index orders jobs by state within a scope.
That index occupied 7.77 MiB.

The single-column index occupies less space, but a scan through it must collect the matching jobs before sorting a page by ID.
Each insert also maintains one more index entry.
The comparison measured read cost and index size only.
