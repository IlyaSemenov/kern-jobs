// Priorities: the column `priority`, the indexes by which a worker claims pending jobs in its order, and the parameter `priority` of the SQL functions `enqueue` and `enqueue_items`, whose merges keep the higher priority.
// The functions take a new parameter, which changes their signatures, so they are recreated rather than replaced, with their owner and privileges; `enqueue` also depends on every column of the table through its ON CONFLICT, so they are dropped before the column is added.

import {
  alterTable,
  createIndex,
  defineFunction,
  defineMigration,
  dropIndex,
  type FunctionParameter,
  recreateFunction,
} from "kern-migrations"

import { checkEnqueue as previousCheckEnqueue } from "./0005_enqueue_function"
import { enqueue as previousEnqueue, enqueueItems as previousEnqueueItems } from "./0007_batches"

/** Definition of the function `check_enqueue`, which checks the arguments of `enqueue` and `enqueue_items` and rejects a priority outside the range of the column. */
export const checkEnqueue = defineFunction(
  previousCheckEnqueue.name,
  { ...previousCheckEnqueue.parameters, priority: "int" },
  `returns void language plpgsql set search_path = pg_catalog, pg_temp as $$
begin
  if task is null then
    raise exception 'task must not be null' using errcode = 'null_value_not_allowed';
  end if;
  -- The suffix names the failure task of a task, whose jobs a terminal failure inserts with a payload of its own, so defineTask rejects such a name too.
  if task like '%:failure' then
    raise exception 'The name of a task must not end with :failure, which names the failure task of a task, got %', task
      using errcode = 'invalid_parameter_value';
  end if;
  -- An unscoped job takes the omitted scope, so that a scope that a query fails to find, such as current_schema() of an empty search path, does not enqueue an unscoped job.
  if scope is null then
    raise exception 'scope must not be null: omit it for an unscoped job' using errcode = 'null_value_not_allowed';
  end if;
  if key_mode is not null and key_mode not in ('replace', 'keep', 'debounce') then
    raise exception 'key_mode must be replace, keep, or debounce, got %', key_mode using errcode = 'invalid_parameter_value';
  end if;
  if delay is not null and run_at is not null then
    raise exception 'Pass either delay or run_at, not both' using errcode = 'invalid_parameter_value';
  end if;
  if key_mode = 'debounce' and (delay is null or max_wait is null or run_at is not null) then
    raise exception 'key_mode debounce takes delay and max_wait, and no run_at' using errcode = 'invalid_parameter_value';
  end if;
  -- NaN is above every number in PostgreSQL, so the upper bound rejects it.
  if not (delay >= 0 and delay <= 1e12) then
    raise exception 'delay must be a number of seconds from 0 to 1e12, got %', delay using errcode = 'invalid_parameter_value';
  end if;
  -- Outside debounce, max_wait is ignored, as in the jobs API.
  if key_mode = 'debounce' and not (max_wait >= 0 and max_wait <= 1e12) then
    raise exception 'max_wait must be a number of seconds from 0 to 1e12, got %', max_wait using errcode = 'invalid_parameter_value';
  end if;
  -- The range of runAt of the jobs API, which also rejects infinity.
  if not (run_at >= '0001-01-01 00:00:00+00' and run_at < '10000-01-01 00:00:00+00') then
    raise exception 'run_at must be a time in the years 1 to 9999, got %', run_at using errcode = 'invalid_parameter_value';
  end if;
  if max_attempts < 1 then
    raise exception 'max_attempts must be an integer from 1 to 2147483647, got %', max_attempts using errcode = 'invalid_parameter_value';
  end if;
  -- The range of the column, smallint.
  if not (priority >= -32768 and priority <= 32767) then
    raise exception 'priority must be an integer from -32768 to 32767, got %', priority using errcode = 'invalid_parameter_value';
  end if;
end
$$`,
)

/** Returns the parameters of a function of `enqueue` with `priority` as the last input parameter, so that a positional call of the previous version keeps its meaning. */
const withPriority = <P extends { id: FunctionParameter; created: FunctionParameter }>({
  id,
  created,
  ...inputs
}: P) => ({
  ...inputs,
  priority: { type: "int", default: "null" } as const,
  id,
  created,
})

/** Definition of the function `enqueue`: a copy of the statement of `insertOne` and `mergeIntoPendingJob` of `sql/enqueue.ts` at this migration, whose test compares the two; a NULL priority takes `0`. */
export const enqueue = defineFunction(
  previousEnqueue.name,
  withPriority(previousEnqueue.parameters),
  `language sql
begin atomic
  select check_enqueue(enqueue.task, enqueue.scope, enqueue.key_mode, enqueue.run_at, enqueue.delay, enqueue.max_wait, enqueue.max_attempts,
                       enqueue.priority);
  insert into job as j (task, scope, queue, key, key_mode, payload, run_at, window_started_at, created_at, max_attempts, priority)
  select enqueue.task, enqueue.scope, enqueue.queue, enqueue.key, n.mode, enqueue.payload,
         case when n.mode = 'debounce' then n.t + make_interval(secs => least(enqueue.delay, enqueue.max_wait))
              else coalesce(enqueue.run_at, n.t + make_interval(secs => coalesce(enqueue.delay, 0))) end,
         n.t, n.t, coalesce(enqueue.max_attempts, 25), coalesce(enqueue.priority, 0)
  from (select statement_timestamp() as t, coalesce(enqueue.key_mode, 'replace') as mode) n
  on conflict (scope, task, key) where state = 'pending' and key is not null and not sealed
  do update set
    key_mode     = excluded.key_mode,
    payload      = case when excluded.key_mode = 'keep' then j.payload else excluded.payload end,
    queue        = case when excluded.key_mode = 'keep' then j.queue else excluded.queue end,
    max_attempts = case when excluded.key_mode = 'keep' then j.max_attempts else excluded.max_attempts end,
    priority     = greatest(j.priority, excluded.priority),
    attempts     = case when excluded.key_mode <> 'keep' and coalesce(enqueue.reset_attempts, false) then 0 else j.attempts end,
    window_started_at = case when excluded.key_mode = 'debounce' and j.key_mode <> 'debounce' then excluded.window_started_at
                             else j.window_started_at end,
    run_at = case
      when excluded.key_mode = 'keep' then j.run_at
      when excluded.key_mode = 'replace' or j.key_mode <> 'debounce' then greatest(j.not_before, excluded.run_at)
      else greatest(j.not_before, j.run_at,
                    least(excluded.window_started_at + make_interval(secs => enqueue.delay),
                          j.window_started_at + make_interval(secs => enqueue.max_wait)))
    end,
    -- Raises for a pending batch of the key.
    max_items    = check_merge(j.task, j.key, j.max_items, null)
  -- xmax = 0 tells an inserted row from an updated one.
  returning j.id, j.xmax = 0;
end`,
)

/** Definition of the function `enqueue_items` of `0007_batches`, whose merge into the open batch keeps the higher priority and whose new jobs take the priority of the enqueue; an open batch that it seals without items keeps its own. */
export const enqueueItems = defineFunction(
  previousEnqueueItems.name,
  withPriority(previousEnqueueItems.parameters),
  `returns setof record language sql
begin atomic
  select check_enqueue(enqueue_items.task, enqueue_items.scope, enqueue_items.key_mode, enqueue_items.run_at, enqueue_items.delay,
                       enqueue_items.max_wait, enqueue_items.max_attempts, enqueue_items.priority);
  select check_items(enqueue_items.key, enqueue_items.key_mode, enqueue_items.items, enqueue_items.max_items);
  -- The oid of the table, bound at the creation of the function, tells the installations of one database apart; JSON keeps a separator in a value from making two keys equal.
  select pg_advisory_xact_lock(hashtextextended(
           json_build_array('kern-jobs:batch', 'job'::regclass::oid, enqueue_items.scope, enqueue_items.task, enqueue_items.key)::text, 0))
  where jsonb_array_length(enqueue_items.items) > 0;
  with n as (
    select s.t, s.mode, jsonb_array_length(enqueue_items.items) as k, coalesce(enqueue_items.priority, 0) as priority,
           case when s.mode = 'debounce' then s.t + make_interval(secs => least(enqueue_items.delay, enqueue_items.max_wait))
                else coalesce(enqueue_items.run_at, s.t + make_interval(secs => coalesce(enqueue_items.delay, 0))) end as run_at
    from (select coalesce(enqueue_items.now, statement_timestamp()) as t, coalesce(enqueue_items.key_mode, 'replace') as mode) s
  ), o as (
    select j.id, j.task, j.key, j.max_items,
           case when jsonb_typeof(j.payload) = 'array' then jsonb_array_length(j.payload) else 0 end as len
    from job j, n
    where j.state = 'pending' and j.scope = enqueue_items.scope and j.task = enqueue_items.task and j.key = enqueue_items.key
      and not j.sealed and n.k > 0
    for update of j
  ), c as (
    -- check_merge raises for a pending job that is not a batch before anything is written.
    select o.id, check_merge(o.task, o.key, o.max_items, enqueue_items.max_items) as max_items, o.len,
           case when o.max_items = enqueue_items.max_items then least(greatest(enqueue_items.max_items - o.len, 0), n.k) else 0 end as fill
    from o, n
  ), resized as (
    -- An open batch of another capacity takes no more items.
    update job j set sealed = true
    from c
    where j.id = c.id and c.max_items <> enqueue_items.max_items
    returning j.id
  ), u as (
    update job j set
      payload = j.payload || coalesce((select jsonb_agg(e.v order by e.i) from jsonb_array_elements(enqueue_items.items) with ordinality e(v, i)
                                       where e.i <= c.fill), '[]'),
      sealed = c.len + c.fill >= c.max_items,
      key_mode = n.mode,
      queue = enqueue_items.queue,
      max_attempts = coalesce(enqueue_items.max_attempts, 25),
      priority = greatest(j.priority, n.priority),
      attempts = case when coalesce(enqueue_items.reset_attempts, false) then 0 else j.attempts end,
      window_started_at = case when n.mode = 'debounce' and j.key_mode <> 'debounce' then n.t else j.window_started_at end,
      -- A full batch is due at once; a partial one takes the run time of a merge of its key mode.
      run_at = case
        when c.len + c.fill >= c.max_items then greatest(j.not_before, n.t)
        when n.mode = 'replace' or j.key_mode <> 'debounce' then greatest(j.not_before, n.run_at)
        else greatest(j.not_before, j.run_at,
                      least(n.t + make_interval(secs => enqueue_items.delay),
                            j.window_started_at + make_interval(secs => enqueue_items.max_wait)))
      end
    from c, n
    where j.id = c.id and c.fill > 0
    returning j.id
  ), r as materialized (
    -- Reading u and resized runs the updates before the insert, so a new partial batch never meets the open batch that they seal.
    select coalesce((select c.fill from c), 0) as fill, (select count(*) from u) + (select count(*) from resized) as updated
  ), chunks as (
    select (e.i - r.fill - 1) / enqueue_items.max_items as ord, jsonb_agg(e.v order by e.i) as payload, count(*) as size
    from r, jsonb_array_elements(enqueue_items.items) with ordinality e(v, i)
    where e.i > r.fill and r.updated >= 0
    group by 1
  ), ins as (
    insert into job as j (task, scope, queue, key, key_mode, payload, run_at, window_started_at, created_at, max_attempts,
                          max_items, sealed, priority)
    select enqueue_items.task, enqueue_items.scope, enqueue_items.queue, enqueue_items.key, n.mode, ch.payload,
           case when ch.size = enqueue_items.max_items then n.t else n.run_at end, n.t, n.t,
           coalesce(enqueue_items.max_attempts, 25), enqueue_items.max_items, ch.size = enqueue_items.max_items, n.priority
    from n, chunks ch
    -- The identity gives the new jobs ids in the order of their items.
    order by ch.ord
    returning j.id
  )
  select x.id, x.created from (
    select u.id, false as created, 0::bigint as ord from u
    union all
    select ins.id, true, ins.id from ins
  ) x
  order by x.ord;
end`,
)

// `enqueue` and `enqueue_items` call `check_enqueue`, so they are dropped before it and created after it.
const [dropEnqueue, createEnqueue] = recreateFunction(previousEnqueue, enqueue)
const [dropEnqueueItems, createEnqueueItems] = recreateFunction(previousEnqueueItems, enqueueItems)
const [dropCheckEnqueue, createCheckEnqueue] = recreateFunction(previousCheckEnqueue, checkEnqueue)

export default defineMigration([
  dropEnqueue,
  dropEnqueueItems,
  dropCheckEnqueue,
  // A column with a constant default rewrites no rows.
  alterTable("job", { addColumns: { priority: "smallint not null default 0" } }),
  // A failure job inserted before the column has a JobFailure without the priority of the failed job, which was 0 as that of every row before the column; only failure tasks have names that end with ":failure".
  {
    up: `update job set payload = jsonb_set(payload, '{job,priority}', '0')
         where task like '%:failure' and jsonb_typeof(payload -> 'job') = 'object' and not ((payload -> 'job') ? 'priority')`,
    // The versions before the column ignore the field.
    down: null,
  },
  // Claiming jobs without a queue, level by level: the peek jumps between the priorities of the index, and a claim reads one priority by run_at.
  dropIndex("job", ["run_at"], {
    name: "job_plain_ready_idx",
    where: "state = 'pending' and queue is null",
  }),
  createIndex("job", ["priority desc", "run_at"], {
    name: "job_plain_ready_idx",
    where: "state = 'pending' and queue is null",
  }),
  // The peek of the queued jobs; the queue scan and the head keep job_queue_ready_idx.
  createIndex("job", ["priority desc", "run_at"], {
    name: "job_queue_priority_idx",
    where: "state = 'pending' and queue is not null",
  }),
  createCheckEnqueue,
  createEnqueueItems,
  createEnqueue,
])
