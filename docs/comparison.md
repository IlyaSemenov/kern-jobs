---
title: PostgreSQL job queue comparison
description: Compare kern-jobs with Graphile Worker, pg-boss, and BullMQ on PostgreSQL, job queues for TypeScript, feature by feature.
aside: false
---

<script setup>
import { ComparisonMatrix } from "vitepress-comparison"
import { jobsMatrix } from "./.vitepress/comparison/jobs"
</script>

# Comparison

## When kern-jobs fits

kern-jobs is a job queue that enqueues in the transactions of your application, through the PostgreSQL client or ORM that you already use.

Key capabilities:

- [Enqueue in your transaction](./database-clients) through any PostgreSQL client or ORM.
- [Typed task definitions](./tasks/) shared by the application and its workers, with [options computed from the payload](./tasks/#options-of-a-task).
- [Recovery](./workers/leases) of the jobs of a crashed worker, [at once when it restarts](./workers/leases#return-the-jobs-of-a-restarted-worker-at-once) with the same `id`.
- [Failure handlers](./workers/failure-handlers) that run as jobs of their own, enqueued in the transaction that records the failure.
- [Deduplication](./tasks/keys) of the jobs of an entity, and debouncing with a [maximum wait](./tasks/keys#debounce).
- [Batches](./tasks/keys#batches) that collect the items of many enqueues into one job, and [retry only the failed items](./workers/retries#retry-only-the-failed-items-of-a-batch).
- [Scopes](./tasks/scopes) that separate the keys, queues, and schedules of parts of your application, such as tenants.
- [Tests](./testing/) of enqueues and handlers without a database.

## When kern-jobs does not fit

Choose another queue when you need:

- A dashboard.
- A stable API: kern-jobs is in early development, and its API changes between minor versions.

## Features

The matrix compares kern-jobs with Graphile Worker, pg-boss, and BullMQ on PostgreSQL.
Hover over, focus, or tap a feature to see what it means, and an icon to see what a library does.

<ComparisonMatrix :matrix="jobsMatrix" />

## About this comparison

- The column of Graphile Worker covers Graphile Worker itself, and marks a feature that only graphile-worker-tasks or graphile-worker-orchid gives as a separate library.
- The column of BullMQ covers its PostgreSQL backend; BullMQ Pro, its commercial edition, documents Redis alone.
- The matrix compares the versions under the names of the libraries, as of November 2026, by their documentation and sources; a cell checked in another version names that version.
- A question mark means that support is not confirmed.
- The [research](https://github.com/IlyaSemenov/kern-jobs/blob/main/contributing/comparison.md) behind the matrix records each scenario with its sources, including edge cases that the matrix leaves out, and job queues of other languages, such as Sidekiq, GoodJob, and Oban.
- To report a wrong or outdated cell, [open an issue](https://github.com/IlyaSemenov/kern-jobs/issues).
