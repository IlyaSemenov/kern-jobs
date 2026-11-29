// Declarations of the tables and the rows of SQL text of the worker ORM schema.

import { createTableFactory, toSnakeCase } from "kern-orm"

/** Declares a table, or rows of SQL text such as of a common table expression, of the worker ORM schema, mapping each camelCase key to its snake_case column. */
export const { declareTable, declareRows } = createTableFactory({ columnName: toSnakeCase })
