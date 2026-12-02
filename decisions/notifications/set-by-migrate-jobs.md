# Every call of `migrateJobs` sets the notifications

`migrateJobs` takes `notifications` and sets the modes of the notification triggers on every call, after its migrations: `true` enables them, and `false` or a call without the option disables them.

```ts
await migrateJobs(driver, { notifications: true })
```

The code of the deploy states the setting of the installation, and the database follows it: removing the option turns the notifications off, a new database gets the setting of the code that migrates it, and two databases migrated by the same code have the same setting.
The setting has one source, the modes of the triggers, which the role that migrates sets.
A worker reads them at its start, takes no option of its own, and alters nothing, so it follows the setting from its start, and a change of the setting at its restart.

The design gives up callers that differ: every call of `migrateJobs` for a schema must pass the same value, and one that omits the option, such as a script of another service of the installation, turns off the notifications that the deploy turned on, without an error; the workers that start afterwards poll.

## Alternatives

A call without the option could keep the setting that it finds, so that only a call that passes the option changes it.
Callers that differ would not undo each other, and an application could turn the notifications on once, by a script.
But the setting would then be state of the database that no code states: the same deploy would leave two databases with different settings, by their histories, and turning the notifications off would need a release that passes `false` once.

A function of its own, such as `setJobNotifications(target, enabled)` of `kern-jobs/migrations`, would keep `migrateJobs` to the schema and let a deploy change the setting apart from the migrations.
It has the same hidden state, and an application would call two functions at each deploy to keep the setting with its code.

An option of `startWorker` would need no restart of the workers to follow the code.
A worker would then alter the job table, which takes a lock that blocks its writers and requires that the role of the worker own the table, and the producers would pay for notifications by a setting of a worker.
