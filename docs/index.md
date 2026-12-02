---
layout: home
title: kern-jobs — PostgreSQL Job Queue for TypeScript
titleTemplate: false

hero:
  name: kern-jobs
  text: Type-safe PostgreSQL job queue for TypeScript
  tagline: Enqueue background jobs in the same transaction as your data, through the PostgreSQL client or ORM that you already use. kern-jobs runs on Node.js and Bun and needs no Redis or separate queue service.
  actions:
    - theme: brand
      text: Get Started
      link: /getting-started
    - theme: alt
      text: Compare
      link: /comparison

features:
  - title: Transactional enqueue
    details: Enqueue one job or many in the transaction that writes your data, and workers see them only after it commits.
  - title: Type-safe tasks
    details: Share typed task definitions with your workers, without importing their handlers into your application. In tests, record enqueued jobs in memory and call handlers directly.
  - title: Deduplication and debouncing
    details: Merge repeated enqueues into a pending job by key, and debounce bursts of updates with a bound on how long they postpone the job.
  - title: Batch processing
    details: Collect items from separate enqueues into batch jobs and set a maximum batch size.
  - title: Sequential queues
    details: Run jobs for the same entity one at a time, such as updates to the same account.
  - title: Concurrent workers
    details: Run several handlers at once in each worker and several worker processes on one database, and turn on LISTEN/NOTIFY to wake idle workers as soon as a job commits.
  - title: Recurring jobs
    details: Enqueue jobs on a cron schedule without duplicates across workers.
  - title: Tenant-aware scopes
    details: Separate keys and queues by scope, such as a tenant, and read the scope of a job in its handler.
  - title: Retries and crash recovery
    details: Retry failures with backoff, use leases to recover from worker crashes, and shut workers down gracefully.
---

Enqueue a welcome email in the transaction that signs up a user:

```ts
await sql.begin(async tx => {
  const [user] = await tx`insert into users (email) values (${email}) returning id`
  await createJobs(tx).enqueue(sendWelcomeEmailTask, { userId: user.id })
})
```

kern-jobs works with [the PostgreSQL client of your application](./database-clients): postgres.js, node-postgres, Orchid ORM, kern-orm, kern-db, or another client that runs parameterized SQL.

kern-jobs is part of [Kern](https://ilyasemenov.github.io/kern-orm/ecosystem), a family of PostgreSQL libraries for TypeScript.
