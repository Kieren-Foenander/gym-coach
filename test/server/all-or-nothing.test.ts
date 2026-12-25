import { afterEach, beforeEach, describe, expect, it } from "vitest"
import type { Schema } from "effect"
import { PLAN_TEMPLATES } from "~/domain/templates"
import { makeServer, type Account, type TestServer } from "./harness"
import { mcpFor } from "./mcp-client"

/** A new plan and a past workout are saved whole or not at all, so a retry after an error never finds half of one. */

let server: TestServer
let me: Account

beforeEach(async () => {
  server = makeServer()
  me = await server.signUp()
})

afterEach(() => server.close())

const planned = (exercise: string, supersetWithPrevious = false) => ({ exercise, sets: 3, repMin: 8, repMax: 12, supersetWithPrevious })

const NEW_PLAN = {
  name: "New",
  days: [
    { name: "Upper", exercises: [planned("Bench Press"), planned("Barbell Row", true), planned("Overhead Press")] },
    { name: "Lower", exercises: [planned("Squat"), planned("Leg Press")] },
  ],
} satisfies Schema.JsonObject

const planDays = async () => {
  const plan = await me.call("getPlan", {})

  return plan?.days.map((day) => [day.name, day.exercises.map((exercise) => [exercise.exerciseName, exercise.superset])])
}

/** Refuses a write to a table once it already has `rows` rows, as a database error part of the way would. */
const refuseAfter = (table: string, rows: number) =>
  server.exec(`CREATE TRIGGER refuse BEFORE INSERT ON ${table} WHEN (SELECT COUNT(*) FROM ${table}) >= ${rows}
    BEGIN SELECT RAISE(ABORT, 'refused'); END`)

const count = (from: string) => Number(server.readText(`SELECT CAST(COUNT(*) AS TEXT) FROM ${from}`))

describe("creating a plan", () => {
  it("keeps the old plan when the new one fails part-way, and a retry creates it whole", async () => {
    await me.call("applyTemplate", { templateId: PLAN_TEMPLATES[0]!.id })

    const tool = await mcpFor(server, me.email)
    const before = await me.call("getPlan", {})

    refuseAfter("plan_exercises", count("plan_exercises") + 4)

    expect(await tool("create_plan", NEW_PLAN)).toHaveProperty("error")
    expect(await me.call("getPlan", {})).toEqual(before)
    expect(count("plans")).toBe(1)

    server.exec("DROP TRIGGER refuse")
    await tool("create_plan", NEW_PLAN)

    expect(await planDays()).toEqual([
      ["Upper", [["Bench Press", 1], ["Barbell Row", 1], ["Overhead Press", null]]],
      ["Lower", [["Squat", null], ["Leg Press", null]]],
    ])
    expect(count("plans WHERE status = 'active'")).toBe(1)
  })

  it("keeps to its own rows when another account has newer ones", async () => {
    const tool = await mcpFor(server, me.email)
    const other = await server.signUp()

    await other.call("applyTemplate", { templateId: PLAN_TEMPLATES[0]!.id })
    const theirs = await other.call("getPlan", {})

    await tool("create_plan", NEW_PLAN)

    expect((await planDays())!.map(([name]) => name)).toEqual(["Upper", "Lower"])
    expect(await other.call("getPlan", {})).toEqual(theirs)
  })
})

describe("logging a past workout", () => {
  it("leaves nothing when it fails part-way, and a retry logs it once", async () => {
    const tool = await mcpFor(server, me.email)

    const workout = {
      name: "Morning session",
      exercises: [
        { exercise: "Squat", sets: [{ weight: 100, reps: 5 }, { weight: 100, reps: 4 }] },
        { exercise: "Bench Press", sets: [{ weight: 80, reps: 8 }] },
      ],
    } satisfies Schema.JsonObject

    refuseAfter("workout_sets", 2)

    expect(await tool("log_workout", workout)).toHaveProperty("error")
    expect(await me.call("getCalendar", {})).toEqual([])

    server.exec("DROP TRIGGER refuse")

    const { workoutId } = await tool("log_workout", workout)
    const [logged, ...rest] = await server.coachHistory(me.email)

    expect(rest).toEqual([])
    expect(logged!.id).toBe(workoutId)
    expect(logged!.exercises.map((exercise) => [exercise.exercise, exercise.sets.map((set) => [set.weight, set.reps])])).toEqual([
      ["Squat", [[100, 5], [100, 4]]],
      ["Bench Press", [[80, 8]]],
    ])
  })
})
