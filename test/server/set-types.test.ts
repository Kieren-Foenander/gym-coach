import { afterEach, beforeEach, describe, expect, it } from "vitest"
import type { SetType } from "~/domain/sets"
import { makeServer, type Account, type TestServer } from "./harness"
import { mcpFor } from "./mcp-client"

/** Warm-ups, drop sets and sets to failure: what each one changes in the numbers the app shows. */

let server: TestServer
let me: Account

beforeEach(async () => {
  server = makeServer()
  me = await server.signUp()
})

afterEach(() => server.close())

type Logged = readonly [weight: number, reps: number, type?: SetType]

/** An open workout with these squat sets, finished unless told otherwise. */
const squat = async (sets: ReadonlyArray<Logged>, finish = true) => {
  const workoutId = await me.call("startOpenWorkout", {})

  await me.call("addWorkoutExercise", { workoutId, exercise: "Squat" })
  const { exerciseId } = (await me.call("getWorkout", { workoutId })).exercises[0]!

  for (const [weight, reps, type] of sets) await me.call("logSet", { workoutId, exerciseId, set: { weight, reps, type } })

  if (finish) await me.call("finishWorkout", { workoutId })

  return { workoutId, exerciseId }
}

describe("set types", () => {
  it("leaves warm-ups out of the volume and set counts everywhere, and keeps them in the workout", async () => {
    const { workoutId } = await squat([[60, 10, "warmup"], [100, 5], [80, 10, "drop"], [100, 4, "failure"]])
    const volume = 100 * 5 + 80 * 10 + 100 * 4
    const history = await me.call("getHistory", {})
    const today = await me.call("getToday", {})

    expect(history.totals).toEqual({ workouts: 1, sets: 3, volume })
    expect(history.workouts[0]).toMatchObject({ setCount: 3, volume })
    expect(today.today.recentWorkouts[0]).toMatchObject({ setCount: 3, volume })
    expect(today.activity[0]).toMatchObject({ volume })
    expect((await me.call("getWorkout", { workoutId })).exercises[0]!.sets.map((set) => set.type)).toEqual(["warmup", "working", "drop", "failure"])
  })

  it("leaves warm-ups off the progress chart", async () => {
    const { exerciseId } = await squat([[140, 1, "warmup"], [100, 5]])

    await squat([[60, 10, "warmup"]])

    const { progress } = await me.call("getExerciseProgress", { exerciseId })

    // The session of warm-ups only has no point.
    expect(progress.points).toHaveLength(1)
    expect(progress.points[0]).toMatchObject({ topWeight: 100, topReps: 5, volume: 500, sets: 1 })
  })

  it("gives no personal best for a warm-up, and is not held back by an earlier one", async () => {
    await squat([[150, 5, "warmup"], [100, 5]])

    const beaten = await squat([[105, 5]])
    const notBeaten = await squat([[200, 5, "warmup"], [100, 5]])

    expect((await me.call("getWorkout", { workoutId: beaten.workoutId })).records).toEqual([beaten.exerciseId])
    expect((await me.call("getWorkout", { workoutId: notBeaten.workoutId })).records).toEqual([])
  })

  it("shows last time's sets without the warm-ups, and reaches back past a session with nothing else", async () => {
    await squat([[60, 10, "warmup"], [100, 5], [70, 12, "drop"]])
    await squat([[60, 10, "warmup"]])

    const { workoutId } = await squat([[60, 10, "warmup"]], false)
    const { previous } = (await me.call("getWorkout", { workoutId })).exercises[0]!

    expect(previous.map((set) => [set.weight, set.type])).toEqual([[100, "working"], [70, "drop"]])
  })

  it("applies the progression rule to the plan's sets only", async () => {
    const planDayId = await me.call("addPlanDay", { name: "Legs" })

    await me.call("addPlanExercise", { planDayId, exercise: { exercise: "Squat", sets: 2, repMin: 5, repMax: 8, targetWeight: 100, increment: 5 } })

    const target = async () => (await me.call("getPlan", {}))!.days[0]!.exercises[0]!.targetWeight

    const session = async (sets: ReadonlyArray<Logged>) => {
      const workoutId = await me.call("startWorkout", { planDayId })
      const { exerciseId } = (await me.call("getWorkout", { workoutId })).exercises[0]!

      for (const [weight, reps, type] of sets) await me.call("logSet", { workoutId, exerciseId, set: { weight, reps, type: type ?? "working" } })

      await me.call("finishWorkout", { workoutId })
    }

    await session([[60, 5, "warmup"], [80, 3, "warmup"], [100, 8], [70, 12, "drop"], [100, 8, "failure"]])
    expect(await target()).toBe(105)

    // Two sessions of warm-ups alone say nothing, so the weight does not drop.
    await session([[60, 5, "warmup"], [80, 3, "warmup"]])
    await session([[60, 5, "warmup"], [80, 3, "warmup"]])
    expect(await target()).toBe(105)
  })

  it("counts sets from before set types as working sets, and takes a set from an older build that names no type", async () => {
    const { workoutId, exerciseId } = await squat([[60, 10, "warmup"]], false)

    // A row written without the column, as every row on a deployed database was.
    server.exec(`INSERT INTO workout_sets (workout_id, exercise_id, set_number, weight, reps, created_at) VALUES (${workoutId}, ${exerciseId}, 2, 100, 5, 1)`)

    const [warmup, old] = (await me.call("getWorkout", { workoutId })).exercises[0]!.sets

    expect(old).toMatchObject({ weight: 100, type: "working" })

    // An older build corrects a warm-up's weight without knowing it is one, so it stays a warm-up.
    await me.call("updateSet", { setId: warmup!.id, set: { weight: 65, reps: 10 } })
    expect((await me.call("getWorkout", { workoutId })).exercises[0]!.sets[0]).toMatchObject({ weight: 65, type: "warmup" })

    await me.call("updateSet", { setId: warmup!.id, set: { weight: 65, reps: 10, type: "working" } })
    expect((await me.call("getWorkout", { workoutId })).exercises[0]!.sets[0]!.type).toBe("working")
  })

  it("lets the coach log set types and read them back", async () => {
    const mcp = await mcpFor(server, me.email)

    await mcp("log_workout", {
      name: "Legs",
      exercises: [
        {
          exercise: "Squat",
          sets: [
            { weight: 60, reps: 10, type: "warmup" },
            { weight: 100, reps: 5 },
            { weight: 70, reps: 12, type: "drop" },
          ],
        },
      ],
    })

    const { workouts } = await mcp("get_training_history")
    const [workout] = await server.coachHistory(me.email)

    expect(workouts).toMatchObject([{ exercises: [{ exercise: "Squat", sets: [{ weight: 60, type: "warmup" }, { weight: 100 }, { weight: 70, type: "drop" }] }] }])
    expect(workout!.exercises[0]!.sets[1]).not.toHaveProperty("type")
    expect(await mcp("get_exercise_progress", { exercise: "Squat" })).toMatchObject({ sessions: [{ topWeight: 100, sets: 2 }] })
    expect(await mcp("log_workout", { name: "Legs", exercises: [{ exercise: "Squat", sets: [{ weight: 60, reps: 10, type: "heavy" }] }] })).toHaveProperty("error")
  })
})
