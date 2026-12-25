import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { shiftDay } from "~/domain/days"
import type { SetInput } from "~/domain/schema"
import { makeServer, type Account, type TestServer } from "./harness"

/** A set where no rep went up is kept in the workout, but it is no personal best, no progress and meets no goal. */

let server: TestServer
let me: Account

beforeEach(async () => {
  server = makeServer()
  me = await server.signUp()
})

afterEach(() => server.close())

const session = async (exercise: string, ...sets: ReadonlyArray<SetInput>) => {
  const workoutId = await me.call("startOpenWorkout", {})

  await me.call("addWorkoutExercise", { workoutId, exercise })
  const { exerciseId } = (await me.call("getWorkout", { workoutId })).exercises[0]!

  for (const set of sets) await me.call("logSet", { workoutId, exerciseId, set })

  await me.call("finishWorkout", { workoutId })

  const detail = await me.call("getWorkout", { workoutId })

  return { exerciseId, records: detail.records, logged: detail.exercises[0]!.sets.length }
}

const points = async (exerciseId: number) =>
  (await me.call("getExerciseProgress", { exerciseId })).progress.points.map((point) => [point.topWeight, point.topReps, point.estimatedOneRepMax])

describe("a set with no reps", () => {
  it("is not a personal best, and stays in the workout", async () => {
    await session("Bench Press", { weight: 80, reps: 5 })
    const failed = await session("Bench Press", { weight: 80, reps: 5 }, { weight: 120, reps: 0 })

    expect(failed.records).toEqual([])
    expect(failed.logged).toBe(2)
    expect(await points(failed.exerciseId)).toEqual([[80, 5, 93.3], [80, 5, 93.3]])
  })

  it("is not the best a later session has to beat, and leaves a session of only failures off the chart", async () => {
    await session("Bench Press", { weight: 80, reps: 5 })
    await session("Bench Press", { weight: 120, reps: 0 })
    const better = await session("Bench Press", { weight: 85, reps: 5 })

    expect(better.records).toEqual([better.exerciseId])
    expect(await points(better.exerciseId)).toEqual([[80, 5, 93.3], [85, 5, 99.2]])
  })

  it("does not move a goal", async () => {
    await session("Bench Press", { weight: 80, reps: 5 })

    const day = new Date().toISOString().slice(0, 10)
    await me.call("createGoal", { day, goal: { metric: "topSet", exercise: "Bench Press", target: 100, targetDay: shiftDay(day, 60) } })
    await session("Bench Press", { weight: 100, reps: 0 })

    expect((await me.call("getGoals", {}))[0]!.current?.value).toBe(80)
  })

  it("still counts when it was a timed carry or cardio", async () => {
    await session("Farmer's Carry", { weight: 30, reps: 0, durationSeconds: 40 })
    const heavier = await session("Farmer's Carry", { weight: 40, reps: 0, durationSeconds: 40 })
    const walk = await session("Walk", { weight: 0, reps: 0, durationSeconds: 1800 })

    expect(heavier.records).toEqual([heavier.exerciseId])
    expect((await points(heavier.exerciseId)).map(([weight]) => weight)).toEqual([30, 40])
    expect(await points(walk.exerciseId)).toHaveLength(1)
  })
})
