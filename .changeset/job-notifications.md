---
"kern-jobs": minor
---

Add `notifications` to `migrateJobs`: with it on, an idle worker starts a new job soon after its enqueue commits rather than at its next poll.
