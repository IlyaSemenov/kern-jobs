# `migrateJobs` sets the notifications, and a call without the option keeps them

`migrateJobs` takes `notifications` and, when a call passes it, sets the modes of the notification triggers after its migrations: `true` enables them, and `false` disables them.
A call without the option, or with `undefined`, keeps the setting that it finds, and a new schema has them off.

```ts
await migrateJobs(driver, { notifications: true })
```

A call states the setting only when it means to change it, so a script or another service of the installation that migrates the schema leaves the setting of the deploy as it is.
An application whose databases must follow its code passes a value at each deploy, such as `notifications: config.notifications ?? false`, so that every database gets the setting of its configuration.
Removing the setting from the configuration then turns the notifications off.
The setting has one source, the modes of the triggers, which the role that migrates sets.
A worker reads them at its start, takes no option of its own, and alters nothing, so it follows the setting from its start, and a change of the setting at its restart.

The design gives up a setting that code states without passing it: an application that omits the option leaves the setting to the history of each database, so two databases migrated by the same code can differ, and removing `notifications: true` from the code leaves the notifications on until a call passes `false`.

## Alternatives

Every call could set the notifications, with a call without the option turning them off.
The code of the deploy would state the setting also without the option: removing it would turn the notifications off, and two databases migrated by the same code would have the same setting.
But every call of `migrateJobs` for a schema would have to pass the same value, so every script that migrates the schema would have to know the setting of the deploy.
A call that omits it, such as of a script of another service, would turn off the notifications that the deploy turned on, without an error.

A function of its own, such as `setJobNotifications(target, enabled)` of `kern-jobs/migrations`, would keep `migrateJobs` to the schema and let a deploy change the setting apart from the migrations.
An application would call two functions at each deploy to keep the setting with its code, where one option of the call that it makes anyway does.

An option of `startWorker` would need no restart of the workers to follow the code.
A worker would then alter the job table, which takes a lock that blocks its writers and requires that the role of the worker own the table, and the producers would pay for notifications by a setting of a worker.
