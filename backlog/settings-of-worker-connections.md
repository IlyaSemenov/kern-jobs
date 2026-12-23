# Settings of worker connections

Which settings the worker sets on its connections instead of requiring them of the application.

- The single statements of the worker run at the default isolation of the connections of the pool, which [must be](../contributing/architecture/postgresql.md#isolation) `READ COMMITTED`.
  Find how they can run at it when `default_transaction_isolation` of the database is higher, and whether an enqueue, which runs in the transaction of the producer, rejects one at another level.
- A server backend finishes and commits the statement of a dead worker unless `client_connection_check_interval` is set on the connection ([Connection failures](../contributing/architecture/postgresql.md#connection-failures)).
  Decide whether the worker sets it.
