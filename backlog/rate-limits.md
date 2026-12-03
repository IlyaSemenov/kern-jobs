# Rate limits

A limit of the starts of a task or a queue per period, such as of `accounts.sync` against a service that answers with `Retry-After`.
No use case yet: a handler throws `RetryError` with the delay of the service instead.

BullMQ limits how often a queue starts jobs across its workers by `setGlobalRateLimit` or the `limiter` of a worker, and a handler can delay its whole queue by `rateLimit` ([docs](https://github.com/taskforcesh/bullmq/blob/v6.7.5/docs/gitbook/guide/rate-limiting.md?plain=1#L1-L85)).
Graphile Worker skips the jobs of given flags by `forbiddenFlags`, on which graphile-worker-rate-limiter, which its documentation names, builds rate limits ([docs](https://github.com/graphile/worker/blob/v0.18.0/website/docs/forbidden-flags.md?plain=1#L1-L33)).
