---
"kern-jobs": patch
---

Fix `TerminalError`, `RetryError`, and `BatchItemsError` being handled as ordinary errors, and `instanceof HandlerAbort` being false, when an application loads several copies of kern-jobs, all of this version or later.
