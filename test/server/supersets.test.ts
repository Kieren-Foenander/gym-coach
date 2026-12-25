import { afterEach, beforeEach, describe, expect, it } from "vitest"
import type { ExercisePrescription } from "~/domain/schema"
import { makeServer, type Account, type TestServer } from "./harness"
import { mcpFor } from "./mcp-client"

/** Supersets in a plan: writing them, and what moving, removing and adding exercises does to them. */

let server: TestServer
let me: Account

beforeEach(async () => {
  server = makeServer()
  me = await server.signUp()
})

afterEach(() => server.close())

const planned = (exercise: string, supersetWithPrevious?: boolean): ExercisePrescription => ({ exercise, sets: 3, repMin: 8, repMax: 12, supersetWithPrevious })

const exercises = async () => (await me.call("getPlan", {}))!.days[0]!.exercises
const day = async () => (await exercises()).map((exercise) => [exercise.exerciseName, exercise.superset])
const idOf = async (name: string) => (await exercises()).find((exercise) => exercise.exerciseName === name)!.id

const build = async (...items: ReadonlyArray<ExercisePrescription>) => {
  const planDayId = await me.call("addPlanDay", { name: "Upper" })

  for (const exercise of items) await me.call("addPlanExercise", { planDayId, exercise })

  return planDayId
}

describe("supersets", () => {
  it("leaves exercises planned before supersets on their own", async () => {
    const planDayId = await build(planned("Squat"))

    // A row written without the column, as every row on a deployed database was.
    server.exec(`INSERT INTO plan_exercises (plan_day_id, exercise_id, position, sets, rep_min, rep_max)
      SELECT ${planDayId}, exercise_id, 1, 3, 5, 5 FROM plan_exercises LIMIT 1`)

    expect(await day()).toEqual([["Squat", null], ["Squat", null]])
  })

  it("joins two exercises and parts them again, touching nothing else", async () => {
    await build(planned("Squat"), planned("Bench Press"), planned("Barbell Row"))
    const row = await idOf("Barbell Row")

    await me.call("updatePlanExercise", { planExerciseId: row, changes: { supersetWithPrevious: true } })
    expect(await day()).toEqual([["Squat", null], ["Bench Press", 1], ["Barbell Row", 1]])

    // A change that does not name the superset, as older builds send, keeps it.
    await me.call("updatePlanExercise", { planExerciseId: row, changes: { sets: 4 } })
    expect((await exercises())[2]).toMatchObject({ sets: 4, superset: 1 })

    await me.call("updatePlanExercise", { planExerciseId: row, changes: { supersetWithPrevious: false } })
    expect(await day()).toEqual([["Squat", null], ["Bench Press", null], ["Barbell Row", null]])
  })

  it("keeps a superset whole when exercises move, and ends one left with a single exercise", async () => {
    await build(planned("Squat"), planned("Bench Press"), planned("Barbell Row", true))

    await me.call("movePlanExercise", { planExerciseId: await idOf("Squat"), direction: "down" })
    expect(await day()).toEqual([["Bench Press", 1], ["Barbell Row", 1], ["Squat", null]])

    await me.call("removePlanExercise", { planExerciseId: await idOf("Bench Press") })
    expect(await day()).toEqual([["Barbell Row", null], ["Squat", null]])
  })

  it("refuses to superset the first exercise, and changes nothing", async () => {
    await build(planned("Squat"), planned("Bench Press"))

    await expect(me.call("updatePlanExercise", { planExerciseId: await idOf("Squat"), changes: { sets: 9, supersetWithPrevious: true } })).rejects.toThrow(/comes first/)
    expect((await exercises())[0]).toMatchObject({ sets: 3, superset: null })
  })

  it("carries the superset into the workout, for a stand-in too", async () => {
    const planDayId = await build(planned("Bench Press"), planned("Barbell Row", true))
    const workoutId = await me.call("startWorkout", { planDayId })

    await me.call("swapExercise", { workoutId, planExerciseId: await idOf("Barbell Row"), exercise: "Lat Pulldown" })
    const detail = await me.call("getWorkout", { workoutId })

    expect(detail.exercises.map((exercise) => [exercise.exerciseName, exercise.target?.superset])).toEqual([["Bench Press", 1], ["Lat Pulldown", 1]])
  })

  it("lets the coach write a plan with supersets, change them and read them back", async () => {
    const mcp = await mcpFor(server, me.email)

    await mcp("create_plan", {
      name: "Upper",
      days: [
        {
          name: "Upper",
          exercises: [
            { exercise: "Squat", sets: 3, repMin: 5, repMax: 5 },
            { exercise: "Bench Press", sets: 3, repMin: 8, repMax: 12 },
            { exercise: "Barbell Row", sets: 3, repMin: 8, repMax: 12, supersetWithPrevious: true },
          ],
        },
      ],
    })
    expect(await mcp("get_overview")).toMatchObject({ plan: { days: [{ exercises: [{ superset: null }, { superset: 1 }, { superset: 1 }] }] } })

    const bench = await idOf("Bench Press")

    expect(await mcp("update_plan_exercise", { planExerciseId: bench, changes: { supersetWithPrevious: true }, reason: "Make it a circuit" })).toMatchObject({
      planExercise: { superset: 1 },
    })
    expect(await day()).toEqual([["Squat", 1], ["Bench Press", 1], ["Barbell Row", 1]])
  })

  it("keeps the current plan when a new one links its first exercise", async () => {
    await build(planned("Squat"))
    const mcp = await mcpFor(server, me.email)

    expect(
      await mcp("create_plan", { name: "New", days: [{ name: "A", exercises: [{ exercise: "Plank", sets: 3, repMin: 30, repMax: 60, supersetWithPrevious: true }] }] }),
    ).toHaveProperty("error")
    expect(await day()).toEqual([["Squat", null]])
  })

  describe("when the database fails part-way", () => {
    const circuit = [planned("Squat"), planned("Leg Press", true), planned("Bench Press"), planned("Barbell Row", true)]
    const joined = [["Squat", 1], ["Leg Press", 1], ["Bench Press", 2], ["Barbell Row", 2]]

    /** Refuses to write the last exercise's row, after the others were written. */
    const refuseLast = async () => {
      server.exec(`CREATE TRIGGER refuse BEFORE UPDATE ON plan_exercises WHEN OLD.id = ${await idOf("Barbell Row")}
        BEGIN SELECT RAISE(ABORT, 'refused'); END`)

      return () => server.exec("DROP TRIGGER refuse")
    }

    it("keeps the day as it was when parting a superset, and a retry parts it", async () => {
      await build(...circuit)
      const allow = await refuseLast()
      const part = async () => me.call("updatePlanExercise", { planExerciseId: await idOf("Leg Press"), changes: { supersetWithPrevious: false } })

      expect(await day()).toEqual(joined)
      await expect(part()).rejects.toThrow()
      expect(await day()).toEqual(joined)

      allow()
      await part()
      expect(await day()).toEqual([["Squat", null], ["Leg Press", null], ["Bench Press", 1], ["Barbell Row", 1]])
    })

    it("keeps the exercise and both supersets when removing it, and a retry removes it", async () => {
      await build(...circuit)
      const allow = await refuseLast()
      const legPress = await idOf("Leg Press")

      await expect(me.call("removePlanExercise", { planExerciseId: legPress })).rejects.toThrow()
      expect(await day()).toEqual(joined)

      allow()
      await me.call("removePlanExercise", { planExerciseId: legPress })
      expect(await day()).toEqual([["Squat", null], ["Bench Press", 1], ["Barbell Row", 1]])
    })
  })
})
