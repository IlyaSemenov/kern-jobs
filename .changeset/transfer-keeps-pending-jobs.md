---
"kern-jobs": minor
---

Fix `transferGraphileWorkerJobs` overwriting a pending job of the same key, such as one enqueued after the switch, with the older job of Graphile Worker; the report counts such enqueues as `kept`.
