import { Schema } from "effect"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { HEALTH_METRICS } from "~/domain/health"
import { PLAN_TEMPLATES } from "~/domain/templates"
import { makeServer, seedHistory, type TestServer } from "./harness"
import { mcpFor } from "./mcp-client"

/** The JSON API as the native app uses it: status codes, sign-in, and what the calls do to the data. */

let server: TestServer

beforeEach(() => {
  server = makeServer()
})

afterEach(() => server.close())

describe("the HTTP envelope", () => {
  it("only takes POST", async () => {
    const answer = await server.request("deployment", { method: "GET" })

    expect(answer.status).toBe(405)
    expect(answer.body).toMatchObject({ ok: false, error: { code: "invalid" } })
  })

  it("says which copy of the app this is", async () => {
    expect((await server.request("deployment")).body).toEqual({ ok: true, value: { stage: "test" } })
  })

  it("refuses a call without a session", async () => {
    const answer = await server.request("call/getToday")

    expect(answer.status).toBe(401)
    expect(answer.body).toMatchObject({ ok: false, error: { code: "unauthorized" } })
  })

  it("refuses a made-up session", async () => {
    expect((await server.request("call/getToday", { token: "not-a-real-token" })).status).toBe(401)
  })

  it("answers 404 for a call that does not exist", async () => {
    const me = await server.signUp()

    expect((await server.request("call/dropTables", { token: me.token })).status).toBe(404)
  })

  it("answers 400 with the reason for input that does not fit", async () => {
    const me = await server.signUp()
    const answer = await server.request("call/getWorkout", { token: me.token, body: { workoutId: "seven" } })

    expect(answer.status).toBe(400)
    expect(answer.body).toMatchObject({ ok: false, error: { code: "invalid" } })
  })
})

describe("accounts", () => {
  it("opens sign-up for the first account only, then needs the invite", async () => {
    expect((await server.request("account/signup-status")).body).toMatchObject({ value: { firstUser: true, open: true } })
    await server.request("account/sign-up", { body: { email: "first@example.com", password: "a long enough password", displayName: "First" } })

    const uninvited = await server.request("account/sign-up", {
      body: { email: "second@example.com", password: "a long enough password", displayName: "Second" },
    })

    expect(uninvited.status).toBe(400)
    expect((await server.request("account/signup-status")).body).toMatchObject({ value: { firstUser: false } })
  })

  it("signs in with the right password only, and signs out", async () => {
    await server.signUp("me@example.com")

    const wrong = await server.request("account/sign-in", { body: { email: "me@example.com", password: "not the password at all" } })
    const right = await server.request("account/sign-in", { body: { email: "me@example.com", password: "a long enough password" } })

    expect(wrong.status).toBe(400)

    if (!right.body.ok) throw new Error(right.body.error.message)

    const { token } = Schema.decodeUnknownSync(Schema.Struct({ token: Schema.String }))(right.body.value)

    expect((await server.request("call/getSession", { token })).status).toBe(200)
    await server.request("account/sign-out", { token })
    expect((await server.request("call/getSession", { token })).status).toBe(401)
  })

  it("knows an account by its email however it is typed", async () => {
    await server.signUp("Me@Example.com")

    const signIn = await server.request("account/sign-in", { body: { email: "ME@example.COM", password: "a long enough password" } })

    expect(signIn.status).toBe(200)
    await expect(server.signUp("me@EXAMPLE.com")).rejects.toThrow("Sign-up failed")
  })

  it("keeps each account's data to itself", async () => {
    const me = await server.signUp()
    const other = await server.signUp()

    server.seed(me.email)

    const [mine] = await me.call("getCalendar", {})

    expect(await other.call("getCalendar", {})).toEqual([])
    expect((await server.request("call/getWorkout", { token: other.token, body: { workoutId: mine!.id } })).status).toBe(404)
  })
})

describe("training", () => {
  it("shows the whole seed history once it is loaded", async () => {
    const me = await server.signUp()

    server.seed(me.email)

    expect(await me.call("getCalendar", {})).toHaveLength(seedHistory.workouts.length)
    expect((await me.call("getToday", {})).activity).toHaveLength(seedHistory.workouts.length)
  })

  it("totals the whole history, beyond the latest workouts it lists", async () => {
    const me = await server.signUp()

    server.seed(me.email)

    const { workouts, totals } = await me.call("getHistory", {})
    const sets = seedHistory.workouts.flatMap((workout) => workout.exercises.flatMap((exercise) => exercise.sets)).length

    expect(workouts.length).toBeLessThan(seedHistory.workouts.length)
    expect(totals.workouts).toBe(seedHistory.workouts.length)
    expect(totals.sets).toBe(sets)
    expect(totals.volume).toBeGreaterThan(workouts.reduce((total, workout) => total + workout.volume, 0))
  })

  it("logs a set once however many times the phone resends it", async () => {
    const me = await server.signUp()

    await me.call("applyTemplate", { templateId: PLAN_TEMPLATES[0]!.id })
    const plan = (await me.call("getPlan", {}))!
    const workoutId = await me.call("startWorkout", { planDayId: plan.days[0]!.id })
    const { exerciseId } = (await me.call("getWorkout", { workoutId })).exercises[0]!
    const set = { workoutId, exerciseId, set: { weight: 40, reps: 10 }, clientKey: "resent-set-1" }

    const first = await me.call("logSet", set)
    const again = await me.call("logSet", set)

    expect(again).toBe(first)
    expect((await me.call("getWorkout", { workoutId })).exercises[0]!.sets).toHaveLength(1)
  })

  it("corrects a logged set and keeps notes on sets and exercises", async () => {
    const me = await server.signUp()
    const workoutId = await me.call("startOpenWorkout", {})

    await me.call("addWorkoutExercise", { workoutId, exercise: "Squat" })
    const { exerciseId } = (await me.call("getWorkout", { workoutId })).exercises[0]!
    const setId = await me.call("logSet", { workoutId, exerciseId, set: { weight: 100, reps: 5, note: " belt on " } })

    await me.call("updateSet", { setId, set: { weight: 105, reps: 4, note: "Belt on" } })
    await me.call("setExerciseNote", { workoutId, exerciseId, note: "  Rack on 12  " })

    const exercise = (await me.call("getWorkout", { workoutId })).exercises[0]!

    expect(exercise.sets).toMatchObject([{ id: setId, weight: 105, reps: 4, note: "Belt on" }])
    expect(exercise.note).toBe("Rack on 12")

    await me.call("finishWorkout", { workoutId })
    await me.call("setExerciseNote", { workoutId, exerciseId, note: "" })

    expect((await me.call("getWorkout", { workoutId })).exercises[0]!.note).toBe("")
  })

  it("shows the coach a note on an exercise with no sets", async () => {
    const me = await server.signUp()
    const workoutId = await me.call("startOpenWorkout", {})

    await me.call("addWorkoutExercise", { workoutId, exercise: "Squat" })
    await me.call("addWorkoutExercise", { workoutId, exercise: "Bench Press" })
    const [squat, bench] = (await me.call("getWorkout", { workoutId })).exercises

    await me.call("logSet", { workoutId, exerciseId: squat!.exerciseId, set: { weight: 100, reps: 5 } })
    await me.call("setExerciseNote", { workoutId, exerciseId: bench!.exerciseId, note: "Bench was taken, skipped it" })
    await me.call("finishWorkout", { workoutId })

    const [workout] = await server.coachHistory(me.email)

    expect(workout!.exercises).toEqual([
      { exercise: "Squat", sets: [expect.objectContaining({ weight: 100, reps: 5 })] },
      { exercise: "Bench Press", note: "Bench was taken, skipped it", sets: [] },
    ])
  })

  it("keeps notes only on exercises in the workout, and drops one that is taken out", async () => {
    const me = await server.signUp()
    const workoutId = await me.call("startOpenWorkout", {})

    await me.call("addWorkoutExercise", { workoutId, exercise: "Squat" })
    const { exerciseId } = (await me.call("getWorkout", { workoutId })).exercises[0]!

    await me.call("setExerciseNote", { workoutId, exerciseId, note: "Safety bars on 3" })
    await me.call("removeWorkoutExercise", { workoutId, exerciseId })
    await me.call("addWorkoutExercise", { workoutId, exercise: "Squat" })

    expect((await me.call("getWorkout", { workoutId })).exercises[0]!.note).toBe("")

    await me.call("removeWorkoutExercise", { workoutId, exerciseId })
    await expect(me.call("setExerciseNote", { workoutId, exerciseId, note: "Not in it" })).rejects.toThrow(/not_found|404|That exercise/)
  })

  it("puts a finished workout on the calendar and leaves a discarded one off", async () => {
    const me = await server.signUp()
    const kept = await me.call("startOpenWorkout", {})

    await me.call("addWorkoutExercise", { workoutId: kept, exercise: "Squat" })
    const { exerciseId } = (await me.call("getWorkout", { workoutId: kept })).exercises[0]!

    await me.call("logSet", { workoutId: kept, exerciseId, set: { weight: 100, reps: 5 } })
    await me.call("finishWorkout", { workoutId: kept })

    const dropped = await me.call("startOpenWorkout", {})

    await me.call("discardWorkout", { workoutId: dropped })

    expect((await me.call("getCalendar", {})).map((workout) => workout.id)).toEqual([kept])
    expect((await me.call("getToday", {})).today.activeWorkout).toBeNull()
  })

  it("raises the target weight after every set hits the top of the range", async () => {
    const me = await server.signUp()

    await me.call("applyTemplate", { templateId: PLAN_TEMPLATES[0]!.id })
    const day = (await me.call("getPlan", {}))!.days[0]!
    const exercise = day.exercises.find((item) => item.autoProgress && item.repMax < 30)!

    await me.call("updatePlanExercise", { planExerciseId: exercise.id, changes: { targetWeight: 50 } })

    const workoutId = await me.call("startWorkout", { planDayId: day.id })

    for (let index = 0; index < exercise.sets; index++) {
      await me.call("logSet", { workoutId, exerciseId: exercise.exerciseId, set: { weight: 50, reps: exercise.repMax } })
    }

    const finished = await me.call("finishWorkout", { workoutId })
    const after = (await me.call("getPlan", {}))!.days[0]!.exercises.find((item) => item.id === exercise.id)!

    expect(finished.adjustments.length).toBeGreaterThan(0)
    expect(after.targetWeight).toBe(50 + exercise.increment)
  })
})

describe("the next plan day", () => {
  it("follows the last plan day done, however many other workouts came after it", async () => {
    const me = await server.signUp()

    for (const name of ["Day A", "Day B", "Day C"]) {
      await me.call("addPlanDay", { name })
      const day = (await me.call("getPlan", {}))!.days.at(-1)!

      await me.call("addPlanExercise", { planDayId: day.id, exercise: { exercise: "Squat", sets: 1, repMin: 5, repMax: 8 } })
    }

    const [dayA, dayB, dayC] = (await me.call("getPlan", {}))!.days
    const nextDayId = async () => (await me.call("getToday", {})).today.nextDayId

    expect(await nextDayId()).toBe(dayA!.id)

    const workoutId = await me.call("startWorkout", { planDayId: dayB!.id })
    const { exerciseId } = (await me.call("getWorkout", { workoutId })).exercises[0]!

    await me.call("logSet", { workoutId, exerciseId, set: { weight: 60, reps: 6 } })
    await me.call("finishWorkout", { workoutId })

    expect(await nextDayId()).toBe(dayC!.id)

    // Six walks from Apple Health, all after it: more than the five workouts Today lists.
    const { startedAt } = (await me.call("getWorkout", { workoutId })).workout

    await me.call("importHealth", {
      workouts: Array.from({ length: 6 }, (_, index) => ({
        healthId: `walk-${index}`,
        activity: 52,
        indoor: false,
        startedAt: startedAt + (index + 1) * 3_600_000,
        endedAt: startedAt + (index + 1) * 3_600_000 + 1_800_000,
        durationSeconds: 1800,
        distanceMeters: 2500,
      })),
    })

    expect((await me.call("getToday", {})).today.recentWorkouts.every((workout) => workout.planDayId === null)).toBe(true)
    expect(await nextDayId()).toBe(dayC!.id)
  })
})

describe("food and Health", () => {
  it("tells the coach what is left of the day after logging food", async () => {
    const me = await server.signUp()
    const day = "2026-11-18"
    const before = await mcpFor(server, me.email)

    expect(await before("log_food", { day, description: "Toast", calories: 200 })).toMatchObject({ saved: true, total: { calories: 200 }, caloriesLeft: null })
    await me.call("updateProfile", { calorieTarget: 1600 })
    // The account is read again for each request, as the Worker does.
    const mcp = await mcpFor(server, me.email)

    expect(await mcp("log_food", { day, description: "Todd's stir fry, 380 g", calories: 928, protein: 61 })).toMatchObject({ total: { calories: 1128 }, caloriesLeft: 472 })
    // Another day's food is not in it.
    expect(await mcp("log_food", { day: "2026-11-19", description: "Cake", calories: 1700 })).toMatchObject({ total: { calories: 1700 }, caloriesLeft: -100 })
  })

  it("adds a day's food up against the targets", async () => {
    const me = await server.signUp()
    const day = "2026-11-18"

    await me.call("updateProfile", { calorieTarget: 2500, proteinTarget: 150 })
    await me.call("logFood", { day, food: { description: "Breakfast", calories: 600, protein: 40 } })
    await me.call("logFood", { day, food: { description: "Lunch", calories: 800, protein: 50 } })

    const nutrition = await me.call("getNutrition", { from: day, to: day })

    expect(nutrition.targets).toEqual({ calories: 2500, protein: 150 })
    expect(nutrition.days[0]!.total).toMatchObject({ calories: 1400, protein: 90 })
  })

  it("logs a walk from Apple Health as a workout, once", async () => {
    const me = await server.signUp()
    const startedAt = Date.now() - 3_600_000

    const walk = {
      healthId: "health-walk-1",
      activity: 52,
      indoor: false,
      startedAt,
      endedAt: startedAt + 1_800_000,
      durationSeconds: 1800,
      distanceMeters: 2500,
    }

    await me.call("importHealth", { workouts: [walk] })
    await me.call("importHealth", { workouts: [walk] })

    const calendar = await me.call("getCalendar", {})

    expect(calendar).toHaveLength(1)
    expect((await me.call("getWorkout", { workoutId: calendar[0]!.id })).exercises[0]!.exerciseName).toBe("Walk")
  })

  it("takes a full sync from Apple Health, sent twice, with times between milliseconds", async () => {
    const me = await server.signUp()
    const now = Date.now()
    const day = "2026-11-18"
    const body = Array.from({ length: 180 }, (_, index) => ({ healthId: `body-${index}`, kind: "weight" as const, value: 80, measuredAt: now - index * 60_000.25 }))
    const daily = HEALTH_METRICS.map((metric) => ({ day, metric, value: 12.5 }))
    const startedAt = now - 7_200_000.5
    const run = { healthId: "run-1", activity: 37, indoor: false, startedAt, endedAt: startedAt + 1_800_000.25, durationSeconds: 1800 }
    // The same run from a second app: it joins the first one's workout.
    const copy = { ...run, healthId: "run-2", startedAt: startedAt + 1000 }

    const first = await me.call("importHealth", { body, daily, workouts: [run, copy] })
    const second = await me.call("importHealth", { body, daily, workouts: [run, copy] })

    expect(first).toEqual({ measurements: 180, workouts: 2, logged: 2, days: 1 })
    expect(second).toEqual({ measurements: 0, workouts: 0, logged: 0, days: 1 })
    expect(await me.call("getCalendar", {})).toHaveLength(1)
    expect(server.readText("SELECT CAST(started_at AS TEXT) FROM health_workouts WHERE health_id = 'run-1'")).toBe(String(startedAt))
    expect(server.readText("SELECT CAST(count(*) AS TEXT) FROM health_daily")).toBe(String(HEALTH_METRICS.length))
  })

  it("removes what was deleted in Apple Health, for that account only", async () => {
    const me = await server.signUp()
    const other = await server.signUp()
    const startedAt = Date.now() - 7_200_000
    const run = { healthId: "run-1", activity: 37, indoor: false, startedAt, endedAt: startedAt + 1_800_000, durationSeconds: 1800 }

    const records = {
      body: [{ healthId: "body-1", kind: "weight" as const, value: 80, measuredAt: startedAt }],
      daily: [
        { day: "2026-11-18", metric: "steps" as const, value: 9000 },
        { day: "2026-11-18", metric: "sleep" as const, value: 7.5 },
      ],
      workouts: [run, { ...run, healthId: "run-2" }],
    }

    await me.call("importHealth", records)
    await other.call("importHealth", records)

    // The second copy of the run still stands for the workout.
    await me.call("importHealth", { deleted: ["body-1", "run-1", "unknown"] })
    expect(await me.call("getCalendar", {})).toHaveLength(1)

    await me.call("importHealth", { deleted: ["run-2"], daily: [{ day: "2026-11-18", metric: "steps", value: 0 }] })
    expect(await me.call("getCalendar", {})).toEqual([])

    const left = (table: string) =>
      server.readText(`SELECT CAST(count(*) AS TEXT) FROM ${table} WHERE user_id = (SELECT id FROM users WHERE email = '${me.email}')`)

    expect([left("body_measurements"), left("health_workouts"), left("workouts"), left("health_daily")]).toEqual(["0", "0", "0", "1"])
    expect(await other.call("getCalendar", {})).toHaveLength(1)
    expect(server.readText("SELECT CAST(count(*) AS TEXT) FROM workout_sets")).toBe("1")
  })
})
