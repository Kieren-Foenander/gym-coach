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
    const { id } = await me.call("createGoal", { day: DAY, goal: { metric: "weight", target: 80, targetDay: passed } })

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

    for (const target of [80, 81, 82, 83, 84]) await create({ metric: "weight", target })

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
})
