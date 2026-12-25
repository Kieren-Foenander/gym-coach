import { readdirSync, readFileSync } from "node:fs"
import { describe, expect, it } from "vitest"

/**
 * SQL files can't share an expression, so the one that says whether a day's targets are met is copied into
 * every query that asks it. A copy that differed would send a nudge on a day the app shows as done.
 */

const folder = new URL("../src/server/sql/minis/", import.meta.url)

const copies = readdirSync(folder).flatMap((file) => {
  const sql = readFileSync(new URL(file, folder), "utf8").replace(/\s+/g, " ")

  return (sql.match(/SELECT CASE WHEN COUNT\(\*\) > 0 AND SUM\(.*?FROM json_each\(mini_days\.targets\) t/g) ?? []).map((expression) => ({
    file,
    expression,
  }))
})

describe("whether a day's targets are met", () => {
  it("is asked by the queries that need it", () => {
    expect([...new Set(copies.map(({ file }) => file))].toSorted()).toEqual([
      "days_recompute.sql",
      "days_recompute_open.sql",
      "days_replan.sql",
      "nudge_add.sql",
      "nudge_still_wanted.sql",
    ])
  })

  it.each(copies)("is asked the same way in $file", ({ expression }) => {
    expect(expression).toBe(copies[0]?.expression)
  })
})
