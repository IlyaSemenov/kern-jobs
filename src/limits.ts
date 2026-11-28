// Limits of the values that the API takes and PostgreSQL stores: storable text, the length of text in the bytes that PostgreSQL limits, scopes, counts that statements take as `int`, and priorities that the table stores as `smallint`.

/** Returns the length of a string in bytes of UTF-8, the unit of the limits of names and columns of PostgreSQL. */
export function utf8Length(text: string): number {
  return new TextEncoder().encode(text).length
}

/**
 * Whether a string is storable text: it has no U+0000, which PostgreSQL rejects in text, and no lone surrogate.
 * Encoding as UTF-8 replaces a lone surrogate with U+FFFD, so two different strings, such as two keys, would become one value.
 */
export function isStorableText(text: string): boolean {
  return text.isWellFormed() && !text.includes("\0")
}

/** Requirement of storable text, for error messages. */
export const storableTextRule = "neither U+0000 nor a lone surrogate"

/** Throws `TypeError` for a value that is not storable text, naming it by `name`, such as `key`. */
export function checkStorableText(name: string, value: unknown): asserts value is string {
  if (typeof value !== "string" || !isStorableText(value)) {
    const got = typeof value === "string" ? JSON.stringify(value) : String(value)
    throw new TypeError(`${name} must be a string that has ${storableTextRule}, got ${got}`)
  }
}

/** Longest scope in bytes of UTF-8, the limit of the column `scope`. */
const maxScopeBytes = 128

/**
 * Throws `TypeError` for a scope that is not storable text, and `RangeError` for an empty one, which the table stores for jobs without a scope, or one longer than 128 bytes in UTF-8.
 */
export function checkScope(scope: unknown): asserts scope is string {
  checkStorableText("scope", scope)
  if (scope === "" || utf8Length(scope) > maxScopeBytes) {
    throw new RangeError(`scope must be 1 to ${maxScopeBytes} bytes in UTF-8, got "${scope}"`)
  }
}

/** Largest value of a PostgreSQL `int`. */
const maxInt = 2 ** 31 - 1

/**
 * Checks an option that counts, such as jobs or attempts, and that statements take as a PostgreSQL `int`: throws `RangeError` unless it is an integer from 1 to 2^31 − 1.
 */
export function checkCount(name: string, value: unknown): asserts value is number {
  if (!Number.isInteger(value) || (value as number) < 1 || (value as number) > maxInt) {
    throw new RangeError(`${name} must be an integer from 1 to ${maxInt}, got ${String(value)}`)
  }
}

/** Smallest and largest priority, the range of the PostgreSQL `smallint` that the table stores. */
export const minPriority = -(2 ** 15)
export const maxPriority = 2 ** 15 - 1

/** Throws `RangeError` for a priority that is not an integer from -32768 to 32767. */
export function checkPriority(value: unknown): asserts value is number {
  if (
    !Number.isInteger(value) ||
    (value as number) < minPriority ||
    (value as number) > maxPriority
  ) {
    throw new RangeError(
      `priority must be an integer from ${minPriority} to ${maxPriority}, got ${String(value)}`,
    )
  }
}
