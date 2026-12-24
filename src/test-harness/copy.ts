// Second instance of a module in one process, as when an application and one of its packages install separate copies of kern-jobs.

/**
 * Imports a separate instance of the module at a file URL, such as `import.meta.resolve` returns.
 * The modules that it imports stay shared.
 */
export async function importCopy<Module>(url: string): Promise<Module> {
  return (await import(`${url}?copy`)) as Module
}
