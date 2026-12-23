// The matrix of docs/comparison.md: kern-jobs against other PostgreSQL job queues for TypeScript, maintained as contributing/conventions/documentation/user-documentation.md describes.

import { defineMatrix } from "vitepress-comparison"

import { version } from "../../../package.json"

import { backlog, research } from "./links"

const graphile = "https://github.com/graphile/worker/blob/v0.18.0"
const graphileTasks = "https://github.com/IlyaSemenov/graphile-worker-tasks/blob/v2.6.1"
const graphileOrchid = "https://github.com/IlyaSemenov/graphile-worker-orchid/blob/v2.5.1"
const pgBoss = "https://github.com/timgit/pg-boss/blob/12.38.1"
const bullmq = "https://github.com/taskforcesh/bullmq/blob/v6.7.5"

export const jobsMatrix = defineMatrix({
  projects: [
    { id: "kern", name: "kern-jobs", version },
    {
      id: "graphile",
      name: "Graphile Worker",
      version: "0.18.0",
      url: "https://worker.graphile.org/",
    },
    { id: "pgBoss", name: "pg-boss", version: "12.38.1", url: "https://github.com/timgit/pg-boss" },
    {
      id: "bullmq",
      name: "BullMQ",
      version: "6.7.5, PostgreSQL",
      url: "https://docs.bullmq.io/guide/postgresql",
    },
  ],
  groups: [
    {
      id: "enqueue",
      title: "Enqueue",
      features: [
        {
          id: "transactional-enqueue",
          title: "Enqueue in your transaction",
          description:
            "A job enqueued in a transaction of the application reaches the workers when the transaction commits, and disappears when it rolls back.",
          research: research("database-clients.md#enqueue-in-a-transaction-of-the-application"),
          cells: {
            kern: { status: "supported", href: "/database-clients" },
            graphile: {
              status: "supported",
              note: "The SQL function `graphile_worker.add_job` on the connection of the transaction.",
              href: `${graphile}/website/docs/sql-add-job.md?plain=1#L6-L10`,
            },
            pgBoss: {
              status: "supported",
              note: "Pass `db` to `send` to run the enqueue statement in the transaction.",
              href: `${pgBoss}/docs/api/jobs.md?plain=1#L74-L86`,
            },
            bullmq: {
              status: "unsupported",
              note: "A queue adds jobs through its own pool.",
              href: `${bullmq}/src/interfaces/queue-backend.ts#L55-L60`,
            },
          },
        },
        {
          id: "client-enqueue",
          title: "Enqueue through your client or ORM",
          description:
            "Call the enqueue API of the library on a client, a transaction, or an ORM of the application, so that the enqueue joins the current transaction.",
          research: research("database-clients.md#enqueue-in-a-transaction-of-the-application"),
          cells: {
            kern: {
              status: "supported",
              note: "`createJobs` takes the client, a client of a transaction, or a function that returns the client of the current transaction.",
              href: "/database-clients",
            },
            graphile: {
              status: "external",
              note: "`addJob` runs on a pool of Graphile Worker; `addJob` of graphile-worker-orchid joins the transaction of Orchid ORM.",
              href: `${graphileOrchid}/README.md?plain=1#L43-L61`,
            },
            pgBoss: {
              status: "supported",
              note: "The `db` option, with adapters of Knex, Kysely, Drizzle, and Prisma.",
              href: `${pgBoss}/docs/api/adapters.md?plain=1#L16-L69`,
            },
            bullmq: {
              status: "unsupported",
              note: "A queue takes a connection string, a pool configuration, or a `pg.Pool`.",
              href: `${bullmq}/docs/gitbook/guide/postgresql.md?plain=1#L166-L197`,
            },
          },
        },
        {
          id: "delayed-jobs",
          title: "Delayed jobs",
          description: "Run a job after a delay or at a given time.",
          cells: {
            kern: {
              status: "supported",
              note: "`delay` or `runAt`.",
              href: "/tasks/enqueue#delays",
            },
            graphile: {
              status: "supported",
              note: "`runAt`.",
              href: `${graphile}/website/docs/library/add-job.md?plain=1#L33-L34`,
            },
            pgBoss: {
              status: "supported",
              note: "`startAfter` or `sendAfter`.",
              href: `${pgBoss}/docs/api/jobs.md?plain=1#L88-L136`,
            },
            bullmq: {
              status: "supported",
              note: "`delay` in milliseconds.",
              href: `${bullmq}/docs/gitbook/guide/jobs/delayed.md?plain=1#L1-L9`,
            },
          },
        },
        {
          id: "bulk-enqueue",
          title: "Atomic bulk enqueue",
          description: "Enqueue many jobs in one call that, when it fails, adds none of them.",
          research: research("enqueue.md#many-jobs-in-one-call"),
          cells: {
            kern: {
              status: "supported",
              note: "`enqueueMany`, for the payloads of one task.",
              href: "/tasks/enqueue#enqueueing-many-jobs",
            },
            graphile: {
              status: "preview",
              note: "`addJobs`, for jobs of several tasks, documented as experimental.",
              href: `${graphile}/website/docs/library/add-jobs.md?plain=1#L11-L46`,
            },
            pgBoss: {
              status: "supported",
              note: "`insert`, for the jobs of one queue, skips a job whose id or key conflicts and adds the others; `flow` adds all or none.",
              href: `${pgBoss}/docs/api/jobs.md?plain=1#L338-L378`,
            },
            bullmq: {
              status: "supported",
              note: "`addBulk`, in one statement, for the jobs of one queue.",
              href: `${bullmq}/docs/gitbook/guide/queues/adding-bulks.md?plain=1#L119-L121`,
            },
          },
        },
        {
          id: "enqueue-from-sql",
          title: "Enqueue from SQL",
          description:
            "Enqueue a job with its options by a documented SQL function, such as from a migration or a trigger.",
          research: research("enqueue.md#enqueue-from-sql"),
          cells: {
            kern: {
              status: "supported",
              note: "`kern_jobs.enqueue`.",
              href: "/tasks/enqueue#enqueueing-from-sql",
            },
            graphile: {
              status: "supported",
              note: "`graphile_worker.add_job` and `add_jobs`.",
              href: `${graphile}/website/docs/sql-add-job.md?plain=1#L12-L54`,
            },
            pgBoss: {
              status: "limited",
              note: "An `INSERT` into the documented job table, without the policy of the queue or a notification unless the statement sets them.",
              href: `${pgBoss}/docs/sql/job-table.md?plain=1#L1-L35`,
            },
            bullmq: {
              status: "unsupported",
              note: "Its SQL functions are not documented for applications.",
              href: `${bullmq}/docs/gitbook/guide/architecture.md?plain=1#L39`,
            },
          },
        },
      ],
    },
    {
      id: "tasks",
      title: "Tasks and types",
      features: [
        {
          id: "typed-enqueue",
          title: "Payload type at enqueue",
          description:
            "Type-check the payload of an enqueue by the declaration of its task, not by a type argument of each call.",
          research: research("tasks.md#payload-types-shared-by-producers-and-workers"),
          cells: {
            kern: { status: "supported", href: "/tasks/" },
            graphile: {
              status: "supported",
              note: "`addJob` takes the payload type of the task from the global interface `GraphileWorker.Tasks`.",
              href: `${graphile}/website/docs/typescript.md?plain=1#L118-L160`,
            },
            pgBoss: {
              status: "unsupported",
              note: "`send` takes any object for any queue.",
              href: `${pgBoss}/src/index.ts#L451-L453`,
            },
            bullmq: {
              status: "limited",
              note: "A `Queue<Data>` types the data of its jobs by a type argument of each `Queue`, one for all the job names of the queue.",
              href: `${bullmq}/src/classes/queue.ts#L140-L153`,
            },
          },
        },
        {
          id: "typed-handler",
          title: "Payload type in the handler",
          description:
            "Give a handler the payload type from the declaration of its task, not from a type argument of each handler.",
          research: research("tasks.md#payload-types-shared-by-producers-and-workers"),
          cells: {
            kern: { status: "supported", href: "/workers/" },
            graphile: {
              status: "supported",
              note: '`Task<"name">` takes the payload type from `GraphileWorker.Tasks`.',
              href: `${graphile}/website/docs/typescript.md?plain=1#L134-L156`,
            },
            pgBoss: {
              status: "limited",
              note: "`work<Data>` takes a type argument of each call, not connected to `send`.",
              href: `${pgBoss}/src/manager.ts#L1331-L1332`,
            },
            bullmq: {
              status: "limited",
              note: "A `Worker<Data>` takes a type argument of each worker.",
              href: `${bullmq}/src/types/processor.ts#L7-L12`,
            },
          },
        },
        {
          id: "task-definitions",
          title: "Task definitions without handlers",
          description:
            "Declare the name and payload type of a task together, and import the declaration into the code that enqueues the task, without the code of its handler.",
          research: research("tasks.md#payload-types-shared-by-producers-and-workers"),
          cells: {
            kern: { status: "supported", note: "`defineTask`.", href: "/tasks/" },
            graphile: {
              status: "supported",
              note: "A declaration of `GraphileWorker.Tasks`; graphile-worker-tasks adds definition objects.",
              href: `${graphile}/website/docs/typescript.md?plain=1#L118-L133`,
            },
            pgBoss: {
              status: "unsupported",
              note: "A queue is a name without a payload type.",
              href: `${pgBoss}/docs/api/queues.md?plain=1#L3-L32`,
            },
            bullmq: {
              status: "unsupported",
              note: "The application declares the name of a queue and its payload type apart.",
              href: `${bullmq}/src/classes/queue.ts#L163-L172`,
            },
          },
        },
        {
          id: "task-defaults",
          title: "Default options of a task",
          description:
            "Set default options for the jobs of a task once, such as the attempts, and override them in an enqueue.",
          cells: {
            kern: { status: "supported", href: "/tasks/#options-of-a-task" },
            graphile: {
              status: "external",
              note: "Each `addJob` passes the options of its job; `encodeSpec` of graphile-worker-tasks can set them for a task.",
              href: `${graphileTasks}/src/wrappedTasks.ts#L9-L22`,
            },
            pgBoss: {
              status: "limited",
              note: "The options of a queue, such as `retryLimit` and `expireInSeconds`, without a default priority or delay.",
              href: `${pgBoss}/docs/api/queues.md?plain=1#L60-L160`,
            },
            bullmq: {
              status: "supported",
              note: "`defaultJobOptions` of a queue.",
              href: `${bullmq}/docs/gitbook/guide/retrying-failing-jobs.md?plain=1#L118-L130`,
            },
          },
        },
        {
          id: "payload-options",
          title: "Options computed from the payload",
          description:
            "Derive the key, queue, priority, or other options of a job from its payload in the definition of its task.",
          cells: {
            kern: {
              status: "supported",
              note: "`withKey` and `withOptions`.",
              href: "/tasks/#options-of-a-task",
            },
            graphile: {
              status: "external",
              note: "The `encodeSpec` option of `wrapTaskDefinition` in graphile-worker-tasks.",
              href: `${graphileTasks}/README.md?plain=1#L160-L235`,
            },
            pgBoss: {
              status: "unsupported",
              note: "Each `send` passes the options of its job.",
              href: `${pgBoss}/docs/api/jobs.md?plain=1#L12-L72`,
            },
            bullmq: {
              status: "unsupported",
              note: "Each `add` passes the options of its job.",
              href: `${bullmq}/src/classes/queue.ts#L331-L335`,
            },
          },
        },
        {
          id: "wrap-handlers",
          title: "Wrap every handler",
          description:
            "Run every handler of a worker inside code of the application, such as in the context of a tenant or a tracing span, or skip the handler.",
          research: research("tasks.md#running-every-handler-in-a-context-of-the-application"),
          cells: {
            kern: {
              status: "supported",
              note: "`runHandler`.",
              href: "/workers/handlers#wrap-every-handler",
            },
            graphile: {
              status: "external",
              note: "The `wrapTask` option of `wrapTaskDefinition` in graphile-worker-tasks wraps the handlers of its definitions.",
              href: `${graphileTasks}/README.md?plain=1#L160-L235`,
            },
            pgBoss: {
              status: "unsupported",
              note: "The application wraps each handler that it passes to `work`.",
              href: `${pgBoss}/src/manager.ts#L1331-L1333`,
            },
            bullmq: {
              status: "unsupported",
              note: "A worker runs one processor for all the jobs of its queue, in which the application dispatches the jobs and wraps the handlers.",
              href: `${bullmq}/docs/gitbook/patterns/named-processor.md?plain=1#L1-L26`,
            },
          },
        },
      ],
    },
    {
      id: "keys",
      title: "Deduplication and debouncing",
      features: [
        {
          id: "pending-key",
          title: "One pending job per key",
          description:
            "An enqueue with the key of a pending job merges into it or is dropped, rather than adding a second pending job.",
          research: research(
            "keys.md#an-event-while-a-job-of-the-same-key-runs-or-waits-for-a-retry",
          ),
          cells: {
            kern: {
              status: "supported",
              note: "In a batch task, the items that do not fit in the pending job go to a new job.",
              href: "/tasks/keys#batches",
            },
            graphile: {
              status: "supported",
              note: "`jobKey`.",
              href: `${graphile}/website/docs/job-key.md?plain=1#L15-L84`,
            },
            pgBoss: {
              status: "supported",
              note: "`upsert` with a `singletonKey`, or the policies `short`, `stately`, and `exclusive` of a queue.",
              href: `${pgBoss}/docs/api/queues.md?plain=1#L34-L43`,
            },
            bullmq: {
              status: "supported",
              note: "A `deduplication` id, which also drops an add while the job of the id runs.",
              href: `${bullmq}/docs/gitbook/guide/jobs/deduplication.md?plain=1#L1-L12`,
            },
          },
        },
        {
          id: "keys-per-task",
          title: "Keys of each task",
          description: "Use the same key in different tasks without merging their jobs.",
          research: research("keys.md#the-same-key-in-several-tasks"),
          cells: {
            kern: { status: "supported", href: "/tasks/keys" },
            graphile: {
              status: "unsupported",
              note: "A key is unique across tasks, and Graphile Worker advises putting the name of the task into the key.",
              href: `${graphile}/website/docs/job-key.md?plain=1#L142-L147`,
            },
            pgBoss: {
              status: "supported",
              note: "A key belongs to its queue.",
              href: `${pgBoss}/src/plans.ts#L1362-L1375`,
            },
            bullmq: {
              status: "limited",
              note: "Deduplication ids are unique within a queue, across its job names; give each task a queue of its own.",
              href: `${bullmq}/src/postgres/migrations/0001_schema.sql#L290-L296`,
            },
          },
        },
        {
          id: "replace-pending",
          title: "Replace the pending payload",
          description:
            "Replace the payload and options of the pending job of the key, so that the latest event wins.",
          cells: {
            kern: { status: "supported", note: '`keyMode: "replace"`.', href: "/tasks/keys" },
            graphile: {
              status: "supported",
              note: "The mode `replace`, which concatenates two array payloads.",
              href: `${graphile}/website/docs/job-key.md?plain=1#L50-L54`,
            },
            pgBoss: {
              status: "supported",
              note: "`upsert`.",
              href: `${pgBoss}/docs/api/jobs.md?plain=1#L310-L323`,
            },
            bullmq: {
              status: "limited",
              note: "`replace: true` replaces a delayed job by a new one; an add while the existing job waits without a delay is dropped.",
              href: `${bullmq}/src/postgres/migrations/0006_dedup_reschedule.sql#L39-L69`,
            },
          },
        },
        {
          id: "keep-pending",
          title: "Keep the pending payload",
          description: "Leave the pending job of the key as it is, so that the first event wins.",
          cells: {
            kern: { status: "supported", note: '`keyMode: "keep"`.', href: "/tasks/keys" },
            graphile: {
              status: "limited",
              note: "The mode `unsafe_dedupe`, which also drops an event while the job of the key runs or after it failed for good.",
              href: `${graphile}/website/docs/job-key.md?plain=1#L59-L63`,
            },
            pgBoss: {
              status: "supported",
              note: "The policies `short`, `stately`, and `exclusive`.",
              href: `${pgBoss}/docs/api/queues.md?plain=1#L34-L43`,
            },
            bullmq: {
              status: "supported",
              note: "A `deduplication` id.",
              href: `${bullmq}/docs/gitbook/guide/jobs/deduplication.md?plain=1#L1-L12`,
            },
          },
        },
        {
          id: "debounce",
          title: "Debounce",
          description:
            "Make the pending job of a key due a delay after the latest event, so that a burst of events runs it once.",
          research: research("keys.md#debounce-with-a-bound-on-the-wait"),
          cells: {
            kern: {
              status: "supported",
              note: '`keyMode: "debounce"`.',
              href: "/tasks/keys#debounce",
            },
            graphile: {
              status: "supported",
              note: "The mode `replace` with a new `runAt` of each event.",
              href: `${graphile}/website/docs/job-key.md?plain=1#L50-L54`,
            },
            pgBoss: {
              status: "supported",
              note: "`upsert` with a `singletonKey` and `startAfter`.",
              href: `${pgBoss}/docs/api/jobs.md?plain=1#L290-L323`,
            },
            bullmq: {
              status: "supported",
              note: "A `deduplication` id with `ttl`, `extend`, and `replace`, and a `delay`.",
              href: `${bullmq}/docs/gitbook/guide/jobs/deduplication.md?plain=1#L336-L352`,
            },
          },
        },
        {
          id: "max-wait",
          title: "Debounce with a maximum wait",
          description:
            "Bound how far the events postpone a debounced job from the first event, so that a steady stream of events still runs it.",
          research: research("keys.md#debounce-with-a-bound-on-the-wait"),
          cells: {
            kern: { status: "supported", note: "`maxWait`.", href: "/tasks/keys#debounce" },
            graphile: {
              status: "unsupported",
              note: "Each event of the mode `replace` postpones the job.",
              href: `${graphile}/website/docs/job-key.md?plain=1#L45-L63`,
            },
            pgBoss: {
              status: "unsupported",
              note: "Each `upsert` with `startAfter` postpones the job.",
              href: `${pgBoss}/docs/api/jobs.md?plain=1#L310-L323`,
            },
            bullmq: {
              status: "unsupported",
              note: "`replace` or `reschedule` moves the job by each event, without a bound.",
              href: `${bullmq}/docs/gitbook/guide/jobs/deduplication.md?plain=1#L318-L322`,
            },
          },
        },
        {
          id: "throttle",
          title: "Throttle",
          description:
            "Repeated events of a key within a period add at most one job, without postponing it.",
          research: research("keys.md#throttling-the-jobs-of-a-key"),
          cells: {
            kern: {
              status: "supported",
              note: '`keyMode: "keep"` with a `delay`, or `debounce` with `maxWait` equal to `delay`.',
              href: "/tasks/keys#throttle",
            },
            graphile: {
              status: "supported",
              note: "The mode `preserve_run_at`.",
              href: `${graphile}/website/docs/job-key.md?plain=1#L55-L58`,
            },
            pgBoss: {
              status: "supported",
              note: "`sendThrottled` takes the first job of a key in each time slot of a fixed length and drops the others.",
              href: `${pgBoss}/docs/api/jobs.md?plain=1#L222-L235`,
            },
            bullmq: {
              status: "supported",
              note: "A `deduplication` id with `ttl` drops the adds of the id within the `ttl` of the first one.",
              href: `${bullmq}/docs/gitbook/guide/jobs/deduplication.md?plain=1#L227-L232`,
            },
          },
        },
        {
          id: "next-while-running",
          title: "Events while a job runs",
          description:
            "Events that arrive while the job of their key runs leave another job for the key, rather than being dropped.",
          research: research(
            "keys.md#an-event-while-a-job-of-the-same-key-runs-or-waits-for-a-retry",
          ),
          cells: {
            kern: { status: "supported", href: "/tasks/keys#while-a-job-of-the-key-runs" },
            graphile: {
              status: "supported",
              note: "The event also sets the attempts of the running job to its maximum, so that job does not run again after a failure.",
              href: `${graphile}/website/docs/job-key.md?plain=1#L71-L74`,
            },
            pgBoss: {
              status: "supported",
              note: "`upsert`, and the policies `short` and `stately`.",
              href: `${pgBoss}/test/upsertTest.ts#L96-L139`,
            },
            bullmq: {
              status: "supported",
              note: "`keepLastIfActive` keeps the latest add while the job runs, and adds it as a job when the running job ends.",
              href: `${bullmq}/docs/gitbook/guide/jobs/deduplication.md?plain=1#L661-L672`,
            },
          },
        },
        {
          id: "merge-into-retry",
          title: "Merge into a job waiting for a retry",
          description:
            "An event while the job of its key waits for a retry merges into that job, rather than adding a second job or being dropped.",
          research: research(
            "keys.md#an-event-while-a-job-of-the-same-key-runs-or-waits-for-a-retry",
          ),
          cells: {
            kern: {
              status: "supported",
              note: "The job keeps its attempts and the end of its backoff; the jobs of a batch task do not merge.",
              href: "/workers/retries#attempts",
            },
            graphile: {
              status: "supported",
              note: "The merge resets the attempts of the job, and the mode `replace` replaces the time of its retry.",
              href: `${graphile}/website/docs/job-key.md?plain=1#L75-L79`,
            },
            pgBoss: {
              status: "supported",
              note: "`upsert`; under the policies `short` and `stately`, `send` adds a second job.",
              href: `${pgBoss}/docs/api/jobs.md?plain=1#L249-L256`,
            },
            bullmq: {
              status: "limited",
              note: "A job that waits for a retry is delayed, so an add drops the event, or with `replace` replaces the job by a new one.",
              href: `${bullmq}/src/postgres/migrations/0006_dedup_reschedule.sql#L39-L69`,
            },
          },
        },
        {
          id: "replace-keeps-attempts",
          title: "Replace keeps spent attempts",
          description:
            "An enqueue that replaces the pending job of its key, also one that waits for a retry, keeps the attempts that the job has spent.",
          research: research("keys.md#attempts-of-a-replaced-job"),
          cells: {
            kern: {
              status: "supported",
              note: "`resetAttempts: true` gives the job new attempts.",
              href: "/workers/retries#attempts",
            },
            graphile: {
              status: "unsupported",
              note: "The merge resets the attempts to 0.",
              href: `${graphile}/website/docs/job-key.md?plain=1#L75-L79`,
            },
            pgBoss: {
              status: "supported",
              note: "`upsert` keeps the retry count of the job.",
              href: `${pgBoss}/src/plans.ts#L4187-L4250`,
            },
            bullmq: {
              status: "unsupported",
              note: "`replace` adds a new job with new attempts.",
              href: `${bullmq}/src/postgres/migrations/0006_dedup_reschedule.sql#L43-L56`,
            },
          },
        },
      ],
    },
    {
      id: "concurrency",
      title: "Queues, concurrency, and priorities",
      features: [
        {
          id: "concurrency",
          title: "Concurrent handlers and processes",
          description:
            "Run several handlers at once in a worker, and several worker processes on one database.",
          cells: {
            kern: {
              status: "supported",
              note: "`concurrency`.",
              href: "/workers/#run-several-jobs-at-once",
            },
            graphile: {
              status: "supported",
              note: "`concurrentJobs`.",
              href: `${graphile}/website/docs/config.md?plain=1#L209-L214`,
            },
            pgBoss: {
              status: "supported",
              note: "`localConcurrency`.",
              href: `${pgBoss}/docs/api/workers.md?plain=1#L132-L145`,
            },
            bullmq: {
              status: "supported",
              note: "`concurrency`.",
              href: `${bullmq}/docs/gitbook/guide/workers/concurrency.md?plain=1#L1-L21`,
            },
          },
        },
        {
          id: "task-subsets",
          title: "Workers for some tasks",
          description:
            "Run a worker that takes only the jobs of some tasks, such as to keep heavy work apart.",
          cells: {
            kern: { status: "supported", note: "The manifest of the worker.", href: "/workers/" },
            graphile: {
              status: "supported",
              note: "The task list of the worker.",
              href: `${graphile}/website/docs/techniques.md?plain=1#L14-L24`,
            },
            pgBoss: {
              status: "supported",
              note: "A `work` call for each queue.",
              href: `${pgBoss}/docs/api/workers.md?plain=1#L3-L9`,
            },
            bullmq: {
              status: "supported",
              note: "A worker of each queue.",
              href: `${bullmq}/src/classes/worker.ts#L286-L296`,
            },
          },
        },
        {
          id: "priorities",
          title: "Priorities across tasks",
          description:
            "Start a more urgent job before a less urgent one of another task when a worker has a free slot.",
          research: research("priority.md#priority-within-and-across-queues"),
          cells: {
            kern: { status: "supported", href: "/tasks/priorities" },
            graphile: {
              status: "supported",
              note: "A smaller `priority` runs first.",
              href: `${graphile}/website/docs/sql-add-job.md?plain=1#L36-L39`,
            },
            pgBoss: {
              status: "limited",
              note: "A priority orders the jobs of one queue.",
              href: `${pgBoss}/src/plans.ts#L2749-L2757`,
            },
            bullmq: {
              status: "limited",
              note: "A priority orders the jobs of one queue.",
              href: `${bullmq}/docs/gitbook/guide/jobs/prioritized.md?plain=1#L9-L13`,
            },
          },
        },
        {
          id: "group-concurrency",
          title: "Several running jobs per queue",
          description:
            "Run several jobs of one queue or group at once across all workers, under a limit that you set, such as five requests to one API.",
          cells: {
            kern: {
              status: "limited",
              note: "A worker of some tasks limits them by its `concurrency` when it runs in one process; a `queue` runs one job at a time.",
              href: "/workers/#run-several-jobs-at-once",
              plan: backlog("group-concurrency-and-batches.md"),
            },
            graphile: {
              status: "limited",
              note: "Graphile Worker documents such a limit through dedicated workers or several queues.",
              href: `${graphile}/website/docs/techniques.md?plain=1#L6-L45`,
            },
            pgBoss: {
              status: "supported",
              note: "`groupConcurrency`, also by tiers of groups.",
              href: `${pgBoss}/docs/api/workers.md?plain=1#L147-L214`,
            },
            bullmq: {
              status: "supported",
              note: "`setGlobalConcurrency` of a queue; a limit of each group is in BullMQ Pro.",
              href: `${bullmq}/docs/gitbook/guide/queues/global-concurrency.md?plain=1#L1-L12`,
            },
          },
        },
        {
          id: "serial-per-entity",
          title: "One running job per entity",
          description:
            "Run the jobs of an entity that an enqueue names, such as `account:42`, one at a time, for any number of entities, on the same workers.",
          research: research("queues.md#one-running-job-per-entity"),
          cells: {
            kern: { status: "supported", note: "`queue`.", href: "/tasks/queues" },
            graphile: {
              status: "supported",
              note: "`queueName`; Graphile Worker advises against many queue names.",
              href: `${graphile}/website/docs/library/add-job.md?plain=1#L45-L53`,
            },
            pgBoss: {
              status: "supported",
              note: "A `group` with `groupConcurrency: 1`, or a `singletonKey` under the policies `singleton` and `key_strict_fifo`.",
              href: `${pgBoss}/docs/api/workers.md?plain=1#L185-L214`,
            },
            bullmq: {
              status: "unsupported",
              note: "A queue needs a worker of its own; groups are only in BullMQ Pro.",
              href: `${bullmq}/docs/gitbook/bullmq-pro/groups/README.md?plain=1#L1-L12`,
            },
          },
        },
        {
          id: "rate-limits",
          title: "Rate limits",
          description:
            "Limit how many jobs of a task or a queue start per period across all workers.",
          cells: {
            kern: {
              status: "unsupported",
              note: "A handler can throw `RetryError` with the delay that a service asks for.",
              href: "/workers/retries#decide-in-the-handler",
              plan: backlog("rate-limits.md"),
            },
            graphile: {
              status: "external",
              note: "graphile-worker-rate-limiter, which the documentation of Graphile Worker names, builds rate limits on `forbiddenFlags`.",
              href: `${graphile}/website/docs/forbidden-flags.md?plain=1#L1-L33`,
            },
            pgBoss: {
              status: "unsupported",
              note: "`sendThrottled` drops jobs at the enqueue rather than delaying their start.",
              href: `${pgBoss}/docs/api/jobs.md?plain=1#L222-L235`,
            },
            bullmq: {
              status: "supported",
              note: "`setGlobalRateLimit` and the `limiter` of a worker.",
              href: `${bullmq}/docs/gitbook/guide/queues/global-rate-limit.md?plain=1#L1-L25`,
            },
          },
        },
        {
          id: "dependencies",
          title: "Job dependencies",
          description:
            "Make a job wait for other jobs to complete, such as a parent for its children.",
          cells: {
            kern: {
              status: "unsupported",
              note: "A handler enqueues the next step.",
              plan: backlog("job-dependencies-and-workflows.md"),
            },
            graphile: {
              status: "unsupported",
              href: `${graphile}/website/docs/sql-add-job.md?plain=1#L17-L54`,
            },
            pgBoss: {
              status: "supported",
              note: "`flow` with `dependsOn`.",
              href: `${pgBoss}/docs/api/jobs.md?plain=1#L380-L436`,
            },
            bullmq: {
              status: "supported",
              note: "`FlowProducer`.",
              href: `${bullmq}/docs/gitbook/guide/flows/README.md?plain=1#L1-L8`,
            },
          },
        },
        {
          id: "strict-fifo",
          title: "Strict FIFO with blocking failures",
          description:
            "Run the jobs of an entity in order, and keep a failed job ahead of the rest until it is retried or removed.",
          cells: {
            kern: {
              status: "unsupported",
              note: "A queue starts its job due earliest, and a job that waits for a retry waits behind the jobs due before it.",
              href: "/tasks/queues",
              plan: backlog("strict-fifo-queues.md"),
            },
            graphile: {
              status: "unsupported",
              note: "A failed job releases its queue.",
              href: `${graphile}/src/sql/failJobs.ts#L42-L57`,
            },
            pgBoss: {
              status: "supported",
              note: "The policy `key_strict_fifo`.",
              href: `${pgBoss}/docs/api/queues.md?plain=1#L43-L58`,
            },
            bullmq: {
              status: "unsupported",
              note: "A job that waits for a retry is delayed, and the jobs behind it run; the documentation of BullMQ Pro does not say whether a failed job blocks its group.",
              href: `${bullmq}/docs/gitbook/bullmq-pro/groups/README.md?plain=1#L1-L12`,
            },
          },
        },
      ],
    },
    {
      id: "batches",
      title: "Batches",
      features: [
        {
          id: "accumulate-items",
          title: "Items of many enqueues in one job",
          description:
            "Append the items of separate enqueues to the pending job of their key; the handler of that job gets them as one array.",
          research: research("keys.md#items-of-many-events-in-one-job"),
          cells: {
            kern: {
              status: "supported",
              note: "`withBatchPayload` and `enqueueItems`.",
              href: "/tasks/keys#batches",
            },
            graphile: {
              status: "supported",
              note: "A job key concatenates the array payloads of the pending job and the enqueue.",
              href: `${graphile}/website/docs/job-key.md?plain=1#L86-L127`,
            },
            pgBoss: {
              status: "unsupported",
              note: "`upsert` replaces the payload of the pending job.",
              href: `${pgBoss}/docs/api/jobs.md?plain=1#L249-L296`,
            },
            bullmq: {
              status: "unsupported",
              note: "BullMQ adds jobs in bulk, and BullMQ Pro gives a handler several jobs; neither merges items into one job.",
              href: `${bullmq}/docs/gitbook/guide/queues/batches.md?plain=1#L1-L16`,
            },
          },
        },
        {
          id: "batch-capacity",
          title: "Batch capacity",
          description:
            "Give a batch job at most a set number of items, make a full job due at once, and put the items that do not fit into new jobs.",
          research: research("keys.md#items-of-many-events-in-one-job"),
          cells: {
            kern: { status: "supported", note: "`maxItems`.", href: "/tasks/keys#batches" },
            graphile: {
              status: "unsupported",
              note: "The array grows while the job is pending.",
              href: `${graphile}/website/docs/job-key.md?plain=1#L86-L127`,
            },
            pgBoss: {
              status: "unsupported",
              href: `${pgBoss}/docs/api/workers.md?plain=1#L20-L22`,
            },
            bullmq: {
              status: "unsupported",
              href: `${bullmq}/docs/gitbook/guide/queues/batches.md?plain=1#L1-L16`,
            },
          },
        },
        {
          id: "partial-retry",
          title: "Retry only the failed items",
          description:
            "Fail some of the items that a handler processes at once, such as those of a batch job or several jobs, so that only they run again.",
          research: research("keys.md#retry-of-the-failed-items-of-a-batch"),
          cells: {
            kern: {
              status: "supported",
              note: "`BatchItemsError` keeps the failed items of a batch job.",
              href: "/workers/retries#retry-only-the-failed-items-of-a-batch",
            },
            graphile: {
              status: "supported",
              note: "A handler of an array payload returns a promise for each item, and the job keeps the items whose promises rejected.",
              href: `${graphile}/website/docs/tasks.md?plain=1#L199-L214`,
            },
            pgBoss: {
              status: "supported",
              note: "`perJobResults` settles each job of a batch handler on its own.",
              href: `${pgBoss}/docs/api/workers.md?plain=1#L28-L52`,
            },
            bullmq: {
              status: "unsupported",
              note: "Only in BullMQ Pro.",
              href: `${bullmq}/docs/gitbook/bullmq-pro/batches.md?plain=1#L124-L149`,
            },
          },
        },
        {
          id: "batch-of-jobs",
          title: "Handler of several jobs",
          description:
            "Give one call of a handler several independent pending jobs, each of which completes or fails on its own.",
          cells: {
            kern: {
              status: "unsupported",
              note: "Collect the items into a batch job instead.",
              href: "/tasks/keys#batches",
              plan: backlog("group-concurrency-and-batches.md"),
            },
            graphile: {
              status: "unsupported",
              note: "A handler gets one job.",
              href: `${graphile}/src/worker.ts#L248-L255`,
            },
            pgBoss: {
              status: "supported",
              note: "`batchSize` of `work`.",
              href: `${pgBoss}/docs/api/workers.md?plain=1#L20-L52`,
            },
            bullmq: {
              status: "unsupported",
              note: "Only in BullMQ Pro.",
              href: `${bullmq}/docs/gitbook/bullmq-pro/batches.md?plain=1#L1-L20`,
            },
          },
        },
      ],
    },
    {
      id: "tenants",
      title: "Scopes",
      features: [
        {
          id: "scoped-keys",
          title: "Keys and queues per scope",
          description:
            "Give each job a scope, such as a tenant, that separates its keys and queues, rather than a prefix in each key and queue name.",
          research: research("keys.md#keys-and-queues-of-tenants"),
          cells: {
            kern: {
              status: "supported",
              note: "Scopes, which separate keys and queues, not resources or access.",
              href: "/tasks/scopes",
            },
            graphile: {
              status: "external",
              note: "Wrapped definitions of graphile-worker-tasks prefix the key and the queue with the tenant of the context.",
              href: `${graphileTasks}/README.md?plain=1#L160-L235`,
            },
            pgBoss: {
              status: "unsupported",
              note: "Prefix the keys and queue names; a `group` limits concurrency.",
              href: `${pgBoss}/docs/api/jobs.md?plain=1#L138-L157`,
            },
            bullmq: {
              status: "unsupported",
              note: "Prefix the ids and queue names, or connect a schema of each tenant.",
              href: `${bullmq}/docs/gitbook/guide/postgresql.md?plain=1#L199-L225`,
            },
          },
        },
        {
          id: "scope-in-handler",
          title: "Scope in the handler",
          description:
            "Give a handler the scope of its job, rather than a field that the application adds to every payload.",
          cells: {
            kern: { status: "supported", note: "`job.scope`.", href: "/tasks/scopes" },
            graphile: {
              status: "external",
              note: "`wrapTask` of graphile-worker-tasks runs the handler in the context of the tenant that the wrapper stores in the payload.",
              href: `${graphileTasks}/README.md?plain=1#L160-L235`,
            },
            pgBoss: {
              status: "limited",
              note: "A job fetched with `includeMetadata` has the id of its `group`.",
              href: `${pgBoss}/docs/api/jobs.md?plain=1#L476-L512`,
            },
            bullmq: { status: "unsupported", note: "A job has no scope." },
          },
        },
        {
          id: "tenant-administration",
          title: "Manage the jobs of one scope",
          description: "Count, retry, or delete the jobs of one scope.",
          cells: {
            kern: {
              status: "supported",
              note: "Counts of jobs by scope; a `jobs` instance of a scope retries and deletes the jobs of that scope.",
              href: "/operations/monitoring#inspect-one-scope",
            },
            graphile: {
              status: "limited",
              note: "Filter the `jobs` view by a prefix of the key or the queue name.",
              href: `${graphile}/website/docs/jobs-view.md?plain=1#L35-L56`,
            },
            pgBoss: {
              status: "limited",
              note: "`findJobs` by a field of the payload, and the other calls by job id.",
              href: `${pgBoss}/docs/api/jobs.md?plain=1#L893-L962`,
            },
            bullmq: {
              status: "limited",
              note: "The calls of a queue, with a queue of each tenant.",
              href: `${bullmq}/docs/gitbook/guide/jobs/getters.md?plain=1#L8-L20`,
            },
          },
        },
        {
          id: "tenant-schedules",
          title: "A schedule for each scope",
          description:
            "At each occurrence, read the current list of scopes and enqueue a job for each of them.",
          research: research("schedules.md#a-recurring-job-for-each-tenant"),
          cells: {
            kern: {
              status: "supported",
              note: "`scopes` of a schedule.",
              href: "/tasks/schedules#run-a-schedule-for-each-tenant",
            },
            graphile: {
              status: "limited",
              note: "A recurring job enqueues the job of each tenant.",
              href: `${graphile}/website/docs/cron.md?plain=1#L28-L35`,
            },
            pgBoss: {
              status: "limited",
              note: "The application creates a separate schedule for each tenant, with a different schedule `key` for each.",
              href: `${pgBoss}/docs/api/scheduling.md?plain=1#L143-L145`,
            },
            bullmq: {
              status: "limited",
              note: "The application upserts a job scheduler for each tenant.",
              href: `${bullmq}/docs/gitbook/guide/job-schedulers/README.md?plain=1#L93-L110`,
            },
          },
        },
      ],
    },
    {
      id: "schedules",
      title: "Recurring jobs",
      features: [
        {
          id: "cron",
          title: "Cron schedules",
          description:
            "Enqueue jobs on a cron calendar, once for each occurrence however many workers run the schedule.",
          cells: {
            kern: { status: "supported", note: "UTC calendars.", href: "/tasks/schedules" },
            graphile: {
              status: "supported",
              note: "A crontab in UTC.",
              href: `${graphile}/website/docs/cron.md?plain=1#L17-L26`,
            },
            pgBoss: {
              status: "supported",
              note: "`schedule`.",
              href: `${pgBoss}/docs/api/scheduling.md?plain=1#L1-L29`,
            },
            bullmq: {
              status: "supported",
              note: "`upsertJobScheduler`.",
              href: `${bullmq}/docs/gitbook/guide/job-schedulers/README.md?plain=1#L103-L110`,
            },
          },
        },
        {
          id: "time-zones",
          title: "Time zones",
          description: "Run a schedule in a local time zone.",
          cells: {
            kern: {
              status: "unsupported",
              note: "Schedules run in UTC.",
              plan: backlog("schedule-extensions.md"),
            },
            graphile: {
              status: "limited",
              note: "A crontab runs in UTC; a `match` function of a cron item can compute local times.",
              href: `${graphile}/website/docs/cron.md?plain=1#L228-L236`,
            },
            pgBoss: {
              status: "supported",
              note: "`tz`.",
              href: `${pgBoss}/docs/api/scheduling.md?plain=1#L132-L141`,
            },
            bullmq: {
              status: "supported",
              note: "`tz`.",
              href: `${bullmq}/docs/gitbook/guide/job-schedulers/repeat-options.md?plain=1#L233-L250`,
            },
          },
        },
        {
          id: "catch-up",
          title: "Recovery of missed occurrences",
          description:
            "After downtime, recover the occurrences that a schedule missed within a set window.",
          research: research("schedules.md#recovery-of-a-recurring-job"),
          cells: {
            kern: {
              status: "supported",
              note: "`catchUp` enqueues one job for all the occurrences missed within its window.",
              href: "/tasks/schedules#recover-missed-occurrences",
            },
            graphile: {
              status: "supported",
              note: "A backfill enqueues each occurrence missed within its period.",
              href: `${graphile}/website/docs/cron.md?plain=1#L86-L88`,
            },
            pgBoss: {
              status: "limited",
              note: "`missed: 'once'` enqueues one job for the latest missed occurrence, without a window.",
              href: `${pgBoss}/docs/api/scheduling.md?plain=1#L89-L115`,
            },
            bullmq: {
              status: "unsupported",
              note: "The pending job of a scheduler runs late once, and the scheduler computes the next occurrence from the time that job ran.",
              href: `${bullmq}/src/classes/job-scheduler.ts#L186-L203`,
            },
          },
        },
        {
          id: "runtime-schedules",
          title: "Schedules added at run time",
          description:
            "Create, change, and remove schedules while the application runs, without a deploy.",
          cells: {
            kern: {
              status: "unsupported",
              note: "Schedules are listed in the manifest of a worker.",
              href: "/tasks/schedules",
              plan: backlog("schedule-extensions.md"),
            },
            graphile: {
              status: "unsupported",
              note: "A worker reads its crontab when it starts.",
              href: `${graphile}/website/docs/cron.md?plain=1#L204-L211`,
            },
            pgBoss: {
              status: "supported",
              note: "`schedule` and `unschedule`.",
              href: `${pgBoss}/docs/api/scheduling.md?plain=1#L117-L255`,
            },
            bullmq: {
              status: "supported",
              note: "`upsertJobScheduler` and `removeJobScheduler`.",
              href: `${bullmq}/docs/gitbook/guide/job-schedulers/manage-job-schedulers.md?plain=1#L1-L20`,
            },
          },
        },
        {
          id: "rrule",
          title: "RRULE schedules",
          description: "Run a schedule by an iCalendar recurrence rule.",
          cells: {
            kern: { status: "unsupported", plan: backlog("schedule-extensions.md") },
            graphile: {
              status: "limited",
              note: "A `match` function of a cron item can evaluate a recurrence rule.",
              href: `${graphile}/website/docs/cron.md?plain=1#L228-L236`,
            },
            pgBoss: {
              status: "supported",
              href: `${pgBoss}/docs/api/scheduling.md?plain=1#L31-L87`,
            },
            bullmq: {
              status: "limited",
              note: "A custom `repeatStrategy`, which the documentation of BullMQ shows with the rrule package.",
              href: `${bullmq}/docs/gitbook/guide/job-schedulers/repeat-strategies.md?plain=1#L426-L480`,
            },
          },
        },
      ],
    },
    {
      id: "recovery",
      title: "Retries and recovery",
      features: [
        {
          id: "retry-backoff",
          title: "Configurable retries",
          description: "Set the attempts and the backoff of the retries of a task or a job.",
          cells: {
            kern: {
              status: "supported",
              note: "`maxAttempts` and `backoff`: exponential, fixed, or a function.",
              href: "/workers/retries",
            },
            graphile: {
              status: "limited",
              note: "`maxAttempts`, with a fixed exponential backoff.",
              href: `${graphile}/website/docs/exponential-backoff.md?plain=1#L6-L11`,
            },
            pgBoss: {
              status: "supported",
              note: "`retryLimit`, `retryDelay`, `retryBackoff`, and `retryDelayMax`.",
              href: `${pgBoss}/docs/api/queues.md?plain=1#L81-L97`,
            },
            bullmq: {
              status: "supported",
              note: "`attempts` and `backoff`: fixed, exponential, or a function.",
              href: `${bullmq}/docs/gitbook/guide/retrying-failing-jobs.md?plain=1#L14-L25`,
            },
          },
        },
        {
          id: "crash-recovery",
          title: "Jobs of a crashed worker run again",
          description:
            "Run the jobs of a worker that died again, automatically, after a timeout that the application sets.",
          research: research("leases.md#jobs-of-a-dead-worker"),
          cells: {
            kern: {
              status: "supported",
              note: "A lease, 60 seconds by default.",
              href: "/workers/leases",
            },
            graphile: {
              status: "limited",
              note: "A job stays locked for 4 hours, unless `force_unlock_workers` unlocks it; Worker Pro, a proprietary preset, unlocks the jobs of a worker whose heartbeats stop.",
              href: `${graphile}/website/docs/pro/recovery.md?plain=1#L6-L17`,
            },
            pgBoss: {
              status: "supported",
              note: "A heartbeat that a queue or a job enables, or else the expiration, 15 minutes by default.",
              href: `${pgBoss}/docs/api/queues.md?plain=1#L99-L146`,
            },
            bullmq: {
              status: "supported",
              note: "A lock of 30 seconds and a check of stalled jobs.",
              href: `${bullmq}/docs/gitbook/guide/jobs/stalled.md?plain=1#L13-L17`,
            },
          },
        },
        {
          id: "long-handlers",
          title: "Long handlers keep their job",
          description:
            "Run a handler longer than the crash timeout, while its worker keeps extending the lease or lock of the job.",
          research: research("leases.md#jobs-of-a-dead-worker"),
          cells: {
            kern: { status: "supported", href: "/workers/leases" },
            graphile: {
              status: "unsupported",
              note: "A job that runs longer than 4 hours can be unlocked and run again.",
              href: `${graphile}/src/sql/resetLockedAt.ts#L18-L28`,
            },
            pgBoss: {
              status: "supported",
              note: "With `heartbeatSeconds`, up to the expiration, at most 24 hours.",
              href: `${pgBoss}/docs/api/workers.md?plain=1#L168-L183`,
            },
            bullmq: {
              status: "supported",
              note: "The worker renews the lock.",
              href: `${bullmq}/src/classes/lock-manager.ts#L98-L130`,
            },
          },
        },
        {
          id: "restart-recovery",
          title: "Jobs returned when a worker restarts",
          description:
            "Run again at once the jobs that a worker held when it died, as soon as it restarts with the same identity.",
          research: research("leases.md#jobs-of-a-dead-worker"),
          cells: {
            kern: {
              status: "supported",
              note: "The same `id` at each start.",
              href: "/workers/leases#return-the-jobs-of-a-restarted-worker-at-once",
            },
            graphile: {
              status: "limited",
              note: "The application keeps the pool ids of each worker, and passes those of a crashed worker to `force_unlock_workers`.",
              href: `${graphile}/website/docs/admin-functions.md?plain=1#L91-L125`,
            },
            pgBoss: {
              status: "unsupported",
              note: "The jobs wait for their heartbeat timeout or expiration.",
              href: `${pgBoss}/docs/api/queues.md?plain=1#L105-L127`,
            },
            bullmq: {
              status: "unsupported",
              note: "The jobs wait for the check of stalled jobs.",
              href: `${bullmq}/src/classes/worker.ts#L346-L348`,
            },
          },
        },
        {
          id: "fencing",
          title: "Stale workers cannot finish jobs",
          description:
            "Keep a worker that lost its job, such as after a timeout, from completing or failing it once another worker may run it.",
          research: research("leases.md#a-worker-that-lost-its-job"),
          cells: {
            kern: { status: "supported", note: "A claim of each run.", href: "/workers/leases" },
            graphile: {
              status: "unsupported",
              note: "A worker fails a job only while it holds the lock of the job, but completes a job by its id alone.",
              href: `${graphile}/src/sql/completeJobs.ts#L51-L85`,
            },
            pgBoss: {
              status: "supported",
              note: "`work` settles a job by the retry count of its attempt.",
              href: `${pgBoss}/docs/api/jobs.md?plain=1#L764-L777`,
            },
            bullmq: {
              status: "supported",
              note: "A lock token.",
              href: `${bullmq}/src/postgres/migrations/0010_obliterate_finalization_lock.sql#L52-L62`,
            },
          },
        },
        {
          id: "abort-on-loss",
          title: "Abort when a job is lost",
          description:
            "Abort the signal of a handler when its worker loses the job, not only when the worker stops.",
          research: research("leases.md#a-worker-that-lost-its-job"),
          cells: {
            kern: { status: "supported", href: "/workers/handlers#stop-long-handlers" },
            graphile: {
              status: "unsupported",
              note: "Only a shutdown aborts `helpers.abortSignal`.",
              href: `${graphile}/website/docs/tasks.md?plain=1#L216-L233`,
            },
            pgBoss: {
              status: "supported",
              note: "At the expiration of a job, and with heartbeats also when the job is taken from the worker, cancelled, or deleted.",
              href: `${pgBoss}/docs/api/workers.md?plain=1#L337-L347`,
            },
            bullmq: {
              status: "limited",
              note: "A failed renewal of a lock emits `lockRenewalFailed`, on which the application can call `cancelJob`.",
              href: `${bullmq}/src/classes/lock-manager.ts#L64-L77`,
            },
          },
        },
        {
          id: "terminal-error",
          title: "Fail for good from a handler",
          description: "Fail a job from its handler without further retries.",
          research: research("tasks.md#terminal-errors-and-retry-delays-from-a-handler"),
          cells: {
            kern: {
              status: "supported",
              note: "`TerminalError`.",
              href: "/workers/retries#decide-in-the-handler",
            },
            graphile: {
              status: "unsupported",
              note: "A handler that throws retries until its last attempt.",
              href: `${graphile}/website/docs/error-handling.md?plain=1#L11-L15`,
            },
            pgBoss: {
              status: "limited",
              note: "A batch handler with `perJobResults` returns the status `deadletter` of a job.",
              href: `${pgBoss}/docs/api/workers.md?plain=1#L28-L52`,
            },
            bullmq: {
              status: "supported",
              note: "`UnrecoverableError`.",
              href: `${bullmq}/docs/gitbook/patterns/stop-retrying-jobs.md?plain=1#L1-L14`,
            },
          },
        },
        {
          id: "retry-delay",
          title: "Retry delay from a handler",
          description:
            "Retry a job after a delay that its handler chooses, such as from a `Retry-After` header.",
          research: research("tasks.md#terminal-errors-and-retry-delays-from-a-handler"),
          cells: {
            kern: {
              status: "supported",
              note: "`RetryError`.",
              href: "/workers/retries#decide-in-the-handler",
            },
            graphile: { status: "unsupported", href: `${graphile}/src/sql/failJobs.ts#L42-L57` },
            pgBoss: { status: "unsupported", href: `${pgBoss}/docs/api/queues.md?plain=1#L81-L97` },
            bullmq: {
              status: "supported",
              note: "`moveToDelayed` with `DelayedError`, or a backoff function of the error.",
              href: `${bullmq}/docs/gitbook/patterns/process-step-jobs.md?plain=1#L183-L210`,
            },
          },
        },
        {
          id: "graceful-shutdown",
          title: "Graceful shutdown",
          description:
            "Stop taking jobs, let the running handlers end for a while, then abort their signals.",
          research: research("stopping.md#a-job-interrupted-by-stop"),
          cells: {
            kern: { status: "supported", href: "/workers/stopping" },
            graphile: {
              status: "supported",
              note: "`gracefulShutdownAbortTimeout`.",
              href: `${graphile}/website/docs/config.md?plain=1#L272-L279`,
            },
            pgBoss: {
              status: "supported",
              note: "`stop` with a `timeout`, after which `stop` fails the jobs whose handlers still run.",
              href: `${pgBoss}/docs/api/ops.md?plain=1#L39-L87`,
            },
            bullmq: {
              status: "limited",
              note: "`close` waits for the running handlers without a timeout; the application aborts them by `cancelAllJobs` and stops waiting by `close(true)`.",
              href: `${bullmq}/docs/gitbook/guide/workers/graceful-shutdown.md?plain=1#L11-L55`,
            },
          },
        },
        {
          id: "shutdown-keeps-attempt",
          title: "Return interrupted jobs without spending an attempt",
          description:
            "Return a job whose handler a shutdown interrupted to pending without spending its attempt.",
          research: research("stopping.md#a-job-interrupted-by-stop"),
          cells: {
            kern: {
              status: "supported",
              note: "The attempt is kept when the handler throws on the abort while the stop waits for it, and spent when the handler still runs as the stop gives up.",
              href: "/workers/stopping",
            },
            graphile: {
              status: "unsupported",
              note: "A worker counts the attempt when it takes the job.",
              href: `${graphile}/src/sql/getJobs.ts#L244-L251`,
            },
            pgBoss: {
              status: "unsupported",
              note: "`stop` fails the jobs of the handlers that still run at its timeout.",
              href: `${pgBoss}/docs/api/ops.md?plain=1#L60-L62`,
            },
            bullmq: {
              status: "limited",
              note: "When a worker closes without waiting, its job returns once the lock of the job expires, and this stall counts toward `maxStalledCount`.",
              href: `${bullmq}/docs/gitbook/guide/workers/graceful-shutdown.md?plain=1#L55`,
            },
          },
        },
        {
          id: "transactional-handlers",
          title: "Handler writes commit with the job",
          description:
            "Commit the writes of a handler and the completion of its job in one transaction.",
          cells: {
            kern: {
              status: "unsupported",
              note: "Make each handler safe to run again.",
              href: "/workers/handlers#when-a-job-runs-again",
              plan: backlog("transactional-handlers.md"),
            },
            graphile: {
              status: "unsupported",
              href: `${graphile}/website/docs/tasks.md?plain=1#L263-L284`,
            },
            pgBoss: {
              status: "supported",
              note: "`transactional: true` of `work`.",
              href: `${pgBoss}/docs/api/workers.md?plain=1#L54-L94`,
            },
            bullmq: {
              status: "unsupported",
              href: `${bullmq}/src/postgres/migrations/0010_obliterate_finalization_lock.sql#L25-L60`,
            },
          },
        },
      ],
    },
    {
      id: "failures",
      title: "Failures",
      features: [
        {
          id: "failed-jobs",
          title: "Failed jobs kept",
          description:
            "Keep a job that failed for good with its error until it is deleted or retried.",
          cells: {
            kern: {
              status: "supported",
              href: "/operations/managing-jobs#find-out-why-a-job-failed",
            },
            graphile: {
              status: "supported",
              href: `${graphile}/website/docs/scaling.md?plain=1#L28-L43`,
            },
            pgBoss: {
              status: "supported",
              note: "Until `deleteAfterSeconds` after it failed, 7 days by default.",
              href: `${pgBoss}/docs/api/jobs.md?plain=1#L681-L688`,
            },
            bullmq: {
              status: "supported",
              note: "Unless `removeOnFail` deletes it.",
              href: `${bullmq}/docs/gitbook/guide/queues/auto-removal-of-jobs.md?plain=1#L5-L18`,
            },
          },
        },
        {
          id: "manual-retry",
          title: "Retry a failed job",
          description: "Run a job that failed for good again.",
          research: research("administration.md#a-retry-of-a-job-that-failed-for-good"),
          cells: {
            kern: {
              status: "supported",
              note: "`retry`, with the full budget of attempts.",
              href: "/operations/managing-jobs#retry-a-failed-job",
            },
            graphile: {
              status: "supported",
              note: "`rescheduleJobs` with fewer attempts or a higher maximum.",
              href: `${graphile}/website/docs/admin-functions.md?plain=1#L59-L89`,
            },
            pgBoss: {
              status: "supported",
              note: "`retry`, with one more attempt.",
              href: `${pgBoss}/docs/api/jobs.md?plain=1#L742-L760`,
            },
            bullmq: {
              status: "supported",
              note: "`retry` and `retryJobs`.",
              href: `${bullmq}/docs/gitbook/guide/jobs/retrying-job.md?plain=1#L1-L35`,
            },
          },
        },
        {
          id: "failure-events",
          title: "Failure callbacks",
          description:
            "Call code of the application in the worker process at each failure of a handler.",
          cells: {
            kern: {
              status: "supported",
              note: "`onError`, which tells a retry from a failure for good.",
              href: "/operations/monitoring#report-errors",
            },
            graphile: {
              status: "supported",
              note: "The events `job:error` and `job:failed`.",
              href: `${graphile}/website/docs/worker-events.md?plain=1#L145-L153`,
            },
            pgBoss: {
              status: "unsupported",
              note: "The `error` event of pg-boss reports the errors of the library, and OpenTelemetry records the errors of handlers.",
              href: `${pgBoss}/docs/api/events.md?plain=1#L1-L20`,
            },
            bullmq: {
              status: "supported",
              note: "The `failed` event of a worker and of `QueueEvents`.",
              href: `${bullmq}/src/classes/worker.ts#L1203-L1236`,
            },
          },
        },
        {
          id: "durable-failure-handling",
          title: "Failure handler as a job",
          description:
            "Add the work after a job fails for good, such as a job of a failure handler, in the transaction that records the failure, also when the worker dies on the last attempt, and retry that work on its own.",
          research: research("terminal-failures.md#work-after-a-job-fails-for-good"),
          cells: {
            kern: { status: "supported", note: "`onFailure`.", href: "/workers/failure-handlers" },
            graphile: {
              status: "unsupported",
              note: "The local event `job:failed` before the failure is recorded, and none for a job of a dead worker.",
              href: `${graphile}/src/worker.ts#L295-L356`,
            },
            pgBoss: {
              status: "supported",
              note: "A copy of the job in the `deadLetter` queue of its queue.",
              href: `${pgBoss}/docs/api/queues.md?plain=1#L69-L71`,
            },
            bullmq: {
              status: "unsupported",
              note: "The `failed` events, which `QueueEvents` reads from the newest one unless it is given an id.",
              href: `${bullmq}/src/postgres/migrations/0010_obliterate_finalization_lock.sql#L137-L190`,
            },
          },
        },
      ],
    },
    {
      id: "dispatch",
      title: "Dispatch",
      features: [
        {
          id: "wake-on-enqueue",
          title: "Wake on enqueue",
          description:
            "Start a new job soon after its enqueue commits, by LISTEN/NOTIFY, rather than at the next poll of an idle worker.",
          research: research("dispatch.md#a-job-that-commits-while-the-workers-are-idle"),
          cells: {
            kern: {
              status: "supported",
              note: "With `notifications` of `migrateJobs`, off by default.",
              href: "/workers/polling#notifications",
            },
            graphile: {
              status: "supported",
              note: "On by default, with polling every 2 seconds.",
              href: `${graphile}/website/docs/faq.md?plain=1#L9-L20`,
            },
            pgBoss: {
              status: "supported",
              note: "With `useListenNotify` of the instance and `notify` of the queue, off by default.",
              href: `${pgBoss}/docs/api/workers.md?plain=1#L284-L316`,
            },
            bullmq: {
              status: "supported",
              note: "On by default.",
              href: `${bullmq}/docs/gitbook/guide/postgresql.md?plain=1#L268-L279`,
            },
          },
        },
        {
          id: "wake-at-run-time",
          title: "Wake when a delayed job is due",
          description:
            "Start a delayed job at its run time by a timer, rather than at the next poll of an idle worker after the job is due.",
          research: research("dispatch.md#a-job-that-becomes-due-later"),
          cells: {
            kern: {
              status: "supported",
              note: "A delayed job or a retry that an idle worker has seen starts at its run time.",
              href: "/workers/polling",
            },
            graphile: {
              status: "unsupported",
              note: "Polling finds the delayed jobs.",
              href: `${graphile}/website/docs/faq.md?plain=1#L22-L32`,
            },
            pgBoss: {
              status: "unsupported",
              note: "Polling finds the delayed jobs.",
              href: `${pgBoss}/docs/api/workers.md?plain=1#L311-L313`,
            },
            bullmq: {
              status: "supported",
              note: "A waiting worker wakes at the next run time of a delayed job.",
              href: `${bullmq}/src/postgres/postgres-queue-backend.ts#L2262-L2287`,
            },
          },
        },
      ],
    },
    {
      id: "setup",
      title: "Database and setup",
      features: [
        {
          id: "schema-name",
          title: "Configurable schema",
          description: "Keep the queue tables in a PostgreSQL schema that you name.",
          cells: {
            kern: {
              status: "supported",
              note: "`schemaName`; each schema is an installation of its own.",
              href: "/getting-started#create-the-schema",
            },
            graphile: {
              status: "supported",
              note: "The `schema` option, `graphile_worker` by default.",
              href: `${graphile}/website/docs/config.md?plain=1#L364-L370`,
            },
            pgBoss: {
              status: "supported",
              note: "The `schema` option, `pgboss` by default.",
              href: `${pgBoss}/docs/api/constructor.md?plain=1#L90-L106`,
            },
            bullmq: {
              status: "supported",
              note: "The `schema` of the connection, `bullmq` by default; with a `pg.Pool` of the application, set its `search_path` instead.",
              href: `${bullmq}/docs/gitbook/guide/postgresql.md?plain=1#L199-L225`,
            },
          },
        },
        {
          id: "deploy-migrations",
          title: "Migrations as a deploy step",
          description:
            "Migrate the schema of the queue in a deploy step, while producers and workers only check that it is up to date.",
          research: research("migrations.md#migrating-the-schema"),
          cells: {
            kern: {
              status: "supported",
              note: "`migrateJobs`; a worker takes no jobs until the schema is up to date.",
              href: "/getting-started#create-the-schema",
            },
            graphile: {
              status: "limited",
              note: "`runMigrations` migrates the schema in a deploy step, but `run`, `runOnce`, and `makeWorkerUtils` migrate it too when they start.",
              href: `${graphile}/website/docs/library/run.md?plain=1#L32-L38`,
            },
            pgBoss: {
              status: "supported",
              note: "`pg-boss migrate` migrates the schema, and `migrate: false` makes `start` reject a schema that needs a migration.",
              href: `${pgBoss}/docs/api/constructor.md?plain=1#L175-L179`,
            },
            bullmq: {
              status: "limited",
              note: "`runMigrations` migrates the schema; a queue or a worker rejects a schema that is missing or needs a newer major version, not one that lacks later migrations.",
              href: `${bullmq}/docs/gitbook/guide/postgresql.md?plain=1#L227-L266`,
            },
          },
        },
        {
          id: "migrations-in-app-transaction",
          title: "Migration in your transaction",
          description:
            "Migrate the schema of the queue in a transaction of the application, such as of its own migrations.",
          research: research("migrations.md#migrating-the-schema"),
          cells: {
            kern: {
              status: "supported",
              note: "`migrateJobs` on a `Database` of kern-orm or kern-db, or on Orchid ORM, runs in the current transaction of that database.",
              href: "/database-clients#kern-orm-and-kern-db",
            },
            graphile: {
              status: "external",
              note: "`runMigrations` of graphile-worker-orchid runs in the current transaction of Orchid ORM.",
              href: `${graphileOrchid}/README.md?plain=1#L33-L41`,
            },
            pgBoss: {
              status: "limited",
              note: "`getMigrationPlans` returns a migration plan that begins and commits its own transaction.",
              href: `${pgBoss}/docs/api/utils.md?plain=1#L1-L45`,
            },
            bullmq: {
              status: "unsupported",
              note: "`runMigrations` begins and commits its own transaction on the client that it is given.",
              href: `${bullmq}/src/postgres/migrator.ts#L207-L240`,
            },
          },
        },
        {
          id: "other-clients",
          title: "Clients other than node-postgres",
          description:
            "Run producers and workers on a PostgreSQL client other than node-postgres, such as postgres.js.",
          research: research("database-clients.md#the-client-of-the-worker"),
          cells: {
            kern: {
              status: "supported",
              note: "Workers run on postgres.js or node-postgres, and producers on any client that runs parameterized SQL.",
              href: "/database-clients",
            },
            graphile: {
              status: "unsupported",
              note: "Workers and `addJob` run on node-postgres; graphile-worker-orchid enqueues through Orchid ORM, also on postgres.js.",
              href: `${graphile}/package.json#L59`,
            },
            pgBoss: {
              status: "supported",
              note: "Producers run on adapters of Knex, Kysely, Drizzle, and Prisma, also over postgres.js. Workers run on node-postgres, Bun SQL, PGlite, or an `executeSql` object that the application writes for another client.",
              href: `${pgBoss}/docs/database-backends.md?plain=1#L280-L375`,
            },
            bullmq: {
              status: "unsupported",
              note: "Producers and workers run on node-postgres.",
              href: `${bullmq}/docs/gitbook/guide/postgresql.md?plain=1#L166-L197`,
            },
          },
        },
        {
          id: "bun",
          title: "Bun",
          description: "Run producers and workers on Bun, as documented and tested.",
          cells: {
            kern: {
              status: "supported",
              note: "Bun 1.4 or newer.",
              href: "/getting-started#install",
            },
            graphile: {
              status: "unsupported",
              note: "Its requirements name Node.js alone, and its CI runs on Node.js.",
              href: `${graphile}/website/docs/requirements.md?plain=1#L6-L7`,
            },
            pgBoss: {
              status: "supported",
              note: "Documented, with a CI job on Bun and an adapter of Bun SQL.",
              href: `${pgBoss}/.github/workflows/ci.yml#L95-L126`,
            },
            bullmq: {
              status: "limited",
              note: "Documented for the package, but its tests of the PostgreSQL backend run on Node.js alone.",
              href: `${bullmq}/vitest.bun.config.ts#L27-L31`,
            },
          },
        },
      ],
    },
    {
      id: "operations",
      title: "Administration and monitoring",
      features: [
        {
          id: "inspect-jobs",
          title: "Inspect jobs",
          description: "List and read jobs by state, task, or id through a documented API or view.",
          cells: {
            kern: {
              status: "supported",
              note: "The table `job`, from SQL.",
              href: "/operations/managing-jobs#find-out-why-a-job-failed",
            },
            graphile: {
              status: "supported",
              note: "The view `graphile_worker.jobs`, without payloads.",
              href: `${graphile}/website/docs/jobs-view.md?plain=1#L35-L65`,
            },
            pgBoss: {
              status: "supported",
              note: "`findJobs` and `getJobById`.",
              href: `${pgBoss}/docs/api/jobs.md?plain=1#L893-L962`,
            },
            bullmq: {
              status: "supported",
              note: "`getJobs` and `getJob`.",
              href: `${bullmq}/docs/gitbook/guide/jobs/getters.md?plain=1#L8-L20`,
            },
          },
        },
        {
          id: "delete-pending",
          title: "Cancel pending jobs",
          description: "Delete pending jobs by id or by key.",
          research: research("administration.md#deleting-the-pending-job-of-a-key"),
          cells: {
            kern: {
              status: "supported",
              note: "`delete` and `deletePending`.",
              href: "/operations/managing-jobs#delete-pending-jobs",
            },
            graphile: {
              status: "supported",
              note: "`remove_job` by key, and `completeJobs` by id.",
              href: `${graphile}/website/docs/job-key.md?plain=1#L129-L135`,
            },
            pgBoss: {
              status: "limited",
              note: "`cancel` and `deleteJob` by id, and `deleteQueuedJobs` of a whole queue; for a key, find the ids by `findJobs` first.",
              href: `${pgBoss}/docs/api/jobs.md?plain=1#L549-L569`,
            },
            bullmq: {
              status: "limited",
              note: "`remove` by id, and `drain` and `clean` of a whole queue; for a deduplication id, find the id of its job by `getDeduplicationJobId` first.",
              href: `${bullmq}/docs/gitbook/guide/jobs/deduplication.md?plain=1#L577-L590`,
            },
          },
        },
        {
          id: "backlog-stats",
          title: "Backlog statistics",
          description:
            "Count the waiting, delayed, running, and failed jobs of each task or queue by a documented API or view.",
          cells: {
            kern: {
              status: "supported",
              note: "The view `job_summary`.",
              href: "/operations/monitoring#watch-the-backlog",
            },
            graphile: {
              status: "limited",
              note: "Group the `jobs` view in SQL of the application.",
              href: `${graphile}/website/docs/jobs-view.md?plain=1#L13-L56`,
            },
            pgBoss: {
              status: "supported",
              note: "`getQueueStats` returns statistics that the monitor of pg-boss refreshes.",
              href: `${pgBoss}/docs/api/queues.md?plain=1#L205-L259`,
            },
            bullmq: {
              status: "supported",
              note: "`getJobCounts`.",
              href: `${bullmq}/docs/gitbook/guide/jobs/getters.md?plain=1#L8-L20`,
            },
          },
        },
        {
          id: "backlog-age",
          title: "Age of the oldest due job",
          description:
            "Read how long the oldest due job has waited for a worker, to alert on workers that fall behind.",
          cells: {
            kern: {
              status: "supported",
              note: "`oldest_due_seconds`, also by priority.",
              href: "/operations/monitoring#watch-the-backlog",
            },
            graphile: {
              status: "limited",
              note: "Query the `run_at` of the `jobs` view.",
              href: `${graphile}/website/docs/jobs-view.md?plain=1#L35-L56`,
            },
            pgBoss: {
              status: "supported",
              note: "`readyOldestSeconds`.",
              href: `${pgBoss}/docs/api/queues.md?plain=1#L237`,
            },
            bullmq: {
              status: "limited",
              note: "Compute it from the oldest waiting job.",
              href: `${bullmq}/docs/gitbook/guide/jobs/getters.md?plain=1#L8-L20`,
            },
          },
        },
        {
          id: "completion-metrics",
          title: "Metrics of completed jobs",
          description: "Count the completed jobs over time.",
          cells: {
            kern: {
              status: "unsupported",
              note: "A worker deletes a completed job.",
              href: "/operations/monitoring#watch-the-backlog",
              plan: backlog("worker-events.md"),
            },
            graphile: {
              status: "limited",
              note: "Count the `job:success` events of each process.",
              href: `${graphile}/website/docs/worker-events.md?plain=1#L139-L160`,
            },
            pgBoss: {
              status: "supported",
              note: "Deltas and histograms of its queue statistics, and OpenTelemetry metrics.",
              href: `${pgBoss}/docs/api/queues.md?plain=1#L262-L301`,
            },
            bullmq: {
              status: "supported",
              note: "`getMetrics` of the workers that record metrics.",
              href: `${bullmq}/docs/gitbook/guide/metrics/README.md?plain=1#L7-L57`,
            },
          },
        },
        {
          id: "worker-health",
          title: "Worker readiness",
          description:
            "Tell whether a worker has started and reaches its database, such as for a health check.",
          cells: {
            kern: {
              status: "supported",
              note: "`ready` and `state`.",
              href: "/operations/monitoring#check-the-health-of-a-worker",
            },
            graphile: {
              status: "limited",
              note: "Follow the events of the worker.",
              href: `${graphile}/website/docs/worker-events.md?plain=1#L62-L160`,
            },
            pgBoss: {
              status: "supported",
              note: "`getWipData` and `getInstances`.",
              href: `${pgBoss}/docs/api/workers.md?plain=1#L349-L374`,
            },
            bullmq: {
              status: "supported",
              note: "`waitUntilReady` and `isRunning`.",
              href: `${bullmq}/src/classes/worker.ts#L564-L568`,
            },
          },
        },
        {
          id: "retention",
          title: "Automatic retention",
          description:
            "Delete completed or failed jobs after a set time or count, without a task of the application.",
          research: research("administration.md#deleting-failed-jobs-in-bulk"),
          cells: {
            kern: {
              status: "limited",
              note: "A worker deletes a completed job, and a task of the application deletes the old failed jobs.",
              href: "/operations/managing-jobs#delete-old-failed-jobs-every-night",
              plan: backlog("retention.md"),
            },
            graphile: {
              status: "limited",
              note: "A worker deletes a completed job, and the application calls `cleanup` to delete every failed job.",
              href: `${graphile}/website/docs/admin-functions.md?plain=1#L127-L172`,
            },
            pgBoss: {
              status: "supported",
              note: "`deleteAfterSeconds` and `retentionSeconds`.",
              href: `${pgBoss}/docs/api/queues.md?plain=1#L148-L158`,
            },
            bullmq: {
              status: "supported",
              note: "`removeOnComplete` and `removeOnFail`.",
              href: `${bullmq}/docs/gitbook/guide/queues/auto-removal-of-jobs.md?plain=1#L5-L30`,
            },
          },
        },
        {
          id: "dashboard",
          title: "Dashboard",
          description: "Inspect and manage jobs in a graphical interface.",
          cells: {
            kern: { status: "unsupported", plan: backlog("dashboard.md") },
            graphile: {
              status: "unsupported",
              href: `${graphile}/website/docs/admin-functions.md?plain=1#L6-L9`,
            },
            pgBoss: {
              status: "external",
              note: "The dashboard package of pg-boss, open source in its repository.",
              href: `${pgBoss}/docs/dashboard.md?plain=1#L1-L17`,
            },
            bullmq: {
              status: "unknown",
              note: "Its documentation names Taskforce.sh, a commercial service, and states no dashboard of the PostgreSQL backend.",
              href: `${bullmq}/docs/gitbook/README.md?plain=1#L75-L76`,
            },
          },
        },
        {
          id: "transfer",
          title: "Transfer from another queue",
          description:
            "Move the pending jobs of another job queue library into this one by a documented tool.",
          cells: {
            kern: {
              status: "supported",
              note: "From Graphile Worker.",
              href: "/migrating/graphile-worker",
            },
            graphile: { status: "unsupported" },
            pgBoss: { status: "unsupported", href: `${pgBoss}/docs/cli.md?plain=1#L20-L32` },
            bullmq: {
              status: "unsupported",
              note: "Its guide from Bull runs the old and new queues side by side.",
              href: `${bullmq}/docs/gitbook/guide/migrations/bull-to-bullmq.md?plain=1#L5-L13`,
            },
          },
        },
      ],
    },
    {
      id: "testing",
      title: "Testing",
      features: [
        {
          id: "test-enqueue",
          title: "Enqueues recorded without a database",
          description:
            "Record the jobs that the code under test enqueues in memory, by a test double of the enqueue API.",
          research: research("testing.md#enqueues-in-a-test-without-a-database"),
          cells: {
            kern: {
              status: "supported",
              note: "`createTestJobs`.",
              href: "/testing/#check-enqueued-jobs",
            },
            graphile: {
              status: "external",
              note: "`createTestJobs` of graphile-worker-tasks.",
              href: `${graphileTasks}/README.md?plain=1#L467-L493`,
            },
            pgBoss: {
              status: "unsupported",
              note: "Its spies observe the jobs of an instance on a database or PGlite.",
              href: `${pgBoss}/docs/api/testing.md?plain=1#L1-L45`,
            },
            bullmq: {
              status: "unsupported",
              href: `${bullmq}/docs/gitbook/guide/connections.md?plain=1#L366-L381`,
            },
          },
        },
        {
          id: "run-handler",
          title: "Run a handler in a test",
          description:
            "Run the handler of a task with a payload and the metadata of a job by a helper of the library.",
          research: research("testing.md#a-handler-in-a-test"),
          cells: {
            kern: {
              status: "supported",
              note: "`runJob` and `runFailure`, with the payload through JSON.",
              href: "/testing/#run-a-handler",
            },
            graphile: {
              status: "external",
              note: "`task.run` of graphile-worker-tasks.",
              href: `${graphileTasks}/README.md?plain=1#L390-L465`,
            },
            pgBoss: { status: "unsupported", href: `${pgBoss}/docs/api/testing.md?plain=1#L1-L45` },
            bullmq: { status: "unsupported", href: `${bullmq}/src/types/processor.ts#L7-L12` },
          },
        },
        {
          id: "run-pending-jobs",
          title: "Run the pending jobs in a test",
          description:
            "Run the jobs that are due in the database until none is left, for an integration test.",
          cells: {
            kern: { status: "unsupported", plan: backlog("testing-helpers.md") },
            graphile: {
              status: "supported",
              note: "`runOnce`.",
              href: `${graphile}/website/docs/library/run.md?plain=1#L23-L30`,
            },
            pgBoss: {
              status: "limited",
              note: "Its spies wait for a job to reach a state, and `TestClock` moves the time.",
              href: `${pgBoss}/docs/api/testing.md?plain=1#L18-L123`,
            },
            bullmq: {
              status: "limited",
              note: "A loop of the application over `getNextJob`.",
              href: `${bullmq}/docs/gitbook/patterns/manually-fetching-jobs.md?plain=1#L1-L45`,
            },
          },
        },
        {
          id: "test-keys",
          title: "Deduplication in tests without a database",
          description: "Merge the enqueues of a key in the test double as the database would.",
          research: research("testing.md#enqueues-in-a-test-without-a-database"),
          cells: {
            kern: { status: "supported", href: "/testing/#check-enqueued-jobs" },
            graphile: {
              status: "external",
              note: "`createTestWorkerUtils` of graphile-worker-orchid.",
              href: `${graphileOrchid}/README.md?plain=1#L159-L199`,
            },
            pgBoss: { status: "unsupported" },
            bullmq: { status: "unsupported" },
          },
        },
        {
          id: "unimplemented-tasks",
          title: "Check for unimplemented tasks",
          description: "Find the tasks that the application defines but no worker implements.",
          cells: {
            kern: {
              status: "supported",
              note: "`findUnimplementedTasks`.",
              href: "/testing/#check-the-manifest",
            },
            graphile: { status: "unsupported", href: `${graphile}/src/sql/getJobs.ts#L230-L251` },
            pgBoss: {
              status: "limited",
              note: "Compare `getQueues` with the workers of `getInstances`.",
              href: `${pgBoss}/docs/api/ops.md?plain=1#L203-L214`,
            },
            bullmq: {
              status: "limited",
              note: "Compare the queues of the application with `getWorkersCount` of each.",
              href: `${bullmq}/src/classes/queue-getters.ts#L613-L615`,
            },
          },
        },
      ],
    },
  ],
})
