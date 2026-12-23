# Changesets

This folder is managed by `@changesets/cli` and stores release notes for pending version changes.
See the [Changesets documentation](https://github.com/changesets/changesets) for the workflow and file format.

## Adding a changeset

- Add one `.changeset/*.md` file for each independently releasable user-visible change.
- Do not add changesets for internal refactors, maintenance, tests, or documentation changes that do not require a package release.
- Choose the SemVer bump from the public contract: `patch` for backward-compatible fixes, `minor` for backward-compatible functionality, and `major` for breaking changes.
- Before 1.0, use `minor` for breaking changes instead of `major`; remove this rule with the 1.0 release.
- Before 1.0, describe only what changed in the library, without instructions to users, such as to stop workers before a migration; remove this rule with the 1.0 release.
- Create `.changeset/<unique-name>.md` with this format:

  ```markdown
  ---
  "kern-jobs": patch
  ---

  Describe the user-visible change.
  ```

- Briefly describe the user-observable change or new capability in the public contract, without implementation details or rationale.
  Prefer a single sentence.
- For a fix, describe the problem users saw, not how the fix works:
  - Avoid: "Compare cache keys by the normalized path instead of the raw argument."
  - Prefer: "Fix stale results when the same file is passed through different relative paths."
- Do not edit the package version or `CHANGELOG.md` by hand, and do not run `changeset version`, `changeset publish`, or the `release` script; the maintainer releases pending changesets, as [Releasing](#releasing) describes.

## Releasing

Run `bun run release` from the repository root on the base branch configured in `.changeset/config.json`, with committed changes pushed to GitHub.
The command versions pending changesets, asks for confirmation, pushes the release commit, and starts `.github/workflows/publish.yml` after CI passes.
The workflow publishes to npm with provenance, pushes tags, and creates GitHub Releases.

Before releasing, configure an npm trusted publisher for `.github/workflows/publish.yml` and its `npm` environment for each published package.
