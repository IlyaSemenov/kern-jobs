---
"kern-jobs": patch
---

Fix `transferGraphileWorkerJobs` failing when the package manager installs several copies of kern-db, such as in an application that depends on an older version of it.
