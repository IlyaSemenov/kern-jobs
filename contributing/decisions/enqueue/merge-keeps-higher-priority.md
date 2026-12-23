# A merge keeps the higher priority

A pending job that takes over the events of another job of its key gets the higher of the two priorities: in every key mode of an enqueue, `keep` too, in an append to a batch, and in the merge of a fail or a requeue.

```sql
on conflict (scope, task, key) where state = 'pending' and key is not null and not sealed
do update set …, priority = greatest(j.priority, excluded.priority)
```

## The rule of the other options

By the rule of the other options, `replace` and `debounce` would take the priority of the new enqueue, and `keep` would leave that of the pending job.
A later background enqueue of a key would then lower a pending urgent job, and the priority of the job would depend on the order in which its events commit.

The cost of the chosen rule is that no enqueue lowers a priority, and no other operation lowers the priority of an existing row.

Graphile Worker overwrites the priority of a pending job in `replace` and `preserve_run_at`, with 0 when the new job gives none; the `upsert` of pg-boss and the `replace` of Oban that lists `:priority` take the priority of the new job, also a lower one.
