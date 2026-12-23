# Comparison with other projects

- Record a scenario in the file of its topic, under a heading of the scenario.
  - Open the scenario with a sentence of what kern-jobs does.
  - Give each project an item with its name, a link to its issue, documentation, or source, and a verdict.
  - State what the project does in the scenario, such as which jobs run after which events, rather than a judgment such as a loss of jobs, or an instruction to users such as "delete the failed jobs yourself".
  - Cite an issue or a pull request only for behavior of the listed version, such as a missing feature, never for a defect that the listed version fixes.
- Name another project, in contributing/comparison/ and contributing/decisions/, as [Projects](../../comparison.md#projects) lists it, without a link to the project and without a version unless it differs from the listed one; write a record of an issue or a pull request in the past tense.
  List a new project there with its link and the version you checked.
- Do not link contributing/comparison/ back to contributing/architecture/.
- Also record a scenario that another project fails while kern-jobs covers it in a comment of the test that checks the scenario, such as `// Graphile Worker ran jobs of one queue concurrently: <issue URL>`.
- Keep a capability that another project has and kern-jobs lacks, such as `key_strict_fifo` of pg-boss, in the item of [backlog/](../../../backlog.md) that would add it, and move it to contributing/comparison/ when the item is deleted.
- Update the matrix of [docs/comparison.md](../../../docs/comparison.md), whose rows `docs/.vitepress/comparison/jobs.ts` defines, when a record that a row links changes, as the [user documentation conventions](user-documentation.md#site) describe.
- Add a scenario worth comparing that the topics do not cover yet to [Scenarios to compare](../../comparison.md#scenarios-to-compare).
