import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { shiftDay } from "~/domain/days"
import { goalPace } from "~/domain/goals"
import type { GoalInput, SetInput } from "~/domain/schema"
import { makeServer, type Account, type TestServer } from "./harness"
import { mcpFor } from "./mcp-client"

/** Goals: what each kind reads from the log, and what the server refuses. */

const DAY = "2026-06-01"

let server: TestServer
let me: Account

/** Moves the clock to noon, this many days after the first. */
const goTo = (days: number) => void vi.setSystemTime(new Date(`${shiftDay(DAY, days)}T12:00:00Z`))

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] })
  goTo(0)
  server = makeServer()
  me = await server.signUp()
})

afterEach(() => {
  server.close()
  vi.useRealTimers()
})

const log = async (exercise: string, sets: ReadonlyArray<SetInput>, account = me) => {
  const workoutId = await account.call("startOpenWorkout", {})

  await account.call("addWorkoutExercise", { workoutId, exercise })
  const { exerciseId } = (await account.call("getWorkout", { workoutId })).exercises[0]!

  for (const set of sets) await account.call("logSet", { workoutId, exerciseId, set })

  await account.call("finishWorkout", { workoutId })
}

const targetDay = shiftDay(DAY, 100)
const create = (goal: Omit<GoalInput, "targetDay">) => me.call("createGoal", { day: DAY, goal: { ...goal, targetDay } })
const onlyGoal = async () => (await me.call("getGoals", {}))[0]!

describe("goals", () => {
  it("follows the heaviest set from the best before it was set, without warm-ups", async () => {
    await log("Squat", [{ weight: 200, reps: 1, type: "warmup" }, { weight: 100, reps: 5 }])
    goTo(1)

    const goal = await me.call("createGoal", { day: shiftDay(DAY, 1), goal: { metric: "topSet", exercise: "Squat", target: 140, targetDay } })

    expect(goal).toMatchObject({ exerciseName: "Squat", startDay: shiftDay(DAY, 1), start: { value: 100 }, current: { value: 100 } })

    goTo(30)
    await log("Squat", [{ weight: 190, reps: 1, type: "warmup" }, { weight: 120, reps: 3 }])
    goTo(31)
    await log("Squat", [{ weight: 90, reps: 5 }])

    expect(await onlyGoal()).toMatchObject({ start: { value: 100 }, current: { value: 120 } })
    expect(goalPace(await onlyGoal(), shiftDay(DAY, 31))).toMatchObject({ state: "onPace", done: 0.5 })
  })

  it("follows an estimated one-rep max from the first session when nothing came before", async () => {
    expect(await create({ metric: "oneRepMax", exercise: "Bench Press", target: 120 })).toMatchObject({ start: null, current: null })

    goTo(5)
    await log("Bench Press", [{ weight: 80, reps: 1 }])
    goTo(9)
    await log("Bench Press", [{ weight: 80, reps: 8 }])

    const goal = await onlyGoal()

    expect(goal.current!.value).toBeGreaterThan(goal.start!.value)
  })

  it("follows a cardio time over a distance, counting longer sessions at their pace", async () => {
    await log("Outdoor Run", [
      { weight: 0, reps: 0, durationSeconds: 1800, distance: 5 },
      // Too short to say anything about 5 km.
      { weight: 0, reps: 0, durationSeconds: 600, distance: 3 },
    ])
    goTo(1)
    await create({ metric: "cardioTime", exercise: "Outdoor Run", distance: 5, target: 1500 })
    expect(await onlyGoal()).toMatchObject({ distance: 5, start: { value: 1800 } })

    goTo(10)
    await log("Outdoor Run", [{ weight: 0, reps: 0, durationSeconds: 3400, distance: 10 }])
    expect(await onlyGoal()).toMatchObject({ current: { value: 1700 } })

    // A watch that stopped just short still counts.
    goTo(12)
    await log("Outdoor Run", [{ weight: 0, reps: 0, durationSeconds: 1594, distance: 4.98 }])
    expect((await onlyGoal()).current!.value).toBe(1600)
  })

  it("follows bodyweight by its latest measurement", async () => {
    await me.call("logMeasurement", { kind: "weight", value: 90 })
    await me.call("logMeasurement", { kind: "waist", value: 95 })
    goTo(1)
    await create({ metric: "weight", target: 80 })
    goTo(20)
    await me.call("logMeasurement", { kind: "weight", value: 87 })
    goTo(21)
    await me.call("logMeasurement", { kind: "weight", value: 88 })

    expect(await onlyGoal()).toMatchObject({ exerciseName: null, start: { value: 90 }, current: { value: 88 } })
  })

  it("changes the target and the date without moving the start", async () => {
    await me.call("logMeasurement", { kind: "weight", value: 90 })
    goTo(1)

    const { id, start, startDay } = await create({ metric: "weight", target: 80 })

    goTo(20)
    const day = shiftDay(DAY, 20)

    expect(await me.call("updateGoal", { goalId: id, day, changes: { target: 82 } })).toMatchObject({ target: 82, targetDay, start, startDay })
    expect(await me.call("updateGoal", { goalId: id, day, changes: { targetDay: shiftDay(DAY, 150) } })).toMatchObject({
      target: 82,
      targetDay: shiftDay(DAY, 150),
      start,
    })

    await me.call("deleteGoal", { goalId: id })
    expect(await me.call("getGoals", {})).toEqual([])
  })

  it("lets a goal whose date has passed have a new target or date", async () => {
    const passed = shiftDay(DAY, 14)
    const { id } = await me.call("createGoal", { day: DAY, goal: { metric: "weight", direction: "down", target: 80, targetDay: passed } })

    goTo(20)
    const day = shiftDay(DAY, 20)

    await me.call("updateGoal", { goalId: id, day, changes: { target: 81, targetDay: passed } })
    expect(await onlyGoal()).toMatchObject({ target: 81, targetDay: passed })
    await me.call("updateGoal", { goalId: id, day, changes: { targetDay: shiftDay(day, 30) } })
    expect(await onlyGoal()).toMatchObject({ targetDay: shiftDay(day, 30) })
  })

  it("refuses goals that make no sense", async () => {
    await log("Squat", [{ weight: 100, reps: 5 }])
    goTo(1)

    await expect(create({ metric: "topSet", exercise: "Squat", target: 100 })).rejects.toThrow("already at 100 kg")
    await expect(create({ metric: "topSet", target: 100 })).rejects.toThrow("exercise")
    await expect(create({ metric: "topSet", exercise: "Outdoor Run", target: 100 })).rejects.toThrow("cardio")
    await expect(create({ metric: "cardioTime", exercise: "Squat", distance: 5, target: 1500 })).rejects.toThrow("not cardio")
    await expect(create({ metric: "cardioTime", exercise: "Outdoor Run", target: 1500 })).rejects.toThrow("distance")
    await expect(me.call("createGoal", { day: DAY, goal: { metric: "weight", target: 80, targetDay: DAY } })).rejects.toThrow("after today")
    await expect(me.call("createGoal", { day: "2025-01-01", goal: { metric: "weight", target: 80, targetDay } })).rejects.toThrow("not today")

    for (const target of [80, 81, 82, 83, 84]) await create({ metric: "weight", direction: "down", target })

    await expect(create({ metric: "weight", target: 85 })).rejects.toThrow("5 goals")
  })

  it("keeps each account's goals to itself", async () => {
    const { id } = await create({ metric: "topSet", exercise: "Squat", target: 140 })
    const other = await server.signUp()

    await log("Squat", [{ weight: 130, reps: 5 }], other)

    expect(await other.call("getGoals", {})).toEqual([])
    await expect(other.call("updateGoal", { goalId: id, day: DAY, changes: { target: 1 } })).rejects.toThrow()
    await expect(other.call("deleteGoal", { goalId: id })).rejects.toThrow()
    expect(await onlyGoal()).toMatchObject({ target: 140, start: null })
  })

  it("lets an AI app set a goal, read its pace, change it and remove it", async () => {
    await me.call("logMeasurement", { kind: "weight", value: 90 })
    goTo(1)

    const mcp = await mcpFor(server, me.email)
    const today = shiftDay(DAY, 1)

    expect(await mcp("create_goal", { today, metric: "weight", target: 80, targetDay })).toMatchObject({
      goal: { title: "Bodyweight", status: "on-pace", start: { value: 90 } },
    })

    const { id } = await onlyGoal()

    goTo(50)
    expect(await mcp("get_goals", { today: shiftDay(DAY, 50) })).toMatchObject({ goals: [{ id, status: "behind", percentDone: 0, daysLeft: 50 }] })
    expect(await mcp("get_overview")).toMatchObject({ goals: [{ id, status: "behind" }] })
    expect(await mcp("update_goal", { goalId: id, today: shiftDay(DAY, 50), target: 85 })).toMatchObject({ goal: { target: 85 } })
    expect(await mcp("update_goal", { goalId: id, today: shiftDay(DAY, 50), target: 90 })).toHaveProperty("error")
    expect(await mcp("delete_goal", { goalId: id })).toEqual({ removed: true })
    expect(await me.call("getGoals", {})).toEqual([])
  })

  it("counts the sets of the workout it was set in from then on as progress", async () => {
    const workoutId = await me.call("startOpenWorkout", {})

    await me.call("addWorkoutExercise", { workoutId, exercise: "Squat" })
    const { exerciseId } = (await me.call("getWorkout", { workoutId })).exercises[0]!

    await me.call("addWorkoutExercise", { workoutId, exercise: "Outdoor Run" })
    const run = (await me.call("getWorkout", { workoutId })).exercises[1]!

    await me.call("logSet", { workoutId, exerciseId, set: { weight: 100, reps: 5 } })
    await me.call("logSet", { workoutId, exerciseId: run.exerciseId, set: { weight: 0, reps: 0, durationSeconds: 1800, distance: 5 } })

    vi.setSystemTime(Date.now() + 10 * 60_000)
    await create({ metric: "topSet", exercise: "Squat", target: 140 })
    await create({ metric: "cardioTime", exercise: "Outdoor Run", distance: 5, target: 1500 })

    vi.setSystemTime(Date.now() + 10 * 60_000)
    await me.call("logSet", { workoutId, exerciseId, set: { weight: 110, reps: 5 } })
    // A set no rep of was done says nothing about what can be lifted.
    await me.call("logSet", { workoutId, exerciseId, set: { weight: 130, reps: 0 } })
    await me.call("logSet", { workoutId, exerciseId: run.exerciseId, set: { weight: 0, reps: 0, durationSeconds: 1700, distance: 5 } })
    await me.call("finishWorkout", { workoutId })

    expect(await me.call("getGoals", {})).toMatchObject([
      { metric: "topSet", start: { value: 100 }, current: { value: 110 } },
      { metric: "cardioTime", start: { value: 1800 }, current: { value: 1700 } },
    ])
  })

  it("is not reached by a first weigh-in on the wrong side of the target", async () => {
    // Nothing logged in the 90 days before: only the goal itself can say which way it goes.
    await me.call("createGoal", { day: DAY, goal: { metric: "weight", direction: "up", target: 80, targetDay } })
    goTo(3)
    await me.call("logMeasurement", { kind: "weight", value: 75 })
    expect(goalPace(await onlyGoal(), shiftDay(DAY, 3)).state).toBe("onPace")
    goTo(5)
    await me.call("logMeasurement", { kind: "weight", value: 81 })
    expect(goalPace(await onlyGoal(), shiftDay(DAY, 5)).state).toBe("reached")
  })

  it("is reached when the first weigh-in is already past the target", async () => {
    await me.call("createGoal", { day: DAY, goal: { metric: "weight", direction: "down", target: 80, targetDay } })
    goTo(3)
    await me.call("logMeasurement", { kind: "weight", value: 79 })
    expect(goalPace(await onlyGoal(), shiftDay(DAY, 3)).state).toBe("reached")

    // Gaining it back is off the goal again.
    goTo(20)
    await me.call("logMeasurement", { kind: "weight", value: 83 })
    expect(goalPace(await onlyGoal(), shiftDay(DAY, 20))).toMatchObject({ state: "behind", done: 0, expected: 80 })
  })

  it("asks which way a measurement should go when nothing logged tells", async () => {
    await expect(create({ metric: "waist", target: 80 })).rejects.toThrow("up or down")
    await me.call("logMeasurement", { kind: "waist", value: 90 })
    goTo(1)
    expect(await me.call("createGoal", { day: shiftDay(DAY, 1), goal: { metric: "waist", target: 80, targetDay } })).toMatchObject({ direction: "down" })
    await expect(create({ metric: "waist", direction: "up", target: 80 })).rejects.toThrow("already at 90 cm")
  })

  it("does not call a target reached when it was moved back past where the person is", async () => {
    await me.call("logMeasurement", { kind: "weight", value: 90 })
    goTo(1)
    const { id } = await create({ metric: "weight", target: 80 })

    goTo(30)
    await me.call("logMeasurement", { kind: "weight", value: 70 })
    goTo(31)
    const day = shiftDay(DAY, 31)

    // 70 is already below 75, so this has to mean going back up, which has to be said.
    await expect(me.call("updateGoal", { goalId: id, day, changes: { target: 75 } })).rejects.toThrow("already at 70 kg")
    expect(await onlyGoal()).toMatchObject({ target: 80, direction: "down" })

    // Turned around, it starts again from here.
    await me.call("updateGoal", { goalId: id, day, changes: { target: 75, direction: "up" } })
    expect(await onlyGoal()).toMatchObject({ target: 75, direction: "up", startDay: day, start: { value: 70 }, current: { value: 70 } })
    expect(goalPace(await onlyGoal(), day)).toMatchObject({ state: "onPace", done: 0, expected: 70 })
  })

  it("judges the coach's overview on the user's own day", async () => {
    await me.call("logMeasurement", { kind: "weight", value: 90 })
    goTo(1)
    await me.call("createGoal", { day: shiftDay(DAY, 1), goal: { metric: "weight", target: 80, targetDay: shiftDay(DAY, 21) } })

    // 22:00 UTC, the morning of the next day in Brisbane.
    vi.setSystemTime(new Date(`${shiftDay(DAY, 3)}T22:00:00Z`))
    const mcp = await mcpFor(server, me.email)

    expect(await mcp("get_overview")).toMatchObject({ goals: [{ status: "on-pace", daysLeft: 18 }] })
    expect(await mcp("get_overview", { today: shiftDay(DAY, 4) })).toMatchObject({ goals: [{ status: "behind", daysLeft: 17 }] })
  })
})
