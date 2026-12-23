// Links from the comparison matrix of the site to the research and backlog in the repository.

const repository = "https://github.com/IlyaSemenov/kern-jobs/blob/main"

/** Returns the URL of a record of contributing/comparison/ by its path, such as `keys.md#debounce-with-a-bound-on-the-wait`. */
export function research(path: string): string {
  return `${repository}/contributing/comparison/${path}`
}

/** Returns the URL of an item of backlog/ by its path, such as `rate-limits.md`. */
export function backlog(path: string): string {
  return `${repository}/backlog/${path}`
}
