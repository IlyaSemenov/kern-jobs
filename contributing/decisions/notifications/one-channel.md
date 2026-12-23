# One channel, with the schema as the payload

Every installation notifies on the channel `kern_jobs`, and the payload of a notification is the PostgreSQL schema of its job table, which the trigger reads as `TG_TABLE_SCHEMA`; a worker ignores a payload that is not its schema.

The channel is a constant of the trigger function and of the worker, and the payload follows a rename of the schema without a change of either.

The design gives up isolation between the installations of a database: the workers of one get the notifications of the others and drop them by the payload.
Before PostgreSQL 19, a notification wakes most of the listening backends of its database whatever their channels, so a channel of its own would not spare them; from PostgreSQL 19, which wakes only the backends that listen to the channel, it would ([release notes](https://www.postgresql.org/docs/19/release-19.html)).

## Alternatives

A channel named as the schema needs no payload, and an installation gets only its own notifications.
A schema with a common name, such as `jobs` or `events`, would share its channel with the notifications of the application, whose listeners would get those of kern-jobs.

A channel of a prefix and the schema name keeps the isolation without that collision.
A channel is an identifier of at most 63 bytes, as a schema name is, so the prefix leaves no room for a long schema name, and the name would need a hash that SQL and the worker compute alike.
