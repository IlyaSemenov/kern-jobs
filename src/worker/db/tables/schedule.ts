// Schedule table of the worker ORM schema: the cursor of each schedule.

import { declareTable } from "../base"
import * as t from "../types"

/** Schedule table, whose row keeps the time through which a schedule is evaluated. */
export const schedule = declareTable("schedule", {
  id: t.text.primaryKey(),
  evaluatedThrough: t.epochMilliseconds,
})
